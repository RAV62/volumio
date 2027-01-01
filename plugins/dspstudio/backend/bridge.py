#!/usr/bin/env python3
"""Small JSON bridge between the Volumio plugin and the existing dspstudio backend.

This file deliberately contains no DSP, ALSA or CamillaDSP implementation.  It
loads templates from the plugin, calls the production renderer for previews and
delegates a confirmed live switch to the existing guarded ``dspstudio apply``.
Catalog and preview never open a PCM device and never stop CamillaDSP.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import re
import sys
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
TEMPLATES = PLUGIN_ROOT / "templates"
PROFILE_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
TEMPLATE_ID = re.compile(r"^[a-z0-9][a-z0-9_]{0,63}$")
ACTIVE_CHOICE = re.compile(
    r"^# Negotiated playback: (\d+) Hz, ([A-Z0-9_]+), (\d+) channels\.\r?$", re.MULTILINE
)
ACTIVE_CAPTURE_RATE = re.compile(r"^\s+capture_samplerate:\s*(\d+)\s*$", re.MULTILINE)


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _read(path: Path) -> bytes:
    return path.read_bytes()


def _safe_under(root: Path, relative: str) -> Path:
    """Only files below the backend's configs directory are template inputs."""
    path = (root / relative).resolve()
    configs = (root / "configs").resolve()
    if path.parent != configs or not path.is_file():
        raise ValueError("template input is not an existing file in backend configs/")
    return path


def _load_template(root: Path, template_id: str) -> tuple[dict[str, Any], Path, Path, Path | None]:
    if not TEMPLATE_ID.fullmatch(template_id):
        raise ValueError("invalid template id")
    path = TEMPLATES / f"{template_id}.json"
    if path.parent != TEMPLATES or not path.is_file():
        raise ValueError("unknown template")
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    if descriptor.get("schema") != "dspstudio.volumio_template.v1" or descriptor.get("id") != template_id:
        raise ValueError("invalid template descriptor")
    matrix = _safe_under(root, descriptor["matrix"])
    dsp_name = descriptor.get("dsp_profile")
    dsp = _safe_under(root, dsp_name) if dsp_name else None
    return descriptor, path, matrix, dsp


def _profile(root: Path, profile_id: str) -> tuple[Any, Path | None]:
    if not PROFILE_ID.fullmatch(profile_id):
        raise ValueError("invalid card profile id")
    path = root / "profiles" / f"{profile_id}.json"
    from dspstudio.profiles import load_card_profile

    if path.parent == root / "profiles" and path.is_file():
        return load_card_profile(path), path
    # Ordinary USB Audio Class cards are described in memory from read-only
    # kernel data.  Nothing is installed into the root-owned profiles folder.
    from dspstudio.cards import enumerate_cards
    from dspstudio.generic_profiles import generic_profile

    profile = generic_profile(profile_id, enumerate_cards())
    if profile is None:
        raise ValueError("unknown card profile")
    return profile, None


def _profile_bytes(profile: Any, path: Path | None) -> bytes:
    """Canonical identity bytes for a file-backed or automatic profile."""
    if path is not None:
        return _read(path)
    return json.dumps(profile.raw, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _write_profile_snapshot(profile: Any, path: Path) -> Path:
    """Materialise the already validated in-memory profile for the low-level CLI."""
    path.write_text(
        json.dumps(profile.raw, ensure_ascii=False, sort_keys=True, separators=(",", ":")),
        encoding="utf-8",
    )
    return path


def _choice_from_active(
    text: str,
    profile: Any,
    output_rate: str = "auto",
    output_format: str = "auto",
) -> tuple[Any, str]:
    """Preview the accepted playback parameters without probing the busy card.

    Explicit quality choices are checked against the card profile for a dry
    preview; the guarded live apply still probes the actual hardware.
    """
    from dspstudio.cards import DspError, FormatChoice
    from dspstudio.output_quality import normalize_quality

    quality = normalize_quality(output_rate, output_format, "Balanced")
    output_rate = quality["output_rate"]
    output_format = quality["output_format"]

    negotiated = ACTIVE_CHOICE.search(text)
    capture = ACTIVE_CAPTURE_RATE.search(text)
    if negotiated and int(negotiated.group(3)) == profile.channels:
        rate = int(negotiated.group(1))
        capture_rate = int(capture.group(1)) if capture else profile.capture_rate
        current = FormatChoice(
            format=negotiated.group(2),
            rate=rate,
            capture_rate=capture_rate,
            resampling=(rate != capture_rate),
        )
        basis = "current-active-config"
    else:
        # Existing active files always carry the generated header. This fallback
        # makes preview possible for an old/hand-edited file; apply still
        # negotiates the real format and rate after stopping the service.
        current = FormatChoice(
            format=profile.format_preferences[0],
            rate=profile.rate_preferences[0],
            capture_rate=profile.capture_rate,
            resampling=(profile.rate_preferences[0] != profile.capture_rate),
        )
        basis = "profile-default"
    if output_rate == "auto" and output_format == "auto":
        return current, basis
    rate = int(output_rate) if output_rate != "auto" else current.rate
    fmt = output_format if output_format != "auto" else current.format
    if rate not in profile.rate_preferences:
        raise DspError(
            "RATE_UNSUPPORTED",
            f"{profile.id}: output rate {rate} Hz is not declared by this card profile; "
            f"available choices are {list(profile.rate_preferences)}",
            requested=rate,
            supported=list(profile.rate_preferences),
        )
    if fmt not in profile.format_preferences:
        raise DspError(
            "FORMAT_UNSUPPORTED",
            f"{profile.id}: output format {fmt} is not declared by this card profile; "
            f"available choices are {list(profile.format_preferences)}",
            requested=fmt,
            supported=list(profile.format_preferences),
        )
    if rate == current.rate and fmt == current.format:
        return current, basis
    return FormatChoice(fmt, rate, profile.capture_rate, rate != profile.capture_rate), "output-settings"


def _active_summary(text: str) -> dict[str, Any]:
    matrix = re.search(r"^# GENERATED by dspstudio from matrix ([^ ]+)", text, re.MULTILINE)
    dsp = re.search(r"^# DSP profile: ([^ ]+)", text, re.MULTILINE)
    negotiated = ACTIVE_CHOICE.search(text)
    return {
        "matrix": matrix.group(1) if matrix else None,
        "dsp_profile": dsp.group(1) if dsp else None,
        "rate": int(negotiated.group(1)) if negotiated else None,
        "format": negotiated.group(2) if negotiated else None,
    }


def catalog(root: Path, state_root: Path | None = None) -> dict[str, Any]:
    from dspstudio.cards import DspError, enumerate_cards, read_runtime_status
    from dspstudio.generic_profiles import generic_profiles, profile_required_channels
    from dspstudio.profiles import resolve_card
    from dspstudio.service import service_state

    cards = enumerate_cards()
    profiles: list[dict[str, Any]] = []
    for path in sorted((root / "profiles").glob("*.json")):
        item: dict[str, Any] = {"id": path.stem, "available": False}
        try:
            profile, _ = _profile(root, path.stem)
            item.update(
                {
                    "channels": profile.channels,
                    "device": profile.device,
                    "description": profile.description,
                }
            )
            card = resolve_card(profile, cards)
            runtime = read_runtime_status(card.index, profile.device)
            item.update(
                {
                    "available": True,
                    "card_id": card.card_id,
                    "runtime": {"busy": bool(runtime.get("busy")), "state": runtime.get("state")},
                }
            )
        except (ValueError, OSError, json.JSONDecodeError) as error:
            item["error"] = str(error)
        except DspError as error:
            item.update({"error_code": error.code, "error": error.message})
        profiles.append(item)
    for profile in generic_profiles(cards):
        item = {
            "id": profile.id,
            "available": False,
            "channels": profile.channels,
            "device": profile.device,
            "description": profile.description,
            "automatic": True,
        }
        try:
            card = resolve_card(profile, cards)
            runtime = read_runtime_status(card.index, profile.device)
            item.update(
                {
                    "available": True,
                    "card_id": card.card_id,
                    "runtime": {"busy": bool(runtime.get("busy")), "state": runtime.get("state")},
                }
            )
        except DspError as error:
            item.update({"error_code": error.code, "error": error.message})
        profiles.append(item)

    templates: list[dict[str, Any]] = []
    for path in sorted(TEMPLATES.glob("*.json")):
        item = {"id": path.stem, "available": False}
        try:
            descriptor, _, matrix, dsp = _load_template(root, path.stem)
            matrix_spec = json.loads(matrix.read_text(encoding="utf-8"))
            item.update(
                {
                    "available": True,
                    "matrix": matrix.name,
                    "dsp_profile": dsp.name if dsp else None,
                    "channels_needed": profile_required_channels(matrix_spec),
                }
            )
        except (ValueError, OSError, json.JSONDecodeError) as error:
            item["error"] = str(error)
        templates.append(item)

    # Trusted assets (profiles, templates, binary) can live in a root-owned
    # installation while CamillaDSP's active configuration stays in its
    # existing location.  Read-only use can omit state_root.
    state = state_root if state_root is not None else root
    active = state / "configs" / "active.yml"
    active_info: dict[str, Any] = {"exists": active.is_file(), "sha256": None}
    if active.is_file():
        raw = _read(active)
        text = raw.decode("utf-8", errors="replace")
        active_info.update({"sha256": _sha(raw), **_active_summary(text)})
    try:
        service = service_state("camilladsp")
    except Exception as error:  # read-only UI should still load with a status error
        service = {"error": str(error)}
    return {
        "schema": "dspstudio.volumio.catalog.v1",
        "root": str(root),
        "profiles": profiles,
        "templates": templates,
        "active": active_info,
        "service": service,
    }


def preview(
    root: Path, profile_id: str, template_id: str, state_root: Path | None = None
    , output_rate: str = "auto", output_format: str = "auto", resampler_profile: str = "Balanced"
) -> dict[str, Any]:
    from dspstudio import dsp, render
    from dspstudio.cards import DspError, enumerate_cards
    from dspstudio.generic_profiles import profile_required_channels
    from dspstudio.output_quality import normalize_quality
    from dspstudio.profiles import resolve_card

    profile, profile_path = _profile(root, profile_id)
    descriptor, template_path, matrix_path, dsp_path = _load_template(root, template_id)
    card = resolve_card(profile, enumerate_cards())
    spec = render.load_matrix_spec(matrix_path)
    needed = profile_required_channels(spec)
    if needed > profile.channels:
        raise DspError(
            "TEMPLATE_CHANNELS_UNSUPPORTED",
            f"Template {template_id} needs output {needed}, but the selected playback device has only "
            f"{profile.channels} channels. Choose a stereo/smaller template for this card.",
            required_channels=needed,
            available_channels=profile.channels,
        )
    state = state_root if state_root is not None else root
    active_path = state / "configs" / "active.yml"
    active_bytes = _read(active_path) if active_path.is_file() else b""
    active_text = active_bytes.decode("utf-8", errors="replace")
    quality = normalize_quality(output_rate, output_format, resampler_profile)
    choice, basis = _choice_from_active(active_text, profile, quality["output_rate"], quality["output_format"])
    dsp_profile = dsp.load_dsp_profile(dsp_path, matrix=spec) if dsp_path else None
    if dsp_profile is not None:
        dsp_profile = dsp.validate_dsp_profile(dsp_profile, matrix=spec, rate=choice.rate)
    rendered = render.render_live_config(
        spec, profile, card_id=card.card_id, choice=choice, dsp_profile=dsp_profile,
        resampler_profile=quality["resampler_profile"],
    )
    candidate = rendered.encode("utf-8")
    inputs: dict[str, str | None] = {
        "template": _sha(_read(template_path)),
        "profile": _sha(_profile_bytes(profile, profile_path)),
        "matrix": _sha(_read(matrix_path)),
        "dsp_profile": _sha(_read(dsp_path)) if dsp_path else None,
        "active_config": _sha(active_bytes) if active_path.is_file() else None,
        "output_quality": quality,
    }
    material = {
        "profile_id": profile_id,
        "template_id": template_id,
        "candidate_sha256": _sha(candidate),
        "inputs": inputs,
    }
    fingerprint = _sha(
        json.dumps(material, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    )
    return {
        "schema": "dspstudio.volumio.preview.v1",
        "profile_id": profile_id,
        "template_id": template_id,
        "card": {"card_id": card.card_id, "device": profile.device},
        "selected": choice.as_dict(),
        "output_quality": quality,
        "preview_basis": basis,
        "inputs": inputs,
        "candidate_yaml": rendered,
        "candidate_sha256": _sha(candidate),
        "fingerprint": fingerprint,
        "dsp_profile_id": dsp_profile["id"] if dsp_profile is not None else None,
    }


SCHEME_COMMANDS = (
    "schemes", "scheme-get", "scheme-create", "scheme-update", "scheme-preview",
    "scheme-draft", "scheme-history", "scheme-delete", "scheme-export", "scheme-import",
)
PAYLOAD_LIMIT = 256 * 1024


def _builtin_ids() -> frozenset[str]:
    """Trusted starting points are the valid descriptors in the installed plugin."""
    identifiers: set[str] = set()
    for path in sorted(TEMPLATES.glob("*.json")):
        if not TEMPLATE_ID.fullmatch(path.stem):
            continue
        try:
            descriptor = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            continue
        if descriptor.get("schema") == "dspstudio.volumio_template.v1" and descriptor.get("id") == path.stem:
            identifiers.add(path.stem)
    return frozenset(identifiers)


def _scheme_store(data_root: Path) -> Any:
    from dspstudio.scheme_store import SchemeStore

    # Personal data and its locked-down layout live elsewhere, never under the
    # root-owned reference installation.
    return SchemeStore(data_root, builtin_ids=_builtin_ids())


def _scheme_input() -> dict[str, Any]:
    """Read a bounded JSON object from stdin; callers never pass shell text."""
    raw = sys.stdin.read(PAYLOAD_LIMIT + 1)
    if len(raw) > PAYLOAD_LIMIT:
        raise ValueError("scheme payload exceeds 256 KiB")
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError("scheme payload must be a JSON object")
    return value


def scheme_preview(
    root: Path,
    profile_id: str,
    scheme_id: str,
    revision: int | None = None,
    data_root: Path | None = None,
    state_root: Path | None = None,
    output_rate: str = "auto",
    output_format: str = "auto",
    resampler_profile: str = "Balanced",
) -> dict[str, Any]:
    """Render one stored revision without writing active state or using ALSA."""
    from dspstudio import render
    from dspstudio.cards import enumerate_cards
    from dspstudio.profiles import resolve_card
    from dspstudio.user_schemes import compile_user_scheme
    from dspstudio.output_quality import normalize_quality

    if data_root is None:
        raise ValueError("--data-root is required for a personal scheme preview")
    profile, profile_path = _profile(root, profile_id)
    view = _scheme_store(data_root).get_scheme(scheme_id, revision)
    stored = view["revision"]
    chosen_revision = stored["revision"]
    card = resolve_card(profile, enumerate_cards())
    state = state_root if state_root is not None else root
    active_path = state / "configs" / "active.yml"
    active_bytes = _read(active_path) if active_path.is_file() else b""
    active_text = active_bytes.decode("utf-8", errors="replace")
    quality = normalize_quality(output_rate, output_format, resampler_profile)
    choice, basis = _choice_from_active(active_text, profile, quality["output_rate"], quality["output_format"])
    compiled = compile_user_scheme(
        stored["scheme"], scheme_id=scheme_id, revision=chosen_revision, rate=choice.rate,
        max_channels=profile.channels,
    )
    rendered = render.render_live_config(
        compiled["matrix"],
        profile,
        card_id=card.card_id,
        choice=choice,
        dsp_profile=compiled["dsp_profile"],
        resampler_profile=quality["resampler_profile"],
    )
    candidate = rendered.encode("utf-8")
    scheme_sha = _sha(json.dumps(stored, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    inputs: dict[str, str | None] = {
        "profile": _sha(_profile_bytes(profile, profile_path)),
        "scheme_revision": scheme_sha,
        "active_config": _sha(active_bytes) if active_path.is_file() else None,
        "output_quality": quality,
    }
    material = {
        "profile_id": profile_id,
        "scheme_id": scheme_id,
        "revision": chosen_revision,
        "candidate_sha256": _sha(candidate),
        "inputs": inputs,
    }
    fingerprint = _sha(
        json.dumps(material, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    )
    return {
        "schema": "dspstudio.volumio.scheme_preview.v1",
        "profile_id": profile_id,
        "scheme_id": scheme_id,
        "revision": chosen_revision,
        "current_revision": view["current_revision"],
        "is_current": view["is_current"],
        "card": {"card_id": card.card_id, "device": profile.device},
        "selected": choice.as_dict(),
        "output_quality": quality,
        "preview_basis": basis,
        "inputs": inputs,
        "candidate_yaml": rendered,
        "candidate_sha256": _sha(candidate),
        "fingerprint": fingerprint,
        "dsp_profile_id": compiled["dsp_profile"]["id"],
    }


HISTORY_SCHEMA = "dspstudio.volumio.scheme_apply_history.v1"
SHA256_ID = re.compile(r"^[0-9a-f]{64}$")


def _history_root(path: str | Path) -> Path:
    return Path(path).resolve()


def _write_new_file(path: Path, data: bytes, mode: int) -> None:
    """Create one immutable file below a root-owned history directory."""
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    if hasattr(os, "O_BINARY"):
        flags |= os.O_BINARY
    descriptor = os.open(str(path), flags, mode)
    try:
        os.write(descriptor, data)
        os.fsync(descriptor)
        # The privileged helper uses umask 077.  Audit records and snapshots
        # must remain readable by the unprivileged plugin that lists history.
        if hasattr(os, "fchmod"):
            os.fchmod(descriptor, mode)
    finally:
        os.close(descriptor)


def _history_dirs(history_root: Path) -> tuple[Path, Path, Path]:
    root = _history_root(history_root)
    records = root / "records"
    snapshots = root / "snapshots"
    evidence = root / "evidence"
    for directory in (root, records, snapshots, evidence):
        directory.mkdir(parents=True, exist_ok=True)
        if directory.is_symlink():
            from dspstudio.cards import DspError

            raise DspError("HISTORY_UNSAFE", "history directories must not be symlinks")
        os.chmod(directory, 0o755)
    return records, snapshots, evidence


def _previous_identity(records: list[dict[str, Any]], active_sha: str | None) -> dict[str, Any] | None:
    """Describe the prior personal scheme when this exact config was its result."""
    if not active_sha:
        return None
    for item in records:
        if item.get("ok") is True and item.get("active_sha256_after") == active_sha:
            return {
                "scheme_id": item.get("scheme_id"),
                "scheme_name": item.get("scheme_name"),
                "revision": item.get("revision"),
            }
    return None


def history_records(history_root: str | Path) -> list[dict[str, Any]]:
    """Read bounded audit records. Missing history simply means no attempts yet."""
    records_dir = _history_root(history_root) / "records"
    if not records_dir.is_dir() or records_dir.is_symlink():
        return []
    candidates: list[tuple[int, str, Path]] = []
    for path in records_dir.glob("*.json"):
        if path.is_symlink():
            continue
        try:
            info = path.stat()
        except OSError:
            continue
        if not path.is_file() or info.st_size > 262144:
            continue
        candidates.append((info.st_mtime_ns, path.name, path))
    found: list[dict[str, Any]] = []
    # Attempt IDs contain a random suffix, so two attempts within the same
    # second do not sort chronologically by name. Filesystem creation order
    # keeps the newest record first for the UI and previous-scheme lookup.
    for _, _, path in sorted(candidates, reverse=True)[:50]:
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if (
            isinstance(record, dict)
            and record.get("schema") == HISTORY_SCHEMA
            and record.get("id") == path.stem
            and isinstance(record.get("scheme_id"), str)
            and isinstance(record.get("ok"), bool)
        ):
            found.append(record)
    return found


def scheme_apply(
    root: Path,
    profile_id: str,
    scheme_id: str,
    revision: int,
    expected_fingerprint: str,
    data_root: Path,
    state_root: Path,
    history_root: Path,
    output_rate: str = "auto",
    output_format: str = "auto",
    resampler_profile: str = "Balanced",
) -> dict[str, Any]:
    """Re-prepare a stored revision as root, then use the guarded live apply.

    The caller's fingerprint is never trusted as proof: a fresh preview from the
    immutable revision, trusted profile and current active config must match it.
    """
    if not SHA256_ID.fullmatch(expected_fingerprint or ""):
        raise ValueError("expected fingerprint must be a lowercase SHA-256 hex digest")
    from dspstudio import cli
    from dspstudio.cards import DspError
    from dspstudio.user_schemes import compile_user_scheme

    records, snapshots_dir, evidence_dir = _history_dirs(history_root)
    fresh = scheme_preview(
        root, profile_id, scheme_id, revision, data_root, state_root,
        output_rate, output_format, resampler_profile,
    )
    chosen_revision = fresh["revision"]
    view = _scheme_store(data_root).get_scheme(scheme_id, chosen_revision)
    scheme = view["revision"]["scheme"]
    attempt_id = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime()) + f"-{os.getpid()}-{uuid.uuid4().hex[:8]}"
    record: dict[str, Any] = {
        "schema": HISTORY_SCHEMA,
        "id": attempt_id,
        "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "profile_id": profile_id,
        "scheme_id": scheme_id,
        "scheme_name": str(scheme.get("name") or scheme_id),
        "revision": chosen_revision,
        "ok": False,
        "verified_live": False,
        "active_sha256_before": fresh["inputs"]["active_config"],
        "previous_snapshot": None,
    }
    active_path = state_root / "configs" / "active.yml"
    if active_path.is_file():
        previous_bytes = active_path.read_bytes()
        if _sha(previous_bytes) == fresh["inputs"]["active_config"]:
            snapshot_name = f"{attempt_id}.previous.yml"
            _write_new_file(snapshots_dir / snapshot_name, previous_bytes, 0o644)
            record["previous_snapshot"] = snapshot_name
            record["previous_scheme"] = _previous_identity(history_records(history_root), record["active_sha256_before"])

    def finish(record_value: dict[str, Any]) -> dict[str, Any]:
        _write_new_file(records / f"{attempt_id}.json", (json.dumps(record_value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8"), 0o644)
        return record_value

    if not hmac.compare_digest(fresh["fingerprint"], expected_fingerprint):
        record.update(error={"code": "PLAN_STALE", "message": "active config, profile or scheme revision changed after preview"})
        finish(record)
        raise DspError("PLAN_STALE", record["error"]["message"], history_id=attempt_id)

    profile, _ = _profile(root, profile_id)
    compiled = compile_user_scheme(
        scheme, scheme_id=scheme_id, revision=chosen_revision, rate=fresh["selected"]["rate"],
        max_channels=profile.channels,
    )
    evidence_file = evidence_dir / f"scheme-{attempt_id}.json"
    captured = None
    return_code = 2
    import contextlib
    import io
    with tempfile.TemporaryDirectory(prefix="dspstudio-scheme-") as temporary:
        work = Path(temporary)
        matrix_path = work / "matrix.json"
        dsp_path = work / "dsp_profile.json"
        profile_path = _write_profile_snapshot(profile, work / "card_profile.json")
        matrix_path.write_text(json.dumps(compiled["matrix"], ensure_ascii=False), encoding="utf-8")
        dsp_path.write_text(json.dumps(compiled["dsp_profile"], ensure_ascii=False), encoding="utf-8")
        command = [
            "apply",
            "--profile", str(profile_path),
            "--matrix", str(matrix_path),
            "--dsp-profile", str(dsp_path),
            "--service", "camilladsp",
            "--active", str(active_path),
            "--binary", str(root / "bin" / "camilladsp"),
            "--evidence", str(evidence_file),
            "--expected-active-sha256", fresh["inputs"]["active_config"] or "",
            "--output-rate", fresh["output_quality"]["output_rate"],
            "--output-format", fresh["output_quality"]["output_format"],
            "--resampler-profile", fresh["output_quality"]["resampler_profile"],
            "--json",
        ]
        with contextlib.redirect_stdout(io.StringIO()) as output:
            return_code = int(cli.main(command))
        captured = output.getvalue()
    evidence: dict[str, Any] = {}
    try:
        evidence_value = json.loads(captured) if captured.strip() else {}
        if isinstance(evidence_value, dict):
            evidence = evidence_value
    except ValueError:
        evidence = {}
    if not evidence and evidence_file.is_file():
        try:
            loaded = json.loads(evidence_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                evidence = loaded
        except (OSError, ValueError):
            pass
    if evidence.get("active_sha256_before"):
        record["active_sha256_before"] = evidence["active_sha256_before"]
    record["active_sha256_after"] = evidence.get("active_sha256_after")
    record["selected"] = evidence.get("selected")
    record["rolled_back"] = bool((evidence.get("error") or {}).get("details", {}).get("rolled_back") or (evidence.get("rollback") or {}).get("ok"))
    record["evidence_file"] = evidence_file.name if evidence_file.is_file() else None
    if return_code == 0 and evidence.get("ok") is True and evidence.get("verified_live") is True:
        record.update(ok=True, verified_live=True)
        finish(record)
        return {"ok": True, "verified_live": True, "history": record}
    error_info = evidence.get("error") if isinstance(evidence.get("error"), dict) else {}
    code = str(error_info.get("code") or "SCHEME_APPLY_FAILED")
    message = str(error_info.get("message") or "personal scheme was not applied")
    details = error_info.get("details") if isinstance(error_info.get("details"), dict) else {}
    details = {key: value for key, value in details.items() if key != "rolled_back"}
    record["error"] = {"code": code, "message": message}
    finish(record)
    raise DspError(code, message, rolled_back=bool(record["rolled_back"]), **details)


def _parser() -> argparse.ArgumentParser:
    def add_quality(sub: argparse.ArgumentParser) -> None:
        sub.add_argument("--output-rate", default="auto")
        sub.add_argument("--output-format", default="auto")
        sub.add_argument("--resampler-profile", default="Balanced")

    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("catalog", "preview", "apply"):
        sub = commands.add_parser(name)
        sub.add_argument("--root", default="/home/volumio/dsp-studio")
        sub.add_argument(
            "--state-root",
            default=None,
            help="location of configs/active.yml; defaults to --root (the trusted helper uses this for the live state)",
        )
        if name in ("preview", "apply"):
            sub.add_argument("--profile", required=True)
            sub.add_argument("--template", required=True)
            add_quality(sub)
        if name == "apply":
            sub.add_argument("--evidence", required=True)
    for name in SCHEME_COMMANDS:
        sub = commands.add_parser(name)
        sub.add_argument("--root", default="/home/volumio/dsp-studio")
        sub.add_argument(
            "--data-root",
            default="/home/volumio/dsp-studio-data",
            help="personal schemes directory, separate from the trusted installation",
        )
        if name == "scheme-preview":
            sub.add_argument("--state-root", default=None)
            sub.add_argument("--profile", required=True)
            sub.add_argument("--scheme-id", required=True)
            sub.add_argument("--revision", type=int, default=None)
            add_quality(sub)
        if name in ("scheme-get", "scheme-update", "scheme-delete", "scheme-export"):
            sub.add_argument("--scheme-id", required=True)
        if name == "scheme-draft":
            sub.add_argument("--template", required=True)
            sub.add_argument("--channels", type=int, default=8)
        if name == "scheme-get":
            sub.add_argument("--revision", type=int, default=None)
        if name == "scheme-update":
            sub.add_argument("--expected-revision", type=int, required=True)
        if name == "scheme-delete":
            sub.add_argument("--expected-revision", type=int, required=True)
        if name == "scheme-history":
            sub.add_argument("--history-root", default="/var/lib/dspstudio-volumio/history")
    scheme_apply_parser = commands.add_parser("scheme-apply")
    scheme_apply_parser.add_argument("--root", default="/opt/dspstudio-volumio")
    scheme_apply_parser.add_argument("--state-root", default="/home/volumio/dsp-studio")
    scheme_apply_parser.add_argument("--data-root", default="/home/volumio/dsp-studio-data")
    scheme_apply_parser.add_argument("--history-root", default="/var/lib/dspstudio-volumio/history")
    scheme_apply_parser.add_argument("--profile", required=True)
    scheme_apply_parser.add_argument("--scheme-id", required=True)
    scheme_apply_parser.add_argument("--revision", type=int, required=True)
    scheme_apply_parser.add_argument("--expected-fingerprint", required=True)
    add_quality(scheme_apply_parser)
    return parser


def _fail(code: str, message: str) -> int:
    print(json.dumps({"ok": False, "error": {"code": code, "message": message}}, ensure_ascii=False))
    return 2


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    root = Path(args.root).resolve()
    state_root = Path(args.state_root).resolve() if getattr(args, "state_root", None) else root
    if not (root / "dspstudio" / "render.py").is_file():
        return _fail("BACKEND_NOT_FOUND", f"dspstudio backend was not found below {root}")
    # Resolve the backend explicitly; the bridge can live inside the plugin.
    sys.path.insert(0, str(root))
    from dspstudio.cards import DspError

    try:
        if args.command == "scheme-history":
            payload = {
                "schema": "dspstudio.volumio.scheme_history.v1",
                "attempts": history_records(args.history_root),
            }
        elif args.command == "scheme-apply":
            payload = scheme_apply(
                root, args.profile, args.scheme_id, args.revision, args.expected_fingerprint,
                Path(args.data_root).resolve(), Path(args.state_root).resolve(), Path(args.history_root).resolve(),
                args.output_rate, args.output_format, args.resampler_profile,
            )
        elif args.command in SCHEME_COMMANDS:
            data_root = Path(args.data_root).resolve()
            store = _scheme_store(data_root)
            if args.command == "schemes":
                payload = {"schema": "dspstudio.volumio.schemes.v1", "schemes": store.list_schemes()}
            elif args.command == "scheme-get":
                view = store.get_scheme(args.scheme_id, args.revision)
                payload = {"schema": "dspstudio.volumio.scheme.v1", **view}
            elif args.command == "scheme-create":
                view = store.create_scheme(_scheme_input())
                payload = {"schema": "dspstudio.volumio.scheme.v1", **view}
            elif args.command == "scheme-update":
                view = store.update_scheme(
                    args.scheme_id, _scheme_input(), expected_revision=args.expected_revision
                )
                payload = {"schema": "dspstudio.volumio.scheme.v1", **view}
            elif args.command == "scheme-delete":
                payload = store.delete_scheme(args.scheme_id, expected_revision=args.expected_revision)
            elif args.command == "scheme-export":
                payload = store.export_scheme(args.scheme_id)
            elif args.command == "scheme-import":
                payload = store.import_scheme(_scheme_input())
                payload = {"schema": "dspstudio.volumio.scheme.v1", **payload}
            elif args.command == "scheme-preview":
                payload = scheme_preview(
                    root,
                    args.profile,
                    args.scheme_id,
                    args.revision,
                    data_root,
                    Path(args.state_root).resolve() if args.state_root else None,
                    args.output_rate, args.output_format, args.resampler_profile,
                )
            else:
                descriptor, _, matrix_path, dsp_path = _load_template(root, args.template)
                from dspstudio import render
                from dspstudio.generic_profiles import profile_required_channels
                from dspstudio.scheme_draft import draft_from_artifacts

                needed = profile_required_channels(render.load_matrix_spec(matrix_path))
                if needed > args.channels:
                    raise DspError(
                        "TEMPLATE_CHANNELS_UNSUPPORTED",
                        f"Template {args.template} needs output {needed}, but the selected playback device has only "
                        f"{args.channels} channels. Choose a smaller template for this card.",
                        required_channels=needed,
                        available_channels=args.channels,
                    )
                draft = draft_from_artifacts(
                    args.template, matrix_path, dsp_path, channels=args.channels
                )
                payload = {
                    "schema": "dspstudio.volumio.scheme_draft.v1",
                    "base_id": args.template,
                    "base_title": descriptor.get("title") or args.template,
                    "scheme": draft["scheme"],
                    "omitted_filters": draft["omitted_filters"],
                }
        elif args.command == "catalog":
            payload = catalog(root, state_root)
        elif args.command == "preview":
            payload = preview(
                root, args.profile, args.template, state_root,
                args.output_rate, args.output_format, args.resampler_profile,
            )
        else:
            # Validate whitelisted template/profile names before asking for root.
            profile, _ = _profile(root, args.profile)
            _, _, matrix, dsp_path = _load_template(root, args.template)
            from dspstudio import cli

            with tempfile.TemporaryDirectory(prefix="dspstudio-profile-") as temporary:
                profile_path = _write_profile_snapshot(profile, Path(temporary) / "card_profile.json")
                command = [
                    "apply",
                    "--profile", str(profile_path),
                    "--matrix", str(matrix),
                    "--evidence", args.evidence,
                    "--service", "camilladsp",
                    "--active", str(state_root / "configs" / "active.yml"),
                    "--binary", str(root / "bin" / "camilladsp"),
                    "--json",
                    "--output-rate", args.output_rate,
                    "--output-format", args.output_format,
                    "--resampler-profile", args.resampler_profile,
                ]
                if dsp_path:
                    command.extend(["--dsp-profile", str(dsp_path)])
                return int(cli.main(command))
        print(json.dumps({"ok": True, **payload}, ensure_ascii=False))
        return 0
    except ValueError as error:
        return _fail("INVALID_REQUEST", str(error))
    except DspError as error:
        print(json.dumps({"ok": False, "error": error.as_dict()}, ensure_ascii=False))
        return 2
    except OSError as error:
        return _fail("BACKEND_IO_ERROR", str(error))


if __name__ == "__main__":
    raise SystemExit(main())
