"""DSP Studio Raspberry backend: UAC card profiles and CamillaDSP rendering.

The package uses only the Python standard library so it can run on the Pi
without installing dependencies.  CamillaDSP remains the audio engine.
"""

from .cards import (
    CARD_PROFILE_SCHEMA,
    CAMILLA_FORMATS,
    DspError,
    FormatChoice,
    IntRanges,
    PcmCapabilities,
    enumerate_cards,
    parse_probe_output,
    probe_pcm,
    read_runtime_status,
    select_format,
)
from .profiles import CardProfile, load_card_profile, parse_card_profile, resolve_card
from .render import load_matrix_spec, render_live_config

__all__ = [
    "CARD_PROFILE_SCHEMA",
    "CAMILLA_FORMATS",
    "CardProfile",
    "DspError",
    "FormatChoice",
    "IntRanges",
    "PcmCapabilities",
    "enumerate_cards",
    "load_card_profile",
    "parse_card_profile",
    "load_matrix_spec",
    "parse_probe_output",
    "probe_pcm",
    "read_runtime_status",
    "render_live_config",
    "resolve_card",
    "select_format",
]
