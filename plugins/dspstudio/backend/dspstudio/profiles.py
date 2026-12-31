"""Versioned card profiles and stable-identity card resolution."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .cards import CARD_PROFILE_SCHEMA, CAMILLA_FORMATS, Card, DspError

_MATCH_KEYS = {"alsa_card_id", "usb_vid", "usb_pid", "usb_serial", "usb_path"}


@dataclass(frozen=True)
class CardProfile:
    id: str
    description: str
    match: dict[str, str]
    device: int
    channels: int
    logical_to_physical: tuple[int, ...]
    physical_labels: tuple[str, ...] | None
    format_preferences: tuple[str, ...]
    rate_preferences: tuple[int, ...]
    capture_rate: int
    raw: dict[str, Any]
    source: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "description": self.description,
            "match": self.match,
            "device": self.device,
            "channels": self.channels,
            "logical_to_physical": list(self.logical_to_physical),
            "physical_labels": list(self.physical_labels) if self.physical_labels else None,
            "format_preferences": list(self.format_preferences),
            "rate_preferences": list(self.rate_preferences),
            "capture_rate": self.capture_rate,
            "source": self.source,
        }


def _nonempty_string(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise DspError("PROFILE_INVALID", f"card profile {field} must be a non-empty string")
    return value.strip()


def load_card_profile(path: Path) -> CardProfile:
    """Load and strictly validate a dspstudio.card_profile.v1 JSON file."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise DspError("PROFILE_INVALID", f"cannot read card profile {path}: {error}") from error
    return parse_card_profile(data, source=str(Path(path)))


def parse_card_profile(data: Any, *, source: str = "<memory>") -> CardProfile:
    """Validate an already decoded card profile (also used by offline tests)."""
    if not isinstance(data, dict):
        raise DspError("PROFILE_INVALID", "card profile must be a JSON object")
    if data.get("schema") != CARD_PROFILE_SCHEMA:
        raise DspError(
            "PROFILE_INVALID",
            f"card profile schema must be {CARD_PROFILE_SCHEMA!r}, got {data.get('schema')!r}",
        )
    profile_id = _nonempty_string(data.get("id"), "id")
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]*", profile_id):
        raise DspError("PROFILE_INVALID", f"invalid card profile id {profile_id!r}")
    description = str(data.get("description", ""))

    match_in = data.get("match")
    if not isinstance(match_in, dict) or not match_in:
        raise DspError("PROFILE_INVALID", "card profile match must be a non-empty object")
    unknown = set(match_in) - _MATCH_KEYS
    if unknown:
        raise DspError("PROFILE_INVALID", f"unknown card profile match keys: {sorted(unknown)}")
    match: dict[str, str] = {}
    for key, value in match_in.items():
        item = _nonempty_string(value, f"match.{key}")
        if key in {"usb_vid", "usb_pid"}:
            if not re.fullmatch(r"[0-9a-fA-F]{4}", item):
                raise DspError("PROFILE_INVALID", f"match.{key} must be four hex digits")
            item = item.lower()
        match[key] = item
    if ("usb_vid" in match) != ("usb_pid" in match):
        raise DspError("PROFILE_INVALID", "match.usb_vid and match.usb_pid must be provided together")
    if not ({"alsa_card_id", "usb_vid"} & set(match)):
        raise DspError("PROFILE_INVALID", "card profile must match alsa_card_id and/or USB VID:PID")

    device = data.get("device", 0)
    if isinstance(device, bool) or not isinstance(device, int) or device < 0:
        raise DspError("PROFILE_INVALID", "card profile device must be a non-negative integer")
    channels = data.get("channels")
    if isinstance(channels, bool) or not isinstance(channels, int) or not 2 <= channels <= 8:
        raise DspError("PROFILE_INVALID", "card profile channels must be an integer in 2..8")

    mapping_in = data.get("logical_to_physical")
    if not isinstance(mapping_in, list) or len(mapping_in) != channels:
        raise DspError(
            "PROFILE_INVALID", f"logical_to_physical must contain {channels} entries (one per declared channel)"
        )
    if any(isinstance(v, bool) or not isinstance(v, int) for v in mapping_in):
        raise DspError("PROFILE_INVALID", "logical_to_physical entries must be integers")
    if sorted(mapping_in) != list(range(1, channels + 1)):
        raise DspError(
            "PROFILE_INVALID",
            f"logical_to_physical must be a permutation of physical channels 1..{channels}",
        )

    labels_in = data.get("physical_labels")
    physical_labels: tuple[str, ...] | None = None
    if labels_in is not None:
        if (
            not isinstance(labels_in, list)
            or len(labels_in) != channels
            or not all(isinstance(v, str) and v for v in labels_in)
        ):
            raise DspError("PROFILE_INVALID", f"physical_labels must contain {channels} non-empty strings")
        physical_labels = tuple(labels_in)

    formats_in = data.get("format_preferences", ["S16_LE", "S24_3_LE", "S32_LE"])
    if not isinstance(formats_in, list) or not formats_in:
        raise DspError("PROFILE_INVALID", "format_preferences must be a non-empty list")
    if any(not isinstance(v, str) or v not in CAMILLA_FORMATS for v in formats_in):
        raise DspError(
            "PROFILE_INVALID",
            f"format_preferences entries must be among {list(CAMILLA_FORMATS)}",
        )
    if len(set(formats_in)) != len(formats_in):
        raise DspError("PROFILE_INVALID", "format_preferences contains a duplicate")

    rates_in = data.get("rate_preferences", [48000, 44100])
    if not isinstance(rates_in, list) or not rates_in:
        raise DspError("PROFILE_INVALID", "rate_preferences must be a non-empty list")
    if any(isinstance(v, bool) or not isinstance(v, int) or not 8000 <= v <= 192000 for v in rates_in):
        raise DspError("PROFILE_INVALID", "rate_preferences entries must be integers in 8000..192000")
    if len(set(rates_in)) != len(rates_in):
        raise DspError("PROFILE_INVALID", "rate_preferences contains a duplicate")

    capture_rate = data.get("capture_rate", 48000)
    if isinstance(capture_rate, bool) or not isinstance(capture_rate, int) or capture_rate < 8000:
        raise DspError("PROFILE_INVALID", "capture_rate must be an integer sample rate")

    return CardProfile(
        id=profile_id,
        description=description,
        match=match,
        device=device,
        channels=channels,
        logical_to_physical=tuple(mapping_in),
        physical_labels=physical_labels,
        format_preferences=tuple(formats_in),
        rate_preferences=tuple(rates_in),
        capture_rate=capture_rate,
        raw=data,
        source=source,
    )


def card_matches(profile: CardProfile, card: Card) -> bool:
    match = profile.match
    if "alsa_card_id" in match and card.card_id != match["alsa_card_id"]:
        return False
    if "usb_vid" in match:
        if card.usb is None:
            return False
        if card.usb.vid != match["usb_vid"] or card.usb.pid != match["usb_pid"]:
            return False
    if "usb_serial" in match:
        if card.usb is None or card.usb.serial != match["usb_serial"]:
            return False
    if "usb_path" in match and card.usb_path != match["usb_path"]:
        return False
    return True


def resolve_card(profile: CardProfile, cards: list[Card]) -> Card:
    """Resolve a profile to exactly one card; refuse missing or ambiguous matches."""
    matches = [card for card in cards if card_matches(profile, card)]
    if not matches:
        available = [
            {
                "card_id": card.card_id,
                "usb": card.usb.as_dict() if card.usb else None,
                "playback_devices": list(card.playback_devices),
            }
            for card in cards
        ]
        raise DspError(
            "CARD_NOT_FOUND",
            f"No ALSA card matches profile {profile.id}: {profile.match}; available: "
            + ", ".join(f"{c.card_id} {c.usb.vid + ':' + c.usb.pid if c.usb else 'non-USB'}" for c in cards),
            profile=profile.id,
            match=profile.match,
            available=available,
        )
    if len(matches) > 1:
        raise DspError(
            "CARD_AMBIGUOUS",
            f"Profile {profile.id} matches {len(matches)} cards "
            f"({', '.join(card.card_id for card in matches)}); add usb_serial to disambiguate",
            profile=profile.id,
            match=profile.match,
            matching_cards=[card.card_id for card in matches],
        )
    card = matches[0]
    if profile.device not in card.playback_devices:
        raise DspError(
            "PLAYBACK_DEVICE_NOT_FOUND",
            f"{card.card_id}: profile device {profile.device} has no playback PCM; "
            f"available playback devices: {list(card.playback_devices)}",
            card=card.card_id,
            requested_device=profile.device,
            available=list(card.playback_devices),
        )
    return card
