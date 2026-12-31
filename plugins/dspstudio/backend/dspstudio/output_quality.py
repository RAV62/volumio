"""Output-format / resampling preferences shared by plugin and backend.

Only fixed, validated tokens are accepted.  The card profile and, on a live
apply, the hardware probe still decide whether a requested format is usable.
"""
from __future__ import annotations

from typing import Any

OUTPUT_RATES = ("auto", "44100", "48000", "96000", "192000")
OUTPUT_FORMATS = ("auto", "S16_LE", "S24_3_LE", "S32_LE")
RESAMPLER_PROFILES = ("Balanced", "Accurate", "Fast")
DEFAULTS = {"output_rate": "auto", "output_format": "auto", "resampler_profile": "Balanced"}


def normalize_quality(
    output_rate: Any = "auto",
    output_format: Any = "auto",
    resampler_profile: Any = "Balanced",
) -> dict[str, str]:
    rate = "auto" if output_rate is None else str(output_rate)
    fmt = "auto" if output_format is None else str(output_format)
    profile = "Balanced" if resampler_profile is None else str(resampler_profile)
    if rate not in OUTPUT_RATES:
        raise ValueError(f"unsupported output rate {rate!r}")
    if fmt not in OUTPUT_FORMATS:
        raise ValueError(f"unsupported output format {fmt!r}")
    if profile not in RESAMPLER_PROFILES:
        raise ValueError(f"unsupported resampler profile {profile!r}")
    return {"output_rate": rate, "output_format": fmt, "resampler_profile": profile}
