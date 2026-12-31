"""Personal DSP schemes: a small, validated editing model (stage 7.0).

This module deliberately knows nothing about files, the Volumio UI or ALSA.
It accepts only the simple fields a person edits, normalizes them, and compiles
them into the *existing* matrix and DSP-profile representations.  CamillaDSP
coefficients are never accepted from a caller.
"""
from __future__ import annotations

import math
import re
from typing import Any

from .cards import DspError

SCHEMA = "dspstudio.user_scheme.v1"
OUTPUT_COUNT = 8
SUM_INPUT_GAIN_DB = -6.0206
LIMITER = {"clip_db": -1.0, "soft_clip": False}
MIN_GAIN_DB = -24.0
MAX_GAIN_DB = 6.0
MIN_DELAY_MS = 0.0
MAX_DELAY_MS = 20.0
MIN_CUTOFF_HZ = 20.0
MAX_CUTOFF_HZ = 20000.0
MAX_NAME = 80
MAX_NOTE = 1000
MAX_DRIVER_NAME = 48
SCHEME_ID = re.compile(r"^sch_[a-z0-9]{8,24}$")
BUILTIN_ID = re.compile(r"^[a-z0-9][a-z0-9_]{0,63}$")
KINDS = ("full", "lowpass", "highpass", "bandpass")
SOURCES = ("L", "R", "sum")
CROSSOVER_TYPES = ("linkwitz_riley", "butterworth")
EQ_TYPES = ("peaking", "lowshelf", "highshelf")
MAX_EQ_BANDS = 10
DEFAULT_COMPRESSOR = {
    "enabled": False,
    "threshold_db": -18.0,
    "ratio": 4.0,
    "attack_ms": 10.0,
    "release_ms": 200.0,
    "makeup_gain_db": 0.0,
}


def _invalid(field: str, ru: str, en: str) -> DspError:
    return DspError("USER_SCHEME_INVALID", f"{field}: {ru} / {en}", field=field)


def _keys(obj: dict[str, Any], allowed: set[str], field: str) -> None:
    unknown = sorted(set(obj) - allowed)
    if unknown:
        raise _invalid(field, f"неизвестные поля {unknown}", f"unknown field(s) {unknown}")


def _text(
    value: Any, field: str, *, maximum: int, required: bool, multiline: bool = False
) -> str:
    if not isinstance(value, str):
        raise _invalid(field, "ожидается строка", "expected a string")
    if not multiline and any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise _invalid(field, "не допускаются управляющие символы", "control characters are not allowed")
    if multiline and any((ord(char) < 32 and char not in "\n\t") or ord(char) == 127 for char in value):
        raise _invalid(field, "не допускаются управляющие символы", "control characters are not allowed")
    value = value.strip()
    if required and not value:
        raise _invalid(field, "поле обязательно", "this field is required")
    if len(value) > maximum:
        raise _invalid(field, f"не длиннее {maximum} символов", f"at most {maximum} characters")
    return value


def _number(value: Any, field: str, low: float, high: float, unit: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        raise _invalid(field, "ожидается конечное число", "expected a finite number")
    number = float(value)
    if not low <= number <= high:
        raise _invalid(
            field,
            f"допустимо от {low:g} до {high:g} {unit}".rstrip(),
            f"allowed range is {low:g}..{high:g} {unit}".rstrip(),
        )
    return number


def normalize_base(value: Any, field: str = "base") -> dict[str, Any]:
    """Validate provenance only; this function does not read either catalogue."""
    if not isinstance(value, dict):
        raise _invalid(field, "укажите основу схемы", "specify the scheme's starting point")
    kind = value.get("kind")
    if kind == "builtin":
        _keys(value, {"kind", "id"}, field)
        identifier = value.get("id")
        if not isinstance(identifier, str) or not BUILTIN_ID.fullmatch(identifier):
            raise _invalid(f"{field}.id", "неизвестный идентификатор основы", "invalid starting-point id")
        return {"kind": "builtin", "id": identifier}
    if kind == "scheme":
        _keys(value, {"kind", "scheme_id", "revision"}, field)
        identifier = value.get("scheme_id")
        revision = value.get("revision")
        if not isinstance(identifier, str) or not SCHEME_ID.fullmatch(identifier):
            raise _invalid(f"{field}.scheme_id", "неизвестный формат идентификатора", "invalid scheme id")
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            raise _invalid(f"{field}.revision", "ожидается номер ревизии", "expected a revision number")
        return {"kind": "scheme", "scheme_id": identifier, "revision": revision}
    raise _invalid(f"{field}.kind", "основа — builtin или scheme", "starting point must be builtin or scheme")


def _normalize_range(value: Any, field: str, *, rate: int | None) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _invalid(field, "укажите диапазон", "specify a frequency range")
    kind = value.get("kind")
    if kind not in KINDS:
        raise _invalid(f"{field}.kind", "диапазон: full, lowpass, highpass или bandpass", "range must be full, lowpass, highpass or bandpass")
    required = {"kind"}
    if kind in ("highpass", "bandpass"):
        required.add("low_hz")
    if kind in ("lowpass", "bandpass"):
        required.add("high_hz")
    optional = set()
    for edge in ("low", "high"):
        if f"{edge}_hz" in required:
            optional.update({f"{edge}_type", f"{edge}_order"})
    _keys(value, required | optional, field)
    missing = sorted(required - set(value))
    if missing:
        raise _invalid(field, f"для {kind} нужны поля {missing}", f"{kind} requires {missing}")
    result: dict[str, Any] = {"kind": kind}
    for key in ("low_hz", "high_hz"):
        if key not in value:
            continue
        cutoff = _number(value[key], f"{field}.{key}", MIN_CUTOFF_HZ, MAX_CUTOFF_HZ, "Hz")
        if rate is not None and cutoff >= rate / 2:
            raise _invalid(
                f"{field}.{key}",
                f"частота {cutoff:g} Гц должна быть ниже Найквиста {rate / 2:g} Гц",
                f"cutoff {cutoff:g} Hz must be below Nyquist {rate / 2:g} Hz",
            )
        result[key] = cutoff
    for edge in ("low", "high"):
        if f"{edge}_hz" not in required:
            continue
        kind_key = f"{edge}_type"
        order_key = f"{edge}_order"
        filter_type = value.get(kind_key, "linkwitz_riley")
        if filter_type not in CROSSOVER_TYPES:
            raise _invalid(f"{field}.{kind_key}", "тип среза: linkwitz_riley или butterworth", "crossover type must be linkwitz_riley or butterworth")
        order = value.get(order_key, 4)
        valid_orders = {2, 4, 6, 8, 10, 12, 14, 16} if filter_type == "linkwitz_riley" else set(range(1, 17))
        if isinstance(order, bool) or not isinstance(order, int) or order not in valid_orders:
            ru = "для Линквица — Райли нужен чётный порядок 2…16" if filter_type == "linkwitz_riley" else "для Баттерворта нужен порядок 1…16"
            en = "Linkwitz-Riley needs an even order 2..16" if filter_type == "linkwitz_riley" else "Butterworth needs an order 1..16"
            raise _invalid(f"{field}.{order_key}", ru, en)
        result[kind_key] = filter_type
        result[order_key] = order
    if kind == "bandpass" and result["low_hz"] >= result["high_hz"]:
        raise _invalid(
            f"{field}.low_hz",
            "нижняя граница должна быть меньше верхней",
            "lower cutoff must be below the upper cutoff",
        )
    return result


def _normalize_eq(value: Any, field: str, *, rate: int | None) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise _invalid(field, "PEQ: ожидается список полос", "PEQ must be a list of bands")
    if len(value) > MAX_EQ_BANDS:
        raise _invalid(field, f"PEQ: не более {MAX_EQ_BANDS} полос на выход", f"PEQ allows at most {MAX_EQ_BANDS} bands per output")
    bands: list[dict[str, Any]] = []
    for index, band in enumerate(value):
        where = f"{field}[{index}]"
        if not isinstance(band, dict):
            raise _invalid(where, "ожидается полоса PEQ", "expected a PEQ band object")
        _keys(band, {"enabled", "type", "freq_hz", "gain_db", "q"}, where)
        enabled = band.get("enabled")
        if not isinstance(enabled, bool):
            raise _invalid(f"{where}.enabled", "укажите вкл/выкл явно", "explicit enabled true/false is required")
        kind = band.get("type")
        if kind not in EQ_TYPES:
            raise _invalid(f"{where}.type", "полоса: peaking, lowshelf или highshelf", "band type must be peaking, lowshelf or highshelf")
        missing = sorted({"enabled", "type", "freq_hz", "gain_db", "q"} - set(band))
        if missing:
            raise _invalid(where, f"не хватает полей {missing}", f"missing fields {missing}")
        freq = _number(band["freq_hz"], f"{where}.freq_hz", MIN_CUTOFF_HZ, MAX_CUTOFF_HZ, "Hz")
        if rate is not None and freq >= rate / 2:
            raise _invalid(f"{where}.freq_hz", f"частота {freq:g} Гц должна быть ниже Найквиста {rate / 2:g} Гц", f"frequency {freq:g} Hz must be below Nyquist {rate / 2:g} Hz")
        bands.append({
            "enabled": enabled,
            "type": kind,
            "freq_hz": freq,
            "gain_db": _number(band["gain_db"], f"{where}.gain_db", -24.0, 24.0, "dB"),
            "q": _number(band["q"], f"{where}.q", 0.1, 20.0, "Q"),
        })
    return bands


def _normalize_compressor(value: Any, field: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _invalid(field, "ожидается объект компрессора", "expected a compressor object")
    _keys(value, set(DEFAULT_COMPRESSOR), field)
    merged = dict(DEFAULT_COMPRESSOR)
    merged.update(value)
    enabled = merged["enabled"]
    if not isinstance(enabled, bool):
        raise _invalid(f"{field}.enabled", "укажите вкл/выкл явно", "explicit enabled true/false is required")
    return {
        "enabled": enabled,
        "threshold_db": _number(merged["threshold_db"], f"{field}.threshold_db", -60.0, 0.0, "dB"),
        "ratio": _number(merged["ratio"], f"{field}.ratio", 1.0, 20.0, ""),
        "attack_ms": _number(merged["attack_ms"], f"{field}.attack_ms", 0.1, 1000.0, "ms"),
        "release_ms": _number(merged["release_ms"], f"{field}.release_ms", 1.0, 5000.0, "ms"),
        "makeup_gain_db": _number(merged["makeup_gain_db"], f"{field}.makeup_gain_db", -24.0, 24.0, "dB"),
    }


def normalize_output(value: Any, position: int, *, rate: int | None) -> dict[str, Any]:
    field = f"outputs[{position}]"
    if not isinstance(value, dict):
        raise _invalid(field, "ожидается карточка выхода", "expected an output object")
    _keys(
        value,
        {"output", "enabled", "name", "source", "range", "gain_db", "delay_ms", "inverted", "eq", "compressor", "bypass"},
        field,
    )
    number = value.get("output")
    if isinstance(number, bool) or not isinstance(number, int) or not 1 <= number <= OUTPUT_COUNT:
        raise _invalid(f"{field}.output", "номер выхода от 1 до 8", "output number must be 1..8")
    enabled = value.get("enabled")
    if not isinstance(enabled, bool):
        raise _invalid(f"{field}.enabled", "укажите вкл/выкл явно", "explicit enabled true/false is required")
    name = _text(value.get("name"), f"{field}.name", maximum=MAX_DRIVER_NAME, required=enabled)
    source = value.get("source")
    if enabled and source not in SOURCES:
        raise _invalid(
            f"{field}.source",
            "включённому выходу нужен источник L, R или sum",
            "an enabled output needs source L, R or sum",
        )
    if not enabled and source is not None and source not in SOURCES:
        raise _invalid(f"{field}.source", "источник L, R, sum или null", "source must be L, R, sum or null")
    if "range" not in value:
        raise _invalid(f"{field}.range", "укажите диапазон частот", "specify a frequency range")
    frequency_range = _normalize_range(value["range"], f"{field}.range", rate=rate)
    gain_db = _number(value.get("gain_db", 0), f"{field}.gain_db", MIN_GAIN_DB, MAX_GAIN_DB, "dB")
    delay_ms = _number(value.get("delay_ms", 0), f"{field}.delay_ms", MIN_DELAY_MS, MAX_DELAY_MS, "ms")
    inverted = value.get("inverted", False)
    if not isinstance(inverted, bool):
        raise _invalid(f"{field}.inverted", "укажите полярность явно", "explicit true/false polarity is required")
    eq = _normalize_eq(value.get("eq", []), f"{field}.eq", rate=rate)
    compressor_in = value.get("compressor")
    compressor = None if compressor_in is None else _normalize_compressor(compressor_in, f"{field}.compressor")
    bypass = value.get("bypass", False)
    if not isinstance(bypass, bool):
        raise _invalid(f"{field}.bypass", "укажите байпас явно", "explicit bypass true/false is required")
    normalized = {
        "output": number,
        "enabled": enabled,
        # Stored disabled outputs never retain a signal choice.  Tuning fields
        # are kept so that reopening the editor does not lose deliberate edits.
        "name": name,
        "source": source if enabled else None,
        "range": frequency_range,
        "gain_db": gain_db,
        "delay_ms": delay_ms,
        "inverted": inverted,
        "eq": eq,
        "compressor": compressor,
    }
    if bypass:
        normalized["bypass"] = True
    return normalized


def normalize_user_scheme(data: Any, *, rate: int | None = None) -> dict[str, Any]:
    """Return the canonical editable scheme, or raise USER_SCHEME_INVALID.

    ``rate`` is the selected playback rate when known.  Saving uses the fixed
    contract limits; preparing/rendering also passes the active format's rate.
    """
    if not isinstance(data, dict):
        raise _invalid("scheme", "ожидается объект схемы", "expected a scheme object")
    _keys(data, {"schema", "name", "note", "base", "outputs"}, "scheme")
    if "schema" in data and data["schema"] != SCHEMA:
        raise _invalid("schema", f"ожидается {SCHEMA}", f"expected {SCHEMA}")
    name = _text(data.get("name"), "name", maximum=MAX_NAME, required=True)
    note = _text(data.get("note", ""), "note", maximum=MAX_NOTE, required=False, multiline=True)
    base = normalize_base(data.get("base"))
    if "outputs" not in data or not isinstance(data["outputs"], list):
        raise _invalid("outputs", "нужен список выходов", "expected a list of outputs")
    # A scheme created for a card with fewer physical outputs describes only
    # those outputs.  Older eight-row projects remain valid and can still be
    # used on a smaller card when all rows above its channel count are disabled.
    if not 2 <= len(data["outputs"]) <= OUTPUT_COUNT:
        raise _invalid(
            "outputs",
            "укажите от 2 до 8 выходов; ненужные явно выключите",
            "list 2 to 8 outputs; explicitly disable unused ones",
        )
    outputs = [normalize_output(item, position, rate=rate) for position, item in enumerate(data["outputs"])]
    numbers = [item["output"] for item in outputs]
    if sorted(numbers) != list(range(1, len(outputs) + 1)):
        raise _invalid(
            "outputs",
            f"выходы должны идти подряд от 1 до {len(outputs)} без пропусков",
            f"outputs must be consecutive 1..{len(outputs)} without gaps",
        )
    outputs.sort(key=lambda item: item["output"])
    if not any(item["enabled"] for item in outputs):
        raise _invalid("outputs", "включите хотя бы один выход", "enable at least one output")
    return {"schema": SCHEMA, "name": name, "note": note, "base": base, "outputs": outputs}


def artifact_id(scheme_id: str, revision: int) -> str:
    if not isinstance(scheme_id, str) or not SCHEME_ID.fullmatch(scheme_id):
        raise _invalid("scheme_id", "неизвестный формат идентификатора", "invalid scheme id")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
        raise _invalid("revision", "ожидается номер ревизии", "expected a revision number")
    value = f"user_{scheme_id}_r{revision}"
    if len(value) > 64:  # defensive: the store's ids are deliberately shorter
        raise _invalid("scheme_id", "слишком длинный идентификатор", "identifier is too long")
    return value


def compile_user_scheme(
    scheme: dict[str, Any], *, scheme_id: str, revision: int, rate: int | None = None,
    max_channels: int | None = None,
) -> dict[str, dict[str, Any]]:
    """Compile a personal scheme into validated, existing backend structures.

    Polarity belongs to the per-output DSP trim, while the matrix owns only
    input selection.  Summing two coherent full-scale inputs uses -6.0206 dB
    per leg, so the matrix cannot exceed unity gain.
    """
    canonical = normalize_user_scheme(scheme, rate=rate)
    required = max((item["output"] for item in canonical["outputs"] if item["enabled"]), default=0)
    if max_channels is not None and required > max_channels:
        raise DspError(
            "SCHEME_CHANNELS_UNSUPPORTED",
            f"This scheme needs output {required}, but the selected playback card has only {max_channels} channels. "
            "Choose a card with more outputs or disable/edit the outputs above that channel count.",
            required_channels=required,
            available_channels=max_channels,
        )
    identifier = artifact_id(scheme_id, revision)
    matrix_outputs: list[dict[str, Any]] = []
    dsp_outputs: list[dict[str, Any]] = []
    for output in canonical["outputs"]:
        enabled = output["enabled"]
        bypassed = enabled and output.get("bypass", False)
        sources: list[dict[str, Any]]
        if not enabled:
            sources = []
        elif output["source"] == "L":
            sources = [{"input": "L", "gain_db": 0.0, "inverted": False}]
        elif output["source"] == "R":
            sources = [{"input": "R", "gain_db": 0.0, "inverted": False}]
        else:
            sources = [
                {"input": "L", "gain_db": SUM_INPUT_GAIN_DB, "inverted": False},
                {"input": "R", "gain_db": SUM_INPUT_GAIN_DB, "inverted": False},
            ]
        # Mute is a live mixing control, never a saved project setting. A
        # disabled output is silent because it has no sources; all mixer rows
        # still boot unmuted, so every channel can be muted or unmuted online.
        matrix_outputs.append(
            {"output": output["output"], "mute": False, "sources": sources}
        )
        filters: list[dict[str, Any]] = []
        eq_filters: list[dict[str, Any]] = []
        compressor = None
        if enabled and not bypassed:
            frequency_range = output["range"]
            if frequency_range["kind"] in ("highpass", "bandpass"):
                filters.append(
                    {
                        "type": f"{frequency_range['low_type']}_highpass",
                        "freq_hz": frequency_range["low_hz"],
                        "order": frequency_range["low_order"],
                    }
                )
            if frequency_range["kind"] in ("lowpass", "bandpass"):
                filters.append(
                    {
                        "type": f"{frequency_range['high_type']}_lowpass",
                        "freq_hz": frequency_range["high_hz"],
                        "order": frequency_range["high_order"],
                    }
                )
            for band in output["eq"]:
                if band["enabled"]:
                    eq_filters.append({
                        "type": band["type"],
                        "freq_hz": band["freq_hz"],
                        "gain_db": band["gain_db"],
                        "q": band["q"],
                    })
            if output["compressor"] is not None and output["compressor"]["enabled"]:
                comp = output["compressor"]
                compressor = {
                    "threshold_db": comp["threshold_db"],
                    "ratio": comp["ratio"],
                    "attack_ms": comp["attack_ms"],
                    "release_ms": comp["release_ms"],
                    "makeup_gain_db": comp["makeup_gain_db"],
                }
        filters.extend(eq_filters)
        dsp_outputs.append(
            {
                "output": output["output"],
                "gain_db": output["gain_db"] if enabled and not bypassed else 0.0,
                "inverted": output["inverted"] if enabled and not bypassed else False,
                "delay_ms": output["delay_ms"] if enabled and not bypassed else 0.0,
                "filters": filters,
                "limiter": dict(LIMITER) if enabled else None,
                **({"compressor": compressor} if compressor is not None else {}),
            }
        )
    # The low-level matrix/DSP format always describes eight logical outputs.
    # Rows not present in a compact project are explicitly empty and unused.
    for number in range(len(canonical["outputs"]) + 1, OUTPUT_COUNT + 1):
        matrix_outputs.append({"output": number, "mute": False, "sources": []})
        dsp_outputs.append(
            {
                "output": number,
                "gain_db": 0.0,
                "inverted": False,
                "delay_ms": 0.0,
                "filters": [],
                "limiter": None,
            }
        )
    description = (
        f"Personal scheme {identifier}; user-editable crossovers, PEQ, dynamics, generated by dspstudio. "
        "Crossover filters (Linkwitz-Riley/Butterworth), per-output PEQ, optional compressor, optional output bypass, and mandatory -1 dBFS limiters."
    )
    raw_matrix = {
        "name": identifier,
        "description": description,
        "outputs": matrix_outputs,
    }
    raw_profile = {
        "schema": "dspstudio.dsp_profile.v1",
        "id": identifier,
        "description": description,
        "outputs": dsp_outputs,
    }
    # Reuse the production checks instead of duplicating their rules.
    from .dsp import validate_dsp_profile
    from .render import validate_matrix_spec

    matrix = validate_matrix_spec(raw_matrix)
    profile = validate_dsp_profile(raw_profile, matrix=matrix, rate=rate)
    return {"matrix": matrix, "dsp_profile": profile}


def render_user_scheme(
    scheme: dict[str, Any],
    *,
    scheme_id: str,
    revision: int,
    profile: Any,
    card_id: str,
    choice: Any,
) -> str:
    """Render one candidate with the existing live-config renderer; no I/O."""
    from .render import render_live_config

    compiled = compile_user_scheme(
        scheme, scheme_id=scheme_id, revision=revision, rate=choice.rate
    )
    return render_live_config(
        compiled["matrix"],
        profile,
        card_id=card_id,
        choice=choice,
        dsp_profile=compiled["dsp_profile"],
    )
