"""Command line interface for profile-based DSP Studio playback configuration."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .cards import (
    Card,
    DspError,
    FormatChoice,
    PcmCapabilities,
    enumerate_cards,
    probe_pcm,
    read_runtime_status,
    select_format,
)
from .profiles import CardProfile, load_card_profile, resolve_card
from .render import load_matrix_spec, render_live_config
from .service import (
    owner_tgid,
    service_state,
    start_and_wait,
    stop_and_wait,
    systemd_available,
)

DEFAULT_ROOT = Path(__file__).resolve().parent.parent
EVIDENCE_SCHEMA = "dspstudio.apply_evidence.v1"


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def _print_json(payload: Any) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def _probe_card(
    profile: CardProfile, card: Card
) -> tuple[dict[str, Any], PcmCapabilities | None]:
    runtime = read_runtime_status(card.index, profile.device)
    if runtime.get("busy"):
        return runtime, None
    return runtime, probe_pcm(card, profile.device)


def _load_inputs(args: argparse.Namespace) -> tuple[CardProfile, dict[str, Any]]:
    profile = load_card_profile(Path(args.profile))
    spec = load_matrix_spec(Path(args.matrix))
    return profile, spec


def _load_dsp_profile(args: argparse.Namespace, spec: dict[str, Any]) -> dict[str, Any] | None:
    path = getattr(args, "dsp_profile", None)
    if not path:
        return None
    from .dsp import load_dsp_profile

    return load_dsp_profile(Path(path), matrix=spec)


def cmd_cards(args: argparse.Namespace) -> int:
    cards = enumerate_cards()
    payload: dict[str, Any] = {"schema": "dspstudio.cards.v1", "cards": []}
    for card in cards:
        card_data = card.as_dict()
        card_data["playback"] = []
        for device in card.playback_devices:
            runtime = read_runtime_status(card.index, device)
            item: dict[str, Any] = {"device": device, **runtime}
            if args.probe and not runtime.get("busy"):
                try:
                    item["capabilities"] = probe_pcm(card, device).as_dict()
                except DspError as error:
                    item["probe_error"] = error.as_dict()
            card_data["playback"].append(item)
        payload["cards"].append(card_data)
    if args.json:
        _print_json(payload)
        return 0
    for card in payload["cards"]:
        usb = card["usb"]
        identity = f"USB {usb['vid']}:{usb['pid']} sn={usb['serial']}" if usb else "non-USB"
        print(f"card {card['index']}  id={card['card_id']}  {identity}")
        for pcm in card["playback"]:
            state = pcm.get("state", "closed")
            params = pcm.get("hw_params", {})
            active = (
                f" {params.get('format')} {params.get('rate')} Hz {params.get('channels')} ch"
                if params
                else ""
            )
            print(f"  playback device {pcm['device']}: {state}{active}")
            caps = pcm.get("capabilities")
            if caps:
                print(f"    Camilla formats: {', '.join(caps['formats']) or 'none'}")
                print(
                    f"    channels: {caps['channels']}  rates: {caps['rates']}  "
                    f"raw formats: {' '.join(caps['raw_formats'])}"
                )
            if pcm.get("probe_error"):
                print(f"    probe: {pcm['probe_error']['code']}: {pcm['probe_error']['message']}")
    return 0


def cmd_inspect(args: argparse.Namespace) -> int:
    profile = load_card_profile(Path(args.profile))
    cards = enumerate_cards()
    card = resolve_card(profile, cards)
    runtime, capabilities = _probe_card(profile, card)
    payload: dict[str, Any] = {
        "ok": True,
        "profile": profile.as_dict(),
        "card": card.as_dict(),
        "runtime": runtime,
        "idle": not runtime.get("busy", False),
    }
    if capabilities is not None:
        payload["capabilities"] = capabilities.as_dict()
    if args.json:
        _print_json(payload)
        return 0
    print(f"Profile {profile.id} -> card {card.index} id={card.card_id}, device {profile.device}")
    print(f"USB: {card.usb.as_dict() if card.usb else 'not a USB card'}")
    print(f"Runtime: {json.dumps(runtime, ensure_ascii=False)}")
    if capabilities is not None:
        print(f"Capabilities: {json.dumps(capabilities.as_dict(), ensure_ascii=False)}")
    else:
        print("Card is busy; capabilities were not probed and nothing was changed.")
    return 0


def cmd_render(args: argparse.Namespace) -> int:
    profile, spec = _load_inputs(args)
    dsp_profile = _load_dsp_profile(args, spec)
    card = resolve_card(profile, enumerate_cards())
    runtime, capabilities = _probe_card(profile, card)
    if runtime.get("busy") or capabilities is None:
        raise DspError(
            "DEVICE_BUSY",
            f"ALSA card {card.card_id} is busy; render requires an idle device for capability probing",
            runtime=runtime,
        )
    choice = select_format(
        card,
        capabilities,
        channels_required=profile.channels,
        format_preferences=profile.format_preferences,
        rate_preferences=profile.rate_preferences,
        capture_rate=profile.capture_rate,
    )
    if dsp_profile is not None:
        from .dsp import validate_dsp_profile

        dsp_profile = validate_dsp_profile(dsp_profile, matrix=spec, rate=choice.rate)
    text = render_live_config(
        spec, profile, card_id=card.card_id, choice=choice, dsp_profile=dsp_profile
    )
    output = Path(args.output)
    _atomic_write(output, text.encode("utf-8"))
    payload = {
        "ok": True,
        "profile": profile.id,
        "card": card.as_dict(),
        "capabilities": capabilities.as_dict(),
        "selected": choice.as_dict(),
        "matrix": spec["name"],
        "dsp_profile": dsp_profile["id"] if dsp_profile is not None else None,
        "output": str(output),
        "sha256": _sha256(text.encode("utf-8")),
    }
    if args.json:
        _print_json(payload)
    else:
        print(
            f"Rendered {output} for {card.card_id} device {profile.device}: "
            f"{choice.rate} Hz {choice.format}, resampling={choice.resampling}"
        )
    return 0


def _check_with_camilladsp(binary: Path, config: Path) -> dict[str, Any]:
    if not binary.is_file():
        raise DspError("CAMILLADSP_BINARY_MISSING", f"CamillaDSP binary not found: {binary}")
    try:
        result = subprocess.run(
            [str(binary), "-c", str(config)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise DspError("CONFIG_CHECK_FAILED", f"Could not run CamillaDSP config check: {error}") from error
    combined = (result.stdout + "\n" + result.stderr).strip()
    if result.returncode != 0 or "Config is valid" not in result.stdout:
        raise DspError(
            "CONFIG_CHECK_FAILED",
            f"CamillaDSP rejected the generated config: {combined[-1000:]}",
            exit_code=result.returncode,
            output=combined[-4000:],
        )
    return {"exit_code": result.returncode, "output": combined[-4000:]}


def _verify_live(
    card: Card,
    profile: CardProfile,
    choice: FormatChoice,
    state: dict[str, Any],
    *,
    timeout: float = 6.0,
) -> dict[str, Any]:
    """Wait until the service's own process has opened the card with chosen params."""
    import time

    deadline = time.monotonic() + timeout
    problems: list[str] = []
    last: dict[str, Any] = {}
    while True:
        state = service_state(state["unit"])
        last = read_runtime_status(card.index, profile.device)
        problems = []
        if state["active_state"] != "active":
            problems.append(f"service state {state['active_state']}/{state['sub_state']}")
        if not last.get("busy"):
            problems.append("playback PCM is not open")
        else:
            tid = last.get("owner_pid")
            tgid = owner_tgid(tid) if tid else None
            if tgid != state["main_pid"]:
                problems.append(
                    f"PCM owner tid={tid} tgid={tgid} is not service MainPID={state['main_pid']}"
                )
            params = last.get("hw_params", {})
            if params.get("camilla_format") != choice.format:
                problems.append(f"active format {params.get('format')!r} != {choice.format!r}")
            if params.get("channels") != profile.channels:
                problems.append(f"active channels {params.get('channels')!r} != {profile.channels}")
            if params.get("rate") != choice.rate:
                problems.append(f"active rate {params.get('rate')!r} != {choice.rate}")
        if not problems:
            return {"service": state, "runtime": last, "verified": True}
        if time.monotonic() >= deadline:
            raise DspError(
                "LIVE_VERIFICATION_FAILED",
                "Service did not open the expected playback parameters: " + "; ".join(problems),
                service=state,
                runtime=last,
                problems=problems,
            )
        time.sleep(0.2)


def _write_evidence(path: str | None, payload: dict[str, Any]) -> None:
    if not path:
        return
    _atomic_write(Path(path), (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


def _rollback(
    *,
    service: str,
    active: Path,
    previous: Path,
    old_bytes: bytes | None,
    replaced: bool,
    was_active: bool,
) -> dict[str, Any]:
    """Best-effort restore of the exact previous config and service state."""
    result: dict[str, Any] = {"attempted": True, "ok": False}
    try:
        stop_and_wait(service)
        if replaced:
            if old_bytes is None:
                active.unlink(missing_ok=True)
            else:
                _atomic_write(active, old_bytes)
        if was_active:
            result["service"] = start_and_wait(service)
        else:
            result["service"] = service_state(service)
        if old_bytes is not None and active.is_file():
            result["active_sha256"] = _sha256(active.read_bytes())
            result["previous_config_restored"] = active.read_bytes() == old_bytes
            if not result["previous_config_restored"]:
                raise RuntimeError("active.yml content differs from saved previous config")
        result["ok"] = True
    except Exception as error:  # rollback must report rather than hide the original failure
        result["error"] = f"{type(error).__name__}: {error}"
        try:
            result["service_after_failure"] = service_state(service)
        except Exception:
            pass
    return result


def _service_auto_restarting(state: dict[str, Any]) -> bool:
    """Return whether systemd is retrying a failed start of the service."""
    return state.get("active_state") == "activating" and state.get("sub_state") == "auto-restart"


def cmd_apply(args: argparse.Namespace) -> int:
    if not hasattr(os, "geteuid") or os.geteuid() != 0:
        raise DspError("NEEDS_ROOT", "apply needs root for systemctl stop/start and ALSA probing")
    if not systemd_available():
        raise DspError("SYSTEMD_UNAVAILABLE", "apply is supported only on Linux with systemd")
    profile, spec = _load_inputs(args)
    dsp_profile = _load_dsp_profile(args, spec)
    active = Path(args.active).resolve()
    binary = Path(args.binary).resolve()
    service = args.service
    old_bytes = active.read_bytes() if active.is_file() else None
    expected_active = getattr(args, "expected_active_sha256", None)
    current_active_sha = _sha256(old_bytes) if old_bytes is not None else ""
    if expected_active is not None and expected_active != current_active_sha:
        raise DspError(
            "PLAN_STALE",
            "active config changed after the preview; prepare and confirm a new plan",
        )
    previous = active.with_name(active.name + ".previous")

    cards = enumerate_cards()
    card = resolve_card(profile, cards)  # identity failure happens before any change
    before_state = service_state(service)
    auto_restarting = _service_auto_restarting(before_state)
    if before_state["active_state"] not in {"active", "inactive"} and not auto_restarting:
        raise DspError(
            "SERVICE_NOT_SETTLED",
            f"{service} is {before_state['active_state']}/{before_state['sub_state']}; retry when settled",
            service=before_state,
        )
    was_active = before_state["active_state"] == "active"
    evidence: dict[str, Any] = {
        "schema": EVIDENCE_SCHEMA,
        "timestamp_utc": _utc_now(),
        "ok": False,
        "profile": profile.as_dict(),
        "matrix": spec["name"],
        "dsp_profile": dsp_profile["id"] if dsp_profile is not None else None,
        "card": card.as_dict(),
        "active_config": str(active),
        "service_before": before_state,
        "service_auto_restarting": auto_restarting,
        "active_sha256_before": _sha256(old_bytes) if old_bytes is not None else None,
    }
    replaced = False
    staging = active.with_name(active.name + ".staging")
    try:
        # An auto-restarting unit still holds a failing process; stop it before
        # replacing the config that systemd keeps trying to start.  Do not treat
        # it as healthy on rollback: the previous config was already failing.
        stopped = stop_and_wait(service) if (was_active or auto_restarting) else service_state(service)
        evidence["service_stopped"] = stopped
        runtime, capabilities = _probe_card(profile, card)
        evidence["runtime_idle"] = runtime
        if runtime.get("busy") or capabilities is None:
            raise DspError(
                "DEVICE_BUSY",
                f"{card.card_id} is still busy after stopping {service}; "
                f"owner pid {runtime.get('owner_pid')} state {runtime.get('state')}",
                runtime=runtime,
            )
        evidence["capabilities"] = capabilities.as_dict()
        from .output_quality import normalize_quality

        requested_quality = normalize_quality(
            getattr(args, "output_rate", "auto"),
            getattr(args, "output_format", "auto"),
            getattr(args, "resampler_profile", "Balanced"),
        )
        evidence["requested_output_quality"] = requested_quality
        format_preferences = (
            [requested_quality["output_format"]]
            if requested_quality["output_format"] != "auto"
            else list(profile.format_preferences)
        )
        rate_preferences = (
            [int(requested_quality["output_rate"])]
            if requested_quality["output_rate"] != "auto"
            else list(profile.rate_preferences)
        )
        choice = select_format(
            card,
            capabilities,
            channels_required=profile.channels,
            format_preferences=format_preferences,
            rate_preferences=rate_preferences,
            capture_rate=profile.capture_rate,
        )
        evidence["selected"] = choice.as_dict()
        if dsp_profile is not None:
            from .dsp import validate_dsp_profile

            dsp_profile = validate_dsp_profile(dsp_profile, matrix=spec, rate=choice.rate)
        rendered = render_live_config(
            spec, profile, card_id=card.card_id, choice=choice, dsp_profile=dsp_profile,
            resampler_profile=requested_quality["resampler_profile"],
        )
        rendered_bytes = rendered.encode("utf-8")
        evidence["rendered_sha256"] = _sha256(rendered_bytes)
        evidence["rendered_config"] = rendered
        _atomic_write(staging, rendered_bytes)
        evidence["camilladsp_check"] = _check_with_camilladsp(binary, staging)
        if old_bytes is not None:
            _atomic_write(previous, old_bytes)
            evidence["previous_backup"] = str(previous)
            evidence["previous_backup_sha256"] = _sha256(previous.read_bytes())
        os.replace(staging, active)
        replaced = True
        after_state = start_and_wait(service)
        live = _verify_live(card, profile, choice, after_state)
        evidence["service_after"] = live["service"]
        evidence["runtime_after"] = live["runtime"]
        evidence["verified_live"] = True
        evidence["ok"] = True
        evidence["active_sha256_after"] = _sha256(active.read_bytes())
        evidence["timestamp_completed_utc"] = _utc_now()
        _write_evidence(args.evidence, evidence)
        if args.json:
            _print_json(evidence)
        else:
            print(
                f"APPLIED: {profile.id} on {card.card_id} dev {profile.device}; "
                f"{choice.rate} Hz {choice.format}; service active, card owned by MainPID."
            )
        return 0
    except BaseException as error:
        rollback = _rollback(
            service=service,
            active=active,
            previous=previous,
            old_bytes=old_bytes,
            replaced=replaced,
            was_active=was_active,
        )
        evidence["rollback"] = rollback
        evidence["ok"] = False
        if isinstance(error, DspError):
            evidence["error"] = error.as_dict()
        else:
            evidence["error"] = {"code": "INTERNAL_ERROR", "message": f"{type(error).__name__}: {error}"}
        evidence["timestamp_completed_utc"] = _utc_now()
        _write_evidence(args.evidence, evidence)
        staging.unlink(missing_ok=True)
        if isinstance(error, KeyboardInterrupt):
            raise
        if not rollback.get("ok"):
            raise DspError(
                "ROLLBACK_FAILED",
                f"{type(error).__name__}: {error}; restoring previous state also failed: {rollback.get('error')}",
                evidence=evidence,
            ) from error
        if isinstance(error, DspError):
            raise DspError(
                error.code,
                f"{error.message} (previous config and service state restored)",
                rolled_back=True,
                **error.details,
            ) from error
        raise DspError(
            "APPLY_FAILED_ROLLED_BACK",
            f"{type(error).__name__}: {error}; previous config and service state restored",
            rolled_back=True,
        ) from error


def cmd_status(args: argparse.Namespace) -> int:
    state = service_state(args.service)
    active = Path(args.active)
    payload = {
        "service": state,
        "active_config": str(active),
        "exists": active.is_file(),
        "sha256": _sha256(active.read_bytes()) if active.is_file() else None,
    }
    if args.json:
        _print_json(payload)
    else:
        print(
            f"{state['unit']}: {state['active_state']}/{state['sub_state']} pid={state['main_pid']} "
            f"restarts={state['restarts']}"
        )
        print(f"active config {active} sha256={payload['sha256']}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python3 -m dspstudio",
        description="Profile-driven ALSA/CamillaDSP routing for Raspberry DSP Studio",
    )
    commands = parser.add_subparsers(dest="command", required=True)

    cards = commands.add_parser("cards", help="enumerate ALSA cards and PCM runtime state")
    cards.add_argument("--probe", action="store_true", help="probe idle cards with a 1 ms silent WAV")
    cards.add_argument("--json", action="store_true")
    cards.set_defaults(func=cmd_cards)

    inspect = commands.add_parser("inspect", help="resolve a profile and show negotiated-capability input")
    inspect.add_argument("--profile", required=True)
    inspect.add_argument("--json", action="store_true")
    inspect.set_defaults(func=cmd_inspect)

    render = commands.add_parser("render", help="render a config for an idle card without stopping services")
    render.add_argument("--profile", required=True)
    render.add_argument("--matrix", required=True)
    render.add_argument("--dsp-profile", default=None, help="optional dspstudio.dsp_profile.v1 JSON")
    render.add_argument("--output", required=True)
    render.add_argument("--json", action="store_true")
    render.set_defaults(func=cmd_render)

    apply = commands.add_parser("apply", help="guarded live switch: stop, probe, validate, activate, verify")
    apply.add_argument("--profile", required=True)
    apply.add_argument("--matrix", required=True)
    apply.add_argument("--dsp-profile", default=None, help="optional dspstudio.dsp_profile.v1 JSON")
    apply.add_argument("--service", default="camilladsp")
    apply.add_argument("--active", default=str(DEFAULT_ROOT / "configs" / "active.yml"))
    apply.add_argument("--binary", default=str(DEFAULT_ROOT / "bin" / "camilladsp"))
    apply.add_argument("--evidence", default=None)
    apply.add_argument("--output-rate", default="auto")
    apply.add_argument("--output-format", default="auto")
    apply.add_argument("--resampler-profile", default="Balanced")
    apply.add_argument(
        "--expected-active-sha256",
        default=None,
        help="refuse the switch before touching audio if active config differs from the prepared plan",
    )
    apply.add_argument("--json", action="store_true")
    apply.set_defaults(func=cmd_apply)

    status = commands.add_parser("status", help="show CamillaDSP service and active config hash")
    status.add_argument("--service", default="camilladsp")
    status.add_argument("--active", default=str(DEFAULT_ROOT / "configs" / "active.yml"))
    status.add_argument("--json", action="store_true")
    status.set_defaults(func=cmd_status)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return int(args.func(args))
    except DspError as error:
        if getattr(args, "json", False):
            _print_json({"ok": False, "error": error.as_dict()})
        else:
            print(f"ERROR {error.code}: {error.message}", file=sys.stderr)
            if error.details and os.environ.get("DSPSTUDIO_DEBUG"):
                print(json.dumps(error.details, ensure_ascii=False, indent=2), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
