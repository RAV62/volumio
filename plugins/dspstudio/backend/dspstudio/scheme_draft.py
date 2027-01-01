"""Build editable Step-7 personal-scheme drafts from trusted built-in artifacts.

The personal scheme model covers Linkwitz-Riley and Butterworth crossovers,
PEQ bands and a compressor. Crossovers, PEQ bands (including neutral gain)
and compressors are carried into the draft. Other filter types are returned
separately so the interface discloses what it cannot carry.
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from .cards import DspError

DRIVER_NAMES = {
    "stereo_2_0": ("L", "R", "Out 3", "Out 4", "Out 5", "Out 6", "Out 7", "Out 8"),
    "stereo_2_1": ("L", "R", "Sub", "Out 4", "Out 5", "Out 6", "Out 7", "Out 8"),
    "stereo_2way_4": ("L-Hi", "R-Hi", "L-Lo", "R-Lo", "Out 5", "Out 6", "Out 7", "Out 8"),
    "stereo_3way_6": ("L-Hi", "R-Hi", "L-Mid", "R-Mid", "L-Lo", "R-Lo", "Out 7", "Out 8"),
    "four_way_4_0": ("LFtw", "RFtw", "LFup", "RFup", "LFlo", "RFlo", "Lsub", "Rsub"),
    "car_standard_8ch": ("LFtw", "RFtw", "LFmid", "RFmid", "Lsub", "Rsub", "Lrear", "Rrear"),
    "car_personal_6_0": ("LFtw", "RFtw", "LFmid", "RFmid", "Lsub", "Rsub", "Lrear", "Rrear"),
}


def _fail(ru: str, en: str, template_id: str, output: int | None = None) -> DspError:
    details: dict[str, Any] = {"template_id": template_id}
    if output is not None:
        details["output"] = output
    return DspError("SCHEME_BASE_UNSUPPORTED", f"{ru} / {en}", **details)


def _by_output(outputs: Any, template_id: str, what: str) -> dict[int, dict[str, Any]]:
    if not isinstance(outputs, list):
        raise _fail(f"В {what} нет списка выходов", f"{what} has no output list", template_id)
    result: dict[int, dict[str, Any]] = {}
    for item in outputs:
        number = item.get("output") if isinstance(item, dict) else None
        if not isinstance(number, int) or isinstance(number, bool) or number in result:
            raise _fail(f"В {what} неоднозначная нумерация выходов", f"{what} has ambiguous output numbering", template_id)
        result[number] = item
    if sorted(result) != list(range(1, 9)):
        raise _fail(f"В {what} должны быть ровно выходы 1–8", f"{what} must contain outputs 1–8 exactly", template_id)
    return result


def _source(sources: Any, template_id: str, output: int) -> tuple[str, bool]:
    if not isinstance(sources, list):
        raise _fail("Некорректное описание источников", "Sources are malformed", template_id, output)
    if not sources:
        return "disabled", False
    parsed: list[tuple[str, float]] = []
    for source in sources:
        if not isinstance(source, dict) or source.get("inverted") is not False:
            raise _fail("Источник с инверсией не переносится", "An inverted matrix source cannot be carried", template_id, output)
        name = source.get("input")
        gain = source.get("gain_db")
        if name not in ("L", "R") or not isinstance(gain, (int, float)) or isinstance(gain, bool):
            raise _fail("Источник не поддерживается конструктором", "Matrix source is not supported by the builder", template_id, output)
        parsed.append((name, float(gain)))
    if len(parsed) == 1 and parsed[0][0] in ("L", "R") and math.isclose(parsed[0][1], 0.0, abs_tol=1e-9):
        return parsed[0][0], True
    if (
        len(parsed) == 2
        and sorted(name for name, _ in parsed) == ["L", "R"]
        and all(math.isclose(gain, -6.0206, abs_tol=1e-4) for _, gain in parsed)
    ):
        return "sum", True
    raise _fail(
        "Такой источник или его уровень нельзя точно описать в личной схеме",
        "This matrix source or its gain cannot be represented exactly in a personal scheme",
        template_id,
        output,
    )


def _filters(filters: Any, template_id: str, output: int, omitted: list[dict[str, Any]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    if not isinstance(filters, list):
        raise _fail("Фильтры имеют неверный формат", "Filters are malformed", template_id, output)
    low: tuple[str, int, float] | None = None
    high: tuple[str, int, float] | None = None
    eq: list[dict[str, Any]] = []
    seen_eq = False
    for item in filters:
        if not isinstance(item, dict):
            raise _fail("Фильтр имеет неверный формат", "Filter entry is malformed", template_id, output)
        kind = item.get("type")
        if kind in ("linkwitz_riley_highpass", "linkwitz_riley_lowpass",
                    "butterworth_highpass", "butterworth_lowpass"):
            if seen_eq:
                raise _fail("Порядок фильтров нельзя точно перенести", "A crossover after PEQ cannot be carried exactly", template_id, output)
            frequency = item.get("freq_hz")
            order = item.get("order")
            butterworth = kind.startswith("butterworth")
            max_order = 16
            valid_order = isinstance(order, int) and not isinstance(order, bool) and 1 <= order <= max_order
            if not butterworth:
                valid_order = valid_order and order % 2 == 0
            if not valid_order or not isinstance(frequency, (int, float)) or isinstance(frequency, bool) or not math.isfinite(float(frequency)):
                raise _fail("Кроссовер имеет неподдерживаемые параметры", "Crossover type, order or frequency cannot be represented", template_id, output)
            edge = ("low", tuple((kind.split("_highpass")[0].split("_lowpass")[0], order, float(frequency)))) if kind.endswith("highpass") else ("high", (kind.split("_highpass")[0].split("_lowpass")[0], order, float(frequency)))
            if edge[0] == "low":
                if low is not None:
                    raise _fail("Повторный кроссовер одного вида не поддерживается", "Repeated crossover of one kind is not supported", template_id, output)
                low = edge[1]
            else:
                if high is not None:
                    raise _fail("Повторный кроссовер одного вида не поддерживается", "Repeated crossover of one kind is not supported", template_id, output)
                high = edge[1]
            continue
        if kind in ("peaking", "lowshelf", "highshelf"):
            gain, frequency, q = item.get("gain_db"), item.get("freq_hz"), item.get("q")
            if not all(isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value)) for value in (gain, frequency, q)):
                raise _fail("PEQ имеет неверные параметры", "PEQ gain, frequency or Q is malformed", template_id, output)
            seen_eq = True
            eq.append({"enabled": True, "type": kind, "freq_hz": float(frequency), "gain_db": float(gain), "q": float(q)})
            continue
        # Other filter types are kept as an explicit disclosure; they are not
        # silently approximated with a different filter or omitted in silence.
        omitted.append({
            "output": output,
            "type": str(kind),
            "freq_hz": item.get("freq_hz"),
            "gain_db": item.get("gain_db"),
        })
    if low is None and high is None:
        trim_range: dict[str, Any] = {"kind": "full"}
    elif low is None:
        trim_range = {"kind": "lowpass", "high_hz": high[2], "high_type": high[0], "high_order": high[1]}
    elif high is None:
        trim_range = {"kind": "highpass", "low_hz": low[2], "low_type": low[0], "low_order": low[1]}
    else:
        if low[2] >= high[2]:
            raise _fail("Кроссоверы не образуют допустимую полосу", "Base crossovers do not form a valid band", template_id, output)
        trim_range = {
            "kind": "bandpass", "low_hz": low[2], "high_hz": high[2],
            "low_type": low[0], "low_order": low[1], "high_type": high[0], "high_order": high[1],
        }
    return trim_range, eq


def draft_from_artifacts(
    template_id: str, matrix_path: Path, dsp_path: Path | None, *, channels: int = 8
) -> dict[str, Any]:
    """Return ``{scheme, omitted_filters}``; the scheme is not persisted here."""
    import json

    if template_id not in DRIVER_NAMES:
        raise _fail("Готовая основа не поддерживается конструктором", "This starting point is not supported by the builder", template_id)
    if isinstance(channels, bool) or not isinstance(channels, int) or not 2 <= channels <= 8:
        raise _fail("Число каналов основы должно быть в диапазоне 2–8", "A starting point needs 2 to 8 channels", template_id)
    try:
        matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
        dsp = json.loads(dsp_path.read_text(encoding="utf-8")) if dsp_path is not None else None
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise _fail("Файлы основы не читаются", "Starting-point files cannot be read", template_id) from error
    if not isinstance(matrix, dict) or (dsp is not None and not isinstance(dsp, dict)):
        raise _fail("Файлы основы имеют неверный формат", "Starting-point files have the wrong format", template_id)
    matrix_outputs = _by_output(matrix.get("outputs"), template_id, "matrix")
    dsp_outputs = _by_output(dsp.get("outputs"), template_id, "DSP profile") if dsp is not None else None
    outputs: list[dict[str, Any]] = []
    omitted: list[dict[str, Any]] = []
    for number in range(1, channels + 1):
        matrix_item = matrix_outputs[number]
        if matrix_item.get("mute") not in (True, False):
            raise _fail("Не указано, включён ли выход", "Whether the output is muted is not specified", template_id, number)
        source, active = _source(matrix_item.get("sources"), template_id, number)
        enabled = active and matrix_item.get("mute") is False
        dsp_item = dsp_outputs[number] if dsp_outputs is not None else {}
        filters = dsp_item.get("filters", [])
        if not isinstance(filters, list):
            raise _fail("Некорректное описание фильтров", "Filters are malformed", template_id, number)
        trim_range, eq = _filters(filters, template_id, number, omitted)
        gain = dsp_item.get("gain_db", 0.0)
        delay = dsp_item.get("delay_ms", 0.0)
        inverted = dsp_item.get("inverted", False)
        limiter = dsp_item.get("limiter")
        compressor_in = dsp_item.get("compressor")
        compressor = None
        if compressor_in is not None:
            if not isinstance(compressor_in, dict) or not {"threshold_db", "ratio", "attack_ms", "release_ms", "makeup_gain_db"} <= set(compressor_in):
                raise _fail("Компрессор имеет неверный формат", "Base compressor is malformed", template_id, number)
            compressor = {"enabled": True}
            for key in ("threshold_db", "ratio", "attack_ms", "release_ms", "makeup_gain_db"):
                value = compressor_in[key]
                if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(float(value)):
                    raise _fail("Компрессор имеет неверный формат", "Base compressor is malformed", template_id, number)
                compressor[key] = float(value)
        if limiter is not None and (
            not isinstance(limiter, dict)
            or limiter.get("clip_db") != -1.0
            or limiter.get("soft_clip") is not False
        ):
            raise _fail("Ограничитель основы нельзя точно перенести", "Base limiter cannot be carried exactly", template_id, number)
        if (
            not isinstance(gain, (int, float)) or isinstance(gain, bool)
            or not isinstance(delay, (int, float)) or isinstance(delay, bool)
            or not isinstance(inverted, bool)
        ):
            raise _fail("Уровень, задержка или полярность основы некорректны", "Base gain, delay or polarity is malformed", template_id, number)
        outputs.append({
            "output": number,
            "enabled": enabled,
            "name": DRIVER_NAMES[template_id][number - 1],
            "source": source if enabled else None,
            "range": trim_range,
            "gain_db": float(gain),
            "delay_ms": float(delay),
            "inverted": inverted if enabled else False,
            "eq": eq,
            "compressor": compressor,
        })
    if not any(item["enabled"] for item in outputs):
        raise _fail("В основе нет включённых выходов", "The starting point has no enabled outputs", template_id)
    scheme = {
        "schema": "dspstudio.user_scheme.v1",
        "name": "New scheme",
        "note": "",
        "base": {"kind": "builtin", "id": template_id},
        "outputs": outputs,
    }
    # Let the single source of truth validate ranges after conversion.
    from .user_schemes import normalize_user_scheme

    try:
        canonical = normalize_user_scheme(scheme)
    except DspError as error:
        raise _fail("Основу нельзя точно перенести в личную схему", "The starting point cannot be carried exactly into a personal scheme", template_id) from error
    return {"scheme": canonical, "omitted_filters": omitted}
