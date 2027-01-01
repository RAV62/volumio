"""Read-only, in-memory card profiles for ordinary USB Audio Class cards.

The profile describes one playback function of one physical USB port.  It is
built from kernel view data only (sysfs and /proc/asound); it never opens a
PCM, stops CamillaDSP or writes into the trusted profile directory.  These are
baseline stereo/multichannel profiles, not a substitute for a calibrated
speaker map.
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .cards import (
    CAMILLA_FORMATS,
    CARD_PROFILE_SCHEMA,
    Card,
    IntRanges,
    normalize_aplay_format,
    parse_int_ranges,
)
from .profiles import CardProfile, parse_card_profile

# Prefer the most precise playback format the card advertises. The order is
# deliberately best-first for the selected channel count, not the order in
# which Linux lists the card's alternate settings.
_FORMAT_ORDER = ("F64_LE", "F32_LE", "S32_LE", "S24_4_LJ_LE", "S24_4_RJ_LE", "S24_3_LE", "S16_LE")
_RATE_ORDER = (48000, 44100, 96000, 192000, 88200, 32000, 16000, 8000)
# A card may expose any output count from 2 through 8 (for example 3 for
# 2+1), not only the common even counts. Prefer the widest advertised mode.
_CHANNEL_ORDER = tuple(range(8, 1, -1))


@dataclass(frozen=True)
class Stream0Altset:
    format: str
    raw_format: str
    channels: int
    rates: IntRanges


def parse_stream0_playback(text: str) -> list[Stream0Altset]:
    """Return compatible playback altsets advertised by a USB card.

    Linux exposes these fields in ``/proc/asound/cardN/stream0``.  Some cards
    use ``Rate:`` (one value) and some use the plural comma-separated form.
    An incomplete or unknown-format altset is ignored rather than guessed.
    """
    result: list[Stream0Altset] = []
    in_playback = False
    current: dict[str, str] = {}

    def finish() -> None:
        nonlocal current
        raw_format = current.get("format")
        channels = current.get("channels")
        rates = current.get("rates")
        normalized = normalize_aplay_format(raw_format) if raw_format else None
        if (
            normalized in CAMILLA_FORMATS
            and channels
            and channels.isdigit()
            and 1 <= int(channels) <= 64
            and rates
        ):
            interval = parse_int_ranges(rates)
            if interval.spans:
                candidate = Stream0Altset(normalized, raw_format or normalized, int(channels), interval)
                if candidate not in result:
                    result.append(candidate)
        current = {}

    for line in text.splitlines():
        if line and not line[0].isspace():
            finish()
            in_playback = line.strip().lower() == "playback:"
            continue
        if not in_playback:
            continue
        match = re.match(r"^\s*([A-Za-z][A-Za-z ]*?):\s*(.*?)\s*$", line)
        if not match:
            continue
        key = match.group(1).strip().lower()
        value = match.group(2)
        if key == "altset":
            finish()
        elif key == "format":
            if current.get("format") is not None:
                finish()
            current["format"] = value
        elif key == "channels":
            current["channels"] = value
        elif key in ("rates", "rate"):
            # A Rate/Rates line belongs to the format/channel stanza above it.
            current["rates"] = value
    finish()
    return result


def read_stream0_playback(
    card: Card, proc_asound: Path = Path("/proc/asound")
) -> list[Stream0Altset]:
    text = (proc_asound / f"card{card.index}" / "stream0").read_text(
        encoding="utf-8", errors="replace"
    )
    return parse_stream0_playback(text)


def _generic_id(card: Card, channels: int, path: str | None) -> str:
    if path:
        slug = re.sub(r"[^a-z0-9]+", "-", path.lower()).strip("-")
        if slug:
            identifier = f"usb-{slug}-{channels}ch"
            if len(identifier) <= 64:
                return identifier
            digest = hashlib.sha256(path.encode("utf-8")).hexdigest()[:10]
            return f"usb-{slug[:44]}-{channels}ch-{digest}"
    # A card without a sysfs topology path is unusual.  Keep the candidate
    # addressable; resolve_card will reject it if identical cards are ambiguous.
    digest = hashlib.sha256(f"{card.card_id}:{card.index}:{channels}".encode("utf-8")).hexdigest()[:10]
    return f"usb-card-{channels}ch-{digest}"


def _one_profile(
    card: Card,
    altsets: list[Stream0Altset],
) -> CardProfile | None:
    if card.usb is None or card.usb.vid is None or card.usb.pid is None:
        return None
    if 0 not in card.playback_devices:
        return None
    for count in _CHANNEL_ORDER:
        for format_name in _FORMAT_ORDER:
            matching = [item for item in altsets if item.channels == count and item.format == format_name]
            chosen_rates = [rate for rate in _RATE_ORDER if any(item.rates.contains(rate) for item in matching)]
            if not chosen_rates:
                continue
            identifier = _generic_id(card, count, card.usb_path)
            product = card.usb.product or card.usb.manufacturer or f"USB {card.usb.vid}:{card.usb.pid}"
            match: dict[str, str] = {"usb_vid": card.usb.vid, "usb_pid": card.usb.pid}
            if card.usb_path:
                match["usb_path"] = card.usb_path
            elif card.usb.serial:
                match["usb_serial"] = card.usb.serial
            raw: dict[str, Any] = {
                "schema": CARD_PROFILE_SCHEMA,
                "id": identifier,
                "description": (
                    f"Automatic USB audio profile for {product} ({card.usb.vid}:{card.usb.pid}), "
                    f"USB port {card.usb_path or 'unknown'}, hardware playback device 0, {count} channels. "
                    "Generated read-only from the kernel stream description; channels map 1:1 and "
                    "no speaker roles are assigned."
                ),
                "match": match,
                "device": 0,
                "channels": count,
                "logical_to_physical": list(range(1, count + 1)),
                "physical_labels": [f"USB {number}" for number in range(1, count + 1)],
                # One format keeps every advertised rate compatible with it.
                "format_preferences": [format_name],
                "rate_preferences": chosen_rates,
                "capture_rate": 48000,
            }
            return parse_card_profile(raw, source=f"auto:card{card.index}/stream0")
    return None


def generic_profiles(
    cards: list[Card], proc_asound: Path = Path("/proc/asound")
) -> list[CardProfile]:
    """Build deterministic in-memory profiles; unreadable card data is skipped."""
    profiles: list[CardProfile] = []
    for card in cards:
        if card.usb is None:
            continue
        try:
            altsets = read_stream0_playback(card, proc_asound)
        except OSError:
            continue
        profile = _one_profile(card, altsets)
        if profile is not None:
            profiles.append(profile)
    return profiles


def generic_profile(profile_id: str, cards: list[Card], proc_asound: Path = Path("/proc/asound")) -> CardProfile | None:
    for profile in generic_profiles(cards, proc_asound):
        if profile.id == profile_id:
            return profile
    return None


def profile_required_channels(matrix: dict[str, Any], dsp: dict[str, Any] | None = None) -> int:
    """Highest physical output a built-in template actually drives.

    Matrix sources decide whether an output is active; a muted row or a row
    without sources uses no physical channel.  The DSP side can only add work
    to an otherwise driven output.
    """
    required = 1
    for item in matrix.get("outputs", []) if isinstance(matrix, dict) else []:
        if not isinstance(item, dict) or item.get("mute") is True or not item.get("sources"):
            continue
        number = item.get("output")
        if isinstance(number, int) and not isinstance(number, bool):
            required = max(required, number)
    return required
