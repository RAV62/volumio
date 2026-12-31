"""Small systemd wrapper used for guarded live configuration switching."""
from __future__ import annotations

import os
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

from .cards import DspError


def systemd_available() -> bool:
    return os.name == "posix" and Path("/run/systemd/system").is_dir() and bool(shutil.which("systemctl"))


def _systemctl(args: list[str], *, timeout: float = 15.0) -> subprocess.CompletedProcess[str]:
    if not systemd_available():
        raise DspError("SYSTEMD_UNAVAILABLE", "systemd/systemctl is not available on this host")
    environment = dict(os.environ)
    environment["LC_ALL"] = "C"
    try:
        return subprocess.run(
            ["systemctl", *args],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            env=environment,
        )
    except FileNotFoundError as error:
        raise DspError("SYSTEMD_UNAVAILABLE", "systemctl was not found") from error


def _parse_show(text: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in text.splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            values[key] = value
    return values


def service_state(service: str) -> dict[str, Any]:
    """Read service state without changing it."""
    result = _systemctl(
        [
            "show",
            service,
            "-p",
            "Id",
            "-p",
            "LoadState",
            "-p",
            "ActiveState",
            "-p",
            "SubState",
            "-p",
            "MainPID",
            "-p",
            "NRestarts",
            "-p",
            "ExecMainStartTimestamp",
        ]
    )
    if result.returncode != 0:
        raise DspError(
            "SERVICE_QUERY_FAILED",
            f"systemctl show {service} failed: {result.stderr.strip()}",
            exit_code=result.returncode,
        )
    shown = _parse_show(result.stdout)
    if shown.get("LoadState") != "loaded":
        raise DspError(
            "SERVICE_NOT_FOUND",
            f"systemd unit {service!r} is not loaded (LoadState={shown.get('LoadState')!r})",
            unit=service,
        )
    state: dict[str, Any] = {
        "unit": service,
        "load_state": shown.get("LoadState"),
        "active_state": shown.get("ActiveState"),
        "sub_state": shown.get("SubState"),
        "main_pid": int(shown.get("MainPID") or 0),
        "restarts": int(shown.get("NRestarts") or 0),
        "exec_main_started": shown.get("ExecMainStartTimestamp"),
    }
    state["active"] = state["active_state"] == "active"
    return state


def wait_for_state(service: str, desired: str, *, timeout: float = 10.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    last: dict[str, Any] = {}
    while True:
        last = service_state(service)
        if last["active_state"] == desired:
            return last
        if time.monotonic() >= deadline:
            raise DspError(
                "SERVICE_STATE_TIMEOUT",
                f"{service} did not become {desired}; last state "
                f"{last['active_state']}/{last['sub_state']}",
                service=last,
            )
        time.sleep(0.2)


def stop_and_wait(service: str) -> dict[str, Any]:
    current = service_state(service)
    if current["active_state"] == "inactive":
        return current
    if current["active_state"] in {"failed", "deactivating"}:
        _systemctl(["stop", service])
    else:
        result = _systemctl(["stop", service])
        if result.returncode != 0:
            raise DspError(
                "SERVICE_STOP_FAILED",
                f"systemctl stop {service} failed: {(result.stderr or result.stdout).strip()}",
            )
    return wait_for_state(service, "inactive")


def start_and_wait(service: str) -> dict[str, Any]:
    result = _systemctl(["start", service])
    if result.returncode != 0:
        state = service_state(service)
        raise DspError(
            "SERVICE_START_FAILED",
            f"systemctl start {service} failed: {(result.stderr or result.stdout).strip()}",
            service=state,
        )
    state = wait_for_state(service, "active")
    # A process that exits immediately after start must not count as success.
    time.sleep(0.25)
    state = service_state(service)
    if state["active_state"] != "active":
        raise DspError(
            "SERVICE_START_FAILED",
            f"{service} exited immediately after start (state {state['active_state']})",
            service=state,
        )
    return state


def owner_tgid(owner_tid: int) -> int | None:
    """Translate the ALSA owner thread id to its process id, when readable."""
    try:
        status = Path(f"/proc/{owner_tid}/status").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    for line in status.splitlines():
        if line.startswith("Tgid:"):
            try:
                return int(line.split(":", 1)[1].strip())
            except ValueError:
                return None
    return None
