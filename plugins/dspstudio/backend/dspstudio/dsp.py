"""Validate and render an optional, explicit per-output DSP profile.

The routing matrix stays the single source of truth for channel mapping.  A DSP
profile adds only what is declared: ordered filters, delay, trim/polarity and a
limiter.  Nothing in this module invents a crossover or room correction curve.
"""
from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Any

from .cards import DspError
from .render import OUTPUT_COUNT, _num, _yaml_string

SCHEMA = "dspstudio.dsp_profile.v1"
_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def _invalid(message: str) -> DspError:
    return DspError("DSP_PROFILE_INVALID", message)


def _check_keys(obj: dict[str, Any], allowed: set[str], where: str) -> None:
    unknown = sorted(set(obj) - allowed)
    if unknown:
        raise _invalid(f"{where}: unknown key(s) {unknown}; allowed {sorted(allowed)}")


def _number(value: Any, where: str, low: float, high: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise _invalid(f"{where} must be numeric")
    if not math.isfinite(value) or not low <= value <= high:
        raise _invalid(f"{where} must be in {low}..{high}")
    return float(value)


def _bool(value: Any, where: str) -> bool:
    if not isinstance(value, bool):
        raise _invalid(f"{where} must be true or false")
    return value


def _filter(data: Any, where: str, rate: int | None) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise _invalid(f"{where}: filter must be an object")
    kind = data.get("type")
    if not isinstance(kind, str) or not kind:
        raise _invalid(f"{where}: filter type must be a non-empty string")
    nyquist = rate / 2 if rate is not None else None

    def frequency(value: Any) -> float:
        freq = _number(value, f"{where}.freq_hz", 1.0, 24000.0)
        if nyquist is not None and freq >= nyquist:
            raise _invalid(f"{where}.freq_hz {freq:g} must be below Nyquist {nyquist:g} Hz")
        return freq

    if kind in {"highpass", "lowpass"}:
        _check_keys(data, {"type", "freq_hz", "q"}, where)
        if "freq_hz" not in data or "q" not in data:
            raise _invalid(f"{where}: {kind} requires freq_hz and q")
        return {"type": kind, "freq_hz": frequency(data["freq_hz"]), "q": _number(data["q"], f"{where}.q", 0.001, 100.0)}
    if kind in {"peaking", "lowshelf", "highshelf"}:
        _check_keys(data, {"type", "freq_hz", "gain_db", "q"}, where)
        if not {"freq_hz", "gain_db", "q"} <= set(data):
            raise _invalid(f"{where}: {kind} requires freq_hz, gain_db and q")
        return {
            "type": kind,
            "freq_hz": frequency(data["freq_hz"]),
            "gain_db": _number(data["gain_db"], f"{where}.gain_db", -24.0, 24.0),
            "q": _number(data["q"], f"{where}.q", 0.001, 100.0),
        }
    if kind in {"linkwitz_riley_highpass", "linkwitz_riley_lowpass"}:
        _check_keys(data, {"type", "freq_hz", "order"}, where)
        if not {"freq_hz", "order"} <= set(data):
            raise _invalid(f"{where}: {kind} requires freq_hz and order")
        order = data["order"]
        if isinstance(order, bool) or not isinstance(order, int) or order not in {2, 4, 6, 8, 10, 12, 14, 16}:
            raise _invalid(f"{where}.order must be an even integer 2..16")
        return {"type": kind, "freq_hz": frequency(data["freq_hz"]), "order": order}
    if kind in {"butterworth_highpass", "butterworth_lowpass"}:
        _check_keys(data, {"type", "freq_hz", "order"}, where)
        if not {"freq_hz", "order"} <= set(data):
            raise _invalid(f"{where}: {kind} requires freq_hz and order")
        order = data["order"]
        if isinstance(order, bool) or not isinstance(order, int) or not 1 <= order <= 16:
            raise _invalid(f"{where}.order must be an integer 1..16 for Butterworth")
        return {"type": kind, "freq_hz": frequency(data["freq_hz"]), "order": order}
    raise _invalid(f"{where}: unsupported filter type {kind!r}")


def _potential_boost(filter_spec: dict[str, Any]) -> bool:
    kind = filter_spec["type"]
    if kind in {"peaking", "lowshelf", "highshelf"}:
        return filter_spec["gain_db"] > 0
    # A second-order section with Q above Butterworth 0.707 has a resonant peak.
    return kind in {"highpass", "lowpass"} and filter_spec["q"] > math.sqrt(0.5) + 1e-9


def validate_dsp_profile(data: Any, *, matrix: dict[str, Any] | None = None, rate: int | None = None) -> dict[str, Any]:
    """Return a fully populated eight-output profile or raise DSP_PROFILE_INVALID."""
    if not isinstance(data, dict):
        raise _invalid("DSP profile must be a JSON object")
    _check_keys(data, {"schema", "id", "description", "outputs"}, "profile")
    if data.get("schema") != SCHEMA:
        raise _invalid(f"profile.schema must be {SCHEMA!r}")
    profile_id = data.get("id")
    if not isinstance(profile_id, str) or not _ID.match(profile_id):
        raise _invalid("profile.id must match [a-z0-9][a-z0-9_-]{0,63}")
    description = data.get("description", "")
    if not isinstance(description, str):
        raise _invalid("profile.description must be a string")
    outputs_in = data.get("outputs")
    if not isinstance(outputs_in, list):
        raise _invalid("profile.outputs must be a list (it may be empty for a neutral profile)")

    normalized: dict[int, dict[str, Any]] = {
        index: {"output": index, "gain_db": 0.0, "inverted": False, "delay_ms": 0.0, "filters": [], "limiter": None, "compressor": None}
        for index in range(1, OUTPUT_COUNT + 1)
    }
    for position, item in enumerate(outputs_in):
        where = f"outputs[{position}]"
        if not isinstance(item, dict):
            raise _invalid(f"{where} must be an object")
        _check_keys(item, {"output", "gain_db", "inverted", "delay_ms", "filters", "limiter", "compressor"}, where)
        dest = item.get("output")
        if isinstance(dest, bool) or not isinstance(dest, int) or not 1 <= dest <= OUTPUT_COUNT:
            raise _invalid(f"{where}.output must be an integer 1..8")
        if dest in {existing["output"] for existing in outputs_in[:position] if isinstance(existing, dict)}:
            raise _invalid(f"output {dest} is listed more than once")
        filters_in = item.get("filters", [])
        if not isinstance(filters_in, list):
            raise _invalid(f"output {dest}: filters must be a list")
        if len(filters_in) > 32:
            raise _invalid(f"output {dest}: at most 32 filters per output are supported")
        limiter_in = item.get("limiter")
        limiter: dict[str, Any] | None = None
        if limiter_in is not None:
            if not isinstance(limiter_in, dict):
                raise _invalid(f"output {dest}: limiter must be an object or null")
            _check_keys(limiter_in, {"clip_db", "soft_clip"}, f"output {dest}.limiter")
            if "clip_db" not in limiter_in:
                raise _invalid(f"output {dest}: limiter requires clip_db")
            limiter = {
                "clip_db": _number(limiter_in["clip_db"], f"output {dest}.limiter.clip_db", -150.0, 0.0),
                "soft_clip": _bool(limiter_in.get("soft_clip", False), f"output {dest}.limiter.soft_clip"),
            }
        gain_db = item.get("gain_db", 0)
        compressor_in = item.get("compressor")
        compressor: dict[str, Any] | None = None
        if compressor_in is not None:
            if not isinstance(compressor_in, dict):
                raise _invalid(f"output {dest}: compressor must be an object or null")
            _check_keys(compressor_in, {"threshold_db", "ratio", "attack_ms", "release_ms", "makeup_gain_db"}, f"output {dest}.compressor")
            if not {"threshold_db", "ratio", "attack_ms", "release_ms", "makeup_gain_db"} <= set(compressor_in):
                raise _invalid(f"output {dest}.compressor: threshold_db, ratio, attack_ms, release_ms and makeup_gain_db are required")
            compressor = {
                "threshold_db": _number(compressor_in["threshold_db"], f"output {dest}.compressor.threshold_db", -60.0, 0.0),
                "ratio": _number(compressor_in["ratio"], f"output {dest}.compressor.ratio", 1.0, 20.0),
                "attack_ms": _number(compressor_in["attack_ms"], f"output {dest}.compressor.attack_ms", 0.1, 1000.0),
                "release_ms": _number(compressor_in["release_ms"], f"output {dest}.compressor.release_ms", 1.0, 5000.0),
                "makeup_gain_db": _number(compressor_in["makeup_gain_db"], f"output {dest}.compressor.makeup_gain_db", -24.0, 24.0),
            }
        normalized[dest] = {
            "output": dest,
            "gain_db": _number(gain_db, f"output {dest}.gain_db", -150.0, 150.0),
            "inverted": _bool(item.get("inverted", False), f"output {dest}.inverted"),
            "delay_ms": _number(item.get("delay_ms", 0), f"output {dest}.delay_ms", 0.0, 1000.0),
            "filters": [_filter(spec, f"output {dest}.filters[{i}]", rate) for i, spec in enumerate(filters_in)],
            "limiter": limiter,
            "compressor": compressor,
        }

    for dest, out in normalized.items():
        # Worst-case matrix gain is already validated to <= 1.0 by render.py.
        worst = matrix["outputs"][dest - 1]["worst_case_gain"] if matrix is not None else 0.0
        effective = worst * 10 ** (out["gain_db"] / 20)
        if out["compressor"] is not None:
            effective *= 10 ** (max(out["compressor"]["makeup_gain_db"], 0.0) / 20)
        if out["limiter"] is None and (effective > 1.000001 or any(_potential_boost(f) for f in out["filters"])):
            raise _invalid(
                f"output {dest}: gain/filter could exceed 0 dBFS; provide a limiter with clip_db <= 0"
            )

    return {
        "schema": SCHEMA,
        "id": profile_id,
        "description": description,
        "outputs": [normalized[index] for index in range(1, OUTPUT_COUNT + 1)],
    }


def load_dsp_profile(path: Path, *, matrix: dict[str, Any], rate: int | None = None) -> dict[str, Any]:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise DspError("DSP_PROFILE_INVALID", f"cannot read DSP profile {path}: {error}") from error
    return validate_dsp_profile(data, matrix=matrix, rate=rate)


def render_dsp_sections(
    profile: dict[str, Any], *, choices: list[tuple[int, int]]
) -> tuple[list[str], list[str], list[str]]:
    """Render named filters, pipeline stages and optional compressors.

    ``choices`` is (physical channel, logical output), one entry per playback
    channel. Names follow the logical output; pipeline channels use physical
    indexes so wiring follows the negotiated card permutation.
    """
    filter_lines: list[str] = []
    pipeline_lines: list[str] = []
    processor_lines: list[str] = []
    for dest in profile["outputs"]:
        logical = dest["output"]
        target = next((physical for physical, logical_no in choices if logical_no == logical), None)
        if target is None:
            continue
        prefix = f"dsp_out{logical}"
        def add_filter_step(name: str) -> None:
            # One Filter step per module makes each stage independently
            # bypassable in CamillaDSP without touching its neighbours.
            pipeline_lines.extend([
                "  - type: Filter",
                f"    channels: [{target}]",
                f"    names: [{name}]",
                "    bypassed: false",
            ])

        for index, spec in enumerate(dest["filters"], start=1):
            name = f"{prefix}_f{index}_{spec['type']}"
            add_filter_step(name)
            kind = spec["type"]
            if kind in {"linkwitz_riley_highpass", "linkwitz_riley_lowpass",
                        "butterworth_highpass", "butterworth_lowpass"}:
                family = "LinkwitzRiley" if kind.startswith("linkwitz_riley") else "Butterworth"
                side = "Highpass" if kind.endswith("highpass") else "Lowpass"
                filter_lines.extend([
                    f"  {name}:",
                    "    type: BiquadCombo",
                    "    parameters:",
                    f"      type: {family}{side}",
                    f"      freq: {_num(spec['freq_hz'])}",
                    f"      order: {spec['order']}",
                ])
            else:
                camilla_kind = {"highpass": "Highpass", "lowpass": "Lowpass", "peaking": "Peaking",
                                "lowshelf": "Lowshelf", "highshelf": "Highshelf"}[kind]
                filter_lines.extend([
                    "  " + name + ":",
                    "    type: Biquad",
                    "    parameters:",
                    f"      type: {camilla_kind}",
                    f"      freq: {_num(spec['freq_hz'])}",
                ])
                if kind not in {"highpass", "lowpass"}:
                    filter_lines.append(f"      gain: {_num(spec['gain_db'])}")
                filter_lines.append(f"      q: {_num(spec['q'])}")
        if dest["delay_ms"] > 0:
            name = f"{prefix}_delay"
            add_filter_step(name)
            filter_lines.extend([
                f"  {name}:",
                "    type: Delay",
                "    parameters:",
                f"      delay: {_num(dest['delay_ms'])}",
                "      unit: ms",
                "      subsample: true",
            ])
        if dest["gain_db"] != 0:
            name = f"{prefix}_gain"
            add_filter_step(name)
            filter_lines.extend([
                f"  {name}:",
                "    type: Gain",
                "    parameters:",
                f"      gain: {_num(dest['gain_db'])}",
                "      inverted: false",
                "      mute: false",
                "      scale: dB",
            ])
        if dest["inverted"]:
            name = f"{prefix}_polarity"
            add_filter_step(name)
            filter_lines.extend([
                f"  {name}:",
                "    type: Gain",
                "    parameters:",
                "      gain: 0.0",
                "      inverted: true",
                "      mute: false",
                "      scale: dB",
            ])
        limiter_name: str | None = None
        if dest["limiter"] is not None:
            limiter_name = f"{prefix}_limiter"
            filter_lines.extend([
                f"  {limiter_name}:",
                "    type: Limiter",
                "    parameters:",
                f"      clip_limit: {_num(dest['limiter']['clip_db'])}",
                f"      soft_clip: {'true' if dest['limiter']['soft_clip'] else 'false'}",
            ])
        compressor = dest.get("compressor")
        if compressor is not None:
            name = f"{prefix}_compressor"
            processor_lines.extend([
                f"  {name}:",
                "    type: Compressor",
                "    parameters:",
                f"      channels: {len(choices)}",
                f"      attack: {_num(compressor['attack_ms'] / 1000.0)}",
                f"      release: {_num(compressor['release_ms'] / 1000.0)}",
                f"      threshold: {_num(compressor['threshold_db'])}",
                f"      factor: {_num(compressor['ratio'])}",
                f"      makeup_gain: {_num(compressor['makeup_gain_db'])}",
                f"      monitor_channels: [{target}]",
                f"      process_channels: [{target}]",
            ])
            pipeline_lines.extend([
                "  - type: Processor",
                f"    name: {name}",
                "    bypassed: false",
            ])
            if limiter_name is not None:
                add_filter_step(limiter_name)
        elif limiter_name is not None:
            add_filter_step(limiter_name)
    return filter_lines, pipeline_lines, processor_lines
