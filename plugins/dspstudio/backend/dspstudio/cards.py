"""Enumerate ALSA playback devices, probe capabilities, and choose a format.

Stable identity comes from sysfs (ALSA card id plus USB VID/PID/serial).  The
kernel's card number is used only while talking to ALSA for this one operation
and is never stored as a profile's identity.

Capability probing uses aplay's ``--dump-hw-params`` with a 1 ms silent WAV.
The real CamillaDSP engine still does all audio processing and resampling.
"""
from __future__ import annotations

import os
import re
import subprocess
import tempfile
import wave
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

CARD_PROFILE_SCHEMA = "dspstudio.card_profile.v1"

# Format names accepted by CamillaDSP 4.1.3 (see ``camilladsp --help``).
CAMILLA_FORMATS = (
    "S16_LE",
    "S24_3_LE",
    "S24_4_LJ_LE",
    "S24_4_RJ_LE",
    "S32_LE",
    "F32_LE",
    "F64_LE",
)

# aplay prints some ALSA format names without a separator before LE.
_APLAY_FORMAT_ALIASES = {
    "S16_LE": "S16_LE",
    "S24_3LE": "S24_3_LE",
    "S24_3_LE": "S24_3_LE",
    "S24_4_LJ_LE": "S24_4_LJ_LE",
    "S24_LE": "S24_4_RJ_LE",
    "S24_4_RJ_LE": "S24_4_RJ_LE",
    "S32_LE": "S32_LE",
    "F32_LE": "F32_LE",
    "F64_LE": "F64_LE",
}


class DspError(Exception):
    """A machine-readable failure with a concise operator-facing message."""

    def __init__(self, code: str, message: str, **details: Any) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details

    def as_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "details": self.details}


@dataclass(frozen=True)
class IntRanges:
    """Closed integer intervals parsed from an ALSA hardware-parameter line."""

    spans: tuple[tuple[int, int], ...]

    def contains(self, value: int) -> bool:
        return any(low <= value <= high for low, high in self.spans)

    def values(self, maximum: int = 200000) -> list[int]:
        result: list[int] = []
        for low, high in self.spans:
            if high < low or low < 0 or low > maximum:
                continue
            result.extend(range(low, min(high, maximum) + 1))
        return result

    def describe(self) -> str:
        parts: list[str] = []
        for low, high in self.spans:
            parts.append(str(low) if low == high else f"{low}..{high}")
        return ", ".join(parts) if parts else "none"

    def as_list(self) -> list[dict[str, int]]:
        return [{"min": low, "max": high} for low, high in self.spans]


def parse_int_ranges(text: str) -> IntRanges:
    """Parse ``[8000 192000]``, ``48000`` and unions as printed by aplay."""
    spans: list[tuple[int, int]] = []
    rest = text.strip()
    interval = re.compile(r"[\[(]\s*(\d+)\s+(\d+)\s*[\])]")
    while True:
        match = interval.search(rest)
        if not match:
            break
        low, high = int(match.group(1)), int(match.group(2))
        spans.append((low, high))
        rest = rest[: match.start()] + " " + rest[match.end() :]
    for token in re.findall(r"\d+", rest):
        value = int(token)
        spans.append((value, value))
    return IntRanges(tuple(sorted(spans)))


def normalize_aplay_format(name: str) -> str | None:
    return _APLAY_FORMAT_ALIASES.get(name.strip().upper())


@dataclass(frozen=True)
class UsbIdentity:
    vid: str | None = None
    pid: str | None = None
    serial: str | None = None
    product: str | None = None
    manufacturer: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "vid": self.vid,
            "pid": self.pid,
            "serial": self.serial,
            "product": self.product,
            "manufacturer": self.manufacturer,
        }


@dataclass(frozen=True)
class Card:
    index: int
    card_id: str
    usb: UsbIdentity | None
    playback_devices: tuple[int, ...]
    # Kernel topology name of the USB interface (for example ``1-1.2:1.0``).
    # Unlike a card number or a serial-less VID:PID pair, it identifies one
    # actual port when two identical USB cards are connected together.
    usb_path: str | None = None

    @property
    def hw_name(self) -> str:
        # Linux card ids are short identifiers without commas.
        return f"CARD={self.card_id}"

    def as_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "card_id": self.card_id,
            "usb": self.usb.as_dict() if self.usb else None,
            "playback_devices": list(self.playback_devices),
            "usb_path": self.usb_path,
        }


def _read_optional(path: Path) -> str | None:
    try:
        value = path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None
    return value or None


def _usb_identity(card_path: Path) -> tuple[UsbIdentity | None, str | None]:
    device_link = card_path / "device"
    try:
        device = device_link.resolve(strict=True)
    except OSError:
        return None, None
    # For a USB card the link points at an interface such as 1-1.2:1.0;
    # the USB device node is its parent.  Walk a few ancestors for other
    # topologies instead of relying on the interface directory name.
    for candidate in (device, *device.parents[:4]):
        vid = _read_optional(candidate / "idVendor")
        pid = _read_optional(candidate / "idProduct")
        if not vid or not pid:
            continue
        return (
            UsbIdentity(
                vid=vid.lower(),
                pid=pid.lower(),
                serial=_read_optional(candidate / "serial"),
                product=_read_optional(candidate / "product"),
                manufacturer=_read_optional(candidate / "manufacturer"),
            ),
            device.name or None,
        )
    return None, None


def parse_proc_pcm(text: str) -> list[tuple[int, int]]:
    """Return (card index, playback device) pairs from /proc/asound/pcm."""
    result: list[tuple[int, int]] = []
    for line in text.splitlines():
        match = re.match(r"^\s*(\d+)-(\d+):\s*(.*)$", line)
        if not match:
            continue
        if re.search(r":\s*playback\s+\d+", match.group(3)):
            item = (int(match.group(1)), int(match.group(2)))
            if item not in result:
                result.append(item)
    return result


def enumerate_cards(
    sys_sound: Path = Path("/sys/class/sound"),
    proc_asound: Path = Path("/proc/asound"),
) -> list[Card]:
    """Enumerate ALSA cards and their playback PCM devices from Linux sysfs."""
    pcm_text = ""
    try:
        pcm_text = (proc_asound / "pcm").read_text(encoding="utf-8", errors="replace")
    except OSError:
        pass
    playback = parse_proc_pcm(pcm_text)
    cards: list[Card] = []
    if not sys_sound.is_dir():
        raise DspError("ALSA_UNAVAILABLE", f"ALSA sysfs directory not found: {sys_sound}")
    for entry in sys_sound.glob("card[0-9]*"):
        match = re.fullmatch(r"card(\d+)", entry.name)
        if not match:
            continue
        index = int(match.group(1))
        card_id = _read_optional(entry / "id")
        if not card_id:
            continue
        devices = tuple(device for card, device in sorted(playback) if card == index)
        usb, usb_path = _usb_identity(entry)
        cards.append(Card(index, card_id, usb, devices, usb_path))
    return sorted(cards, key=lambda card: card.index)


@dataclass(frozen=True)
class PcmCapabilities:
    formats: frozenset[str]
    raw_formats: tuple[str, ...]
    rates: IntRanges
    channels: IntRanges
    raw: str = field(repr=False)

    def as_dict(self) -> dict[str, Any]:
        return {
            "formats": sorted(self.formats),
            "raw_formats": list(self.raw_formats),
            "rates": self.rates.as_list(),
            "channels": self.channels.as_list(),
        }


def parse_probe_output(text: str) -> PcmCapabilities:
    """Parse the block printed by ``aplay --dump-hw-params``."""
    if "HW Params of device" not in text:
        raise DspError("PROBE_FAILED", "aplay did not print a hardware-parameter block")
    values: dict[str, str] = {}
    for key in ("FORMAT", "CHANNELS", "RATE"):
        match = re.search(rf"^{key}:\s*(.*)$", text, re.MULTILINE)
        if not match:
            raise DspError("PROBE_FAILED", f"aplay output has no {key} line")
        values[key] = match.group(1).strip()
    raw_formats = tuple(values["FORMAT"].split())
    formats = frozenset(
        normalized
        for raw in raw_formats
        if (normalized := normalize_aplay_format(raw)) in CAMILLA_FORMATS
    )
    channels = parse_int_ranges(values["CHANNELS"])
    rates = parse_int_ranges(values["RATE"])
    if not channels.spans or not rates.spans:
        raise DspError("PROBE_FAILED", "aplay returned empty channel or rate capabilities")
    return PcmCapabilities(formats, raw_formats, rates, channels, text)


def _make_silent_wav(path: Path) -> None:
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(48000)
        wav.writeframes(b"\x00\x00" * 48)  # 1 ms, below audible test levels


def _hw_device(card: Card, device: int) -> str:
    return f"hw:CARD={card.card_id},DEV={device}"


def probe_pcm(
    card: Card,
    device: int,
    *,
    aplay: str = "aplay",
    timeout: float = 8.0,
    proc_asound: Path = Path("/proc/asound"),
) -> PcmCapabilities:
    """Probe an idle card; refuse to become a second owner if it is busy."""
    runtime = read_runtime_status(card.index, device, proc_asound)
    if runtime.get("busy"):
        raise DspError(
            "DEVICE_BUSY",
            f"ALSA {_hw_device(card, device)} is owned by another process "
            f"(pid {runtime.get('owner_pid') or 'unknown'}, state {runtime.get('state')})",
            card=card.card_id,
            device=device,
            runtime=runtime,
        )
    with tempfile.TemporaryDirectory(prefix="dspstudio-probe-") as folder:
        wav_path = Path(folder) / "silence.wav"
        _make_silent_wav(wav_path)
        command = [
            aplay,
            "-D",
            _hw_device(card, device),
            "--dump-hw-params",
            "--nonblock",
            str(wav_path),
        ]
        environment = dict(os.environ)
        environment["LC_ALL"] = "C"
        try:
            result = subprocess.run(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
                env=environment,
            )
        except FileNotFoundError as error:
            raise DspError("ALSA_TOOLS_MISSING", "aplay was not found in PATH") from error
        except subprocess.TimeoutExpired as error:
            raise DspError(
                "DEVICE_BUSY",
                f"Probe of {_hw_device(card, device)} timed out after {timeout} s",
                card=card.card_id,
                device=device,
            ) from error
    text = result.stdout + result.stderr
    if "HW Params of device" in text:
        return parse_probe_output(text)
    lowered = text.lower()
    excerpt = "\n".join(text.strip().splitlines()[-6:])
    if "resource busy" in lowered or "device or resource busy" in lowered:
        raise DspError(
            "DEVICE_BUSY",
            f"ALSA {_hw_device(card, device)} is busy",
            card=card.card_id,
            device=device,
            probe_output=excerpt,
        )
    if "permission denied" in lowered:
        raise DspError(
            "DEVICE_PERMISSION",
            f"No permission to open ALSA {_hw_device(card, device)}",
            card=card.card_id,
            device=device,
            probe_output=excerpt,
        )
    if any(word in lowered for word in ("no such file", "no such device", "unknown pcm")):
        raise DspError(
            "PCM_NOT_FOUND",
            f"ALSA playback device {_hw_device(card, device)} does not exist",
            card=card.card_id,
            device=device,
            probe_output=excerpt,
        )
    raise DspError(
        "PROBE_FAILED",
        f"Could not read hardware parameters of {_hw_device(card, device)}",
        card=card.card_id,
        device=device,
        exit_code=result.returncode,
        probe_output=excerpt,
    )


def _parse_kv(text: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        values[key.strip()] = value.strip()
    return values


def parse_hw_params(text: str) -> dict[str, Any]:
    values = _parse_kv(text)
    result: dict[str, Any] = {}
    if "format" in values:
        result["format"] = values["format"]
        result["camilla_format"] = normalize_aplay_format(values["format"])
    if "channels" in values:
        result["channels"] = int(values["channels"])
    if "rate" in values:
        match = re.match(r"(\d+)", values["rate"])
        if match:
            result["rate"] = int(match.group(1))
    for key in ("period_size", "buffer_size"):
        if key in values and values[key].isdigit():
            result[key] = int(values[key])
    return result


def read_runtime_status(
    card_index: int, device: int, proc_asound: Path = Path("/proc/asound")
) -> dict[str, Any]:
    """Return whether a playback PCM has an owner and its active parameters."""
    root = proc_asound / f"card{card_index}" / f"pcm{device}p"
    result: dict[str, Any] = {"busy": False, "state": "closed"}
    if not root.is_dir():
        return result
    for sub in sorted(root.glob("sub[0-9]*")):
        try:
            status = (sub / "status").read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        values = _parse_kv(status)
        state = values.get("state", "closed")
        if state == "closed":
            continue
        result.update({"busy": True, "state": state, "subdevice": sub.name})
        if values.get("owner_pid", "").isdigit():
            result["owner_pid"] = int(values["owner_pid"])
        try:
            hw = (sub / "hw_params").read_text(encoding="utf-8", errors="replace")
        except OSError:
            hw = ""
        params = parse_hw_params(hw)
        if params:
            result["hw_params"] = params
        break
    return result


@dataclass(frozen=True)
class FormatChoice:
    format: str
    rate: int
    capture_rate: int
    resampling: bool

    def as_dict(self) -> dict[str, Any]:
        return {
            "format": self.format,
            "rate": self.rate,
            "capture_rate": self.capture_rate,
            "resampling": self.resampling,
        }


def select_format(
    card: Card,
    capabilities: PcmCapabilities,
    *,
    channels_required: int,
    format_preferences: tuple[str, ...] | list[str],
    rate_preferences: tuple[int, ...] | list[int],
    capture_rate: int = 48000,
) -> FormatChoice:
    """Negotiate a CamillaDSP-compatible format or raise a specific refusal."""
    if not capabilities.channels.contains(channels_required):
        raise DspError(
            "CARD_NOT_8_CHANNEL",
            f"{card.card_id}: card is not {channels_required}-channel playback "
            f"(hardware reports channels {capabilities.channels.describe()})",
            card=card.card_id,
            channels=capabilities.channels.as_list(),
            required=channels_required,
        )
    formats = [fmt for fmt in format_preferences if capabilities.formats and fmt in capabilities.formats]
    if not formats:
        raise DspError(
            "FORMAT_UNSUPPORTED",
            f"{card.card_id}: none of the requested 8-channel formats "
            f"{list(format_preferences)} is supported; card offers "
            f"{sorted(capabilities.formats) or 'no CamillaDSP-compatible formats'}",
            card=card.card_id,
            requested=list(format_preferences),
            supported=sorted(capabilities.formats),
        )
    rates = [rate for rate in rate_preferences if capabilities.rates.contains(rate)]
    if not rates:
        raise DspError(
            "RATE_UNSUPPORTED",
            f"{card.card_id}: none of the requested rates {list(rate_preferences)} "
            f"is supported; hardware reports {capabilities.rates.describe()} Hz",
            card=card.card_id,
            requested=list(rate_preferences),
            supported=capabilities.rates.as_list(),
        )
    # Rate has priority: a 48 kHz profile prefers 48 kHz in any listed format
    # over dropping to 44.1 kHz just to get a wider sample container.
    for rate in rates:
        for fmt in formats:
            return FormatChoice(fmt, rate, capture_rate, rate != capture_rate)
    raise DspError("FORMAT_UNSUPPORTED", f"{card.card_id}: no usable format/rate pair")
