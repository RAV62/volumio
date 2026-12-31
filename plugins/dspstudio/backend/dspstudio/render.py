"""Validate the neutral logical matrix and render CamillaDSP 4 YAML.

Card identity, negotiated rate/format, and the logical-to-physical channel map
are all inputs.  This module contains no model name, USB id, or hw:N constant.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from .cards import DspError, FormatChoice
from .profiles import CardProfile

OUTPUT_COUNT = 8
INPUT_CHANNELS = {"L": 0, "R": 1}
CAPTURE_DEVICE = "hw:CARD=Loopback,DEV=1"
CAPTURE_FORMAT = "S24_3_LE"


def load_matrix_spec(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise DspError("MATRIX_INVALID", f"cannot read matrix spec {path}: {error}") from error
    return validate_matrix_spec(data)


def validate_matrix_spec(data: Any) -> dict[str, Any]:
    """Validate the same L/R -> eight-output model used by stage 3."""
    if not isinstance(data, dict):
        raise DspError("MATRIX_INVALID", "matrix spec must be a JSON object")
    outputs_in = data.get("outputs")
    if not isinstance(outputs_in, list):
        raise DspError("MATRIX_INVALID", "matrix spec needs an outputs list")
    normalized: dict[int, dict[str, Any]] = {}
    for out in outputs_in:
        if not isinstance(out, dict):
            raise DspError("MATRIX_INVALID", "every output must be an object")
        dest = out.get("output")
        if isinstance(dest, bool) or not isinstance(dest, int):
            raise DspError("MATRIX_INVALID", f"output must be an integer 1..8: {dest!r}")
        if not 1 <= dest <= OUTPUT_COUNT:
            raise DspError("MATRIX_INVALID", f"output {dest} is outside 1..8")
        if dest in normalized:
            raise DspError("MATRIX_INVALID", f"output {dest} is listed more than once")
        mute = out.get("mute", False)
        if not isinstance(mute, bool):
            raise DspError("MATRIX_INVALID", f"output {dest}: mute must be true or false")
        sources_in = out.get("sources", [])
        if not isinstance(sources_in, list):
            raise DspError("MATRIX_INVALID", f"output {dest}: sources must be a list")
        sources: list[dict[str, Any]] = []
        seen: set[str] = set()
        for source in sources_in:
            if not isinstance(source, dict):
                raise DspError("MATRIX_INVALID", f"output {dest}: every source must be an object")
            name = source.get("input")
            if name not in INPUT_CHANNELS:
                raise DspError("MATRIX_INVALID", f"output {dest}: input must be 'L' or 'R', got {name!r}")
            if name in seen:
                raise DspError("MATRIX_INVALID", f"output {dest}: input {name} is used more than once")
            seen.add(name)
            gain = source.get("gain_db", 0)
            if isinstance(gain, bool) or not isinstance(gain, (int, float)):
                raise DspError("MATRIX_INVALID", f"output {dest}, input {name}: gain_db must be numeric")
            if not math.isfinite(gain) or not -150 <= gain <= 150:
                raise DspError("MATRIX_INVALID", f"output {dest}, input {name}: gain_db must be in -150..150")
            inverted = source.get("inverted", False)
            if not isinstance(inverted, bool):
                raise DspError("MATRIX_INVALID", f"output {dest}, input {name}: inverted must be true or false")
            sources.append({"input": name, "gain_db": gain, "inverted": inverted})
        worst_case = sum(10 ** (source["gain_db"] / 20) for source in sources)
        if worst_case > 1.000001:
            raise DspError(
                "MATRIX_INVALID",
                f"output {dest}: coherent full-scale gain sum {worst_case:.6g} exceeds 1.0 "
                "(0 dBFS); leave digital headroom",
            )
        normalized[dest] = {
            "output": dest,
            "mute": mute,
            "sources": sources,
            "worst_case_gain": worst_case,
        }
    missing = [index for index in range(1, OUTPUT_COUNT + 1) if index not in normalized]
    if missing:
        raise DspError("MATRIX_INVALID", f"matrix spec must describe every output; missing {missing}")
    return {
        "name": str(data.get("name", "matrix_2to8")),
        "description": str(data.get("description", "")),
        "outputs": [normalized[index] for index in range(1, OUTPUT_COUNT + 1)],
    }


def _num(value: int | float) -> str:
    return str(value) if isinstance(value, int) else format(value, ".12g")


def _yaml_string(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def render_live_config(
    spec: dict[str, Any],
    profile: CardProfile,
    *,
    card_id: str,
    choice: FormatChoice,
    capture_device: str = CAPTURE_DEVICE,
    capture_format: str = CAPTURE_FORMAT,
    dsp_profile: dict[str, Any] | None = None,
    resampler_profile: str = "Balanced",
) -> str:
    """Render one CamillaDSP v4 configuration for a resolved card."""
    from .output_quality import RESAMPLER_PROFILES

    if resampler_profile not in RESAMPLER_PROFILES:
        raise ValueError(f"unsupported resampler profile {resampler_profile!r}")
    # Resolve physical destination -> logical output by inverting the profile.
    logical_for_physical = {
        physical: logical
        for logical, physical in enumerate(profile.logical_to_physical, start=1)
    }
    labels = profile.physical_labels
    lines: list[str] = [
        "---",
        f"# GENERATED by dspstudio from matrix {spec['name']} and card profile {profile.id}; do not hand-edit.",
        f"# {spec['description']}".rstrip(),
        f"# Playback card: ALSA id {card_id}, device {profile.device}; matched {profile.match}.",
        f"# Negotiated playback: {choice.rate} Hz, {choice.format}, {profile.channels} channels.",
    ]
    if choice.resampling:
        lines.append(
            f"# Capture is fixed at {capture_format} {choice.capture_rate} Hz; "
            "rate conversion is performed by CamillaDSP, not by custom code."
        )
    if dsp_profile is None:
        dsp_comment = "# No filters/EQ/limiter are added by this routing layer."
    else:
        dsp_comment = f"# DSP profile: {dsp_profile['id']} — {dsp_profile['description']}".rstrip()
    lines.extend(
        [
            dsp_comment,
            "devices:",
            f"  samplerate: {choice.rate}",
            f"  capture_samplerate: {choice.capture_rate}",
            "  chunksize: 1024",
            "  target_level: 2048",
            "  enable_rate_adjust: true",
        ]
    )
    if choice.resampling:
        lines.extend(["  resampler:", "    type: AsyncSinc", f"    profile: {resampler_profile}"])
    lines.extend(
        [
            "  capture:",
            "    type: Alsa",
            "    channels: 2",
            f"    device: {_yaml_string(capture_device)}",
            f"    format: {capture_format}",
            "  playback:",
            "    type: Alsa",
            f"    channels: {profile.channels}",
            f"    device: {_yaml_string(f'hw:CARD={card_id},DEV={profile.device}')}",
            f"    format: {choice.format}",
            "",
            "mixers:",
            "  dspstudio_matrix:",
            "    channels:",
            "      in: 2",
            f"      out: {profile.channels}",
            "    mapping:",
        ]
    )
    for dest in range(profile.channels):
        physical = dest + 1
        logical = logical_for_physical[physical]
        out = spec["outputs"][logical - 1]
        label = f" ({labels[dest]})" if labels else ""
        lines.append(
            f"      # physical channel {physical}{label} <- logical output {logical}; "
            f"mute={str(out['mute']).lower()}; coherent FS sum={out['worst_case_gain']:.4f}"
        )
        lines.append(f"      - dest: {dest}")
        lines.append(f"        mute: {'true' if out['mute'] else 'false'}")
        if not out["sources"]:
            lines.append("        sources: []")
        else:
            lines.append("        sources:")
            for source in out["sources"]:
                lines.extend(
                    [
                        f"          - channel: {INPUT_CHANNELS[source['input']]}",
                        f"            gain: {_num(source['gain_db'])}",
                        f"            inverted: {'true' if source['inverted'] else 'false'}",
                    ]
                )
    filter_lines: list[str] = []
    dsp_pipeline: list[str] = []
    processor_lines: list[str] = []
    if dsp_profile is not None:
        from .dsp import render_dsp_sections

        # CamillaDSP channel indexes are zero-based: dest 0 is physical channel 1.
        choices = [
            (physical_index, logical_for_physical[physical_index + 1])
            for physical_index in range(profile.channels)
        ]
        filter_lines, dsp_pipeline, processor_lines = render_dsp_sections(dsp_profile, choices=choices)
    if filter_lines:
        lines.append("filters:")
        lines.extend(filter_lines)
    if processor_lines:
        lines.append("processors:")
        lines.extend(processor_lines)
    lines.extend(["pipeline:", "  - type: Mixer", "    name: dspstudio_matrix"])
    lines.extend(dsp_pipeline)
    lines.append("")
    return "\n".join(lines)
