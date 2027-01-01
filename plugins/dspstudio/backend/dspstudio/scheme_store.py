"""Crash-safe personal-scheme storage, separate from trusted DSP assets.

Layout below the data root (normally /home/volumio/dsp-studio-data):

    user_store.json                 schema marker, initialized once
    schemes/sch_<random>/scheme.json  current revision pointer
    schemes/sch_<random>/revisions/000001.json, ...
    archive/sch_<random>/             schemes removed from the library

Revision files are immutable.  A save writes and fsyncs a new revision first,
then atomically replaces the small pointer.  A crash can therefore leave an
orphaned, never-current revision but cannot make a partial file current.

Removing a scheme renames its whole directory into archive/ in one step.  The
library no longer lists or opens it, while immutable revisions referenced as a
base by another scheme remain available for provenance validation.
"""
from __future__ import annotations

import contextlib
import datetime as _datetime
import json
import os
import re
import secrets
import tempfile
import threading
from pathlib import Path
from typing import Any, Iterator

from .cards import DspError
from .user_schemes import SCHEME_ID, normalize_user_scheme

STORE_SCHEMA = "dspstudio.user_store.v1"
RECORD_SCHEMA = "dspstudio.user_scheme_record.v1"
REVISION_SCHEMA = "dspstudio.user_scheme_revision.v1"
EXPORT_SCHEMA = "dspstudio.scheme_export.v1"
_REVISION_FILE = re.compile(r"^(\d{6,})\.json$")
_RECORD_LIMIT = 64 * 1024
_REVISION_LIMIT = 128 * 1024
_THREAD_LOCKS: dict[str, threading.Lock] = {}
_THREAD_LOCKS_GUARD = threading.Lock()


def _error(code: str, ru: str, en: str, **details: Any) -> DspError:
    return DspError(code, f"{ru} / {en}", **details)


def _utc_now() -> str:
    return _datetime.datetime.now(_datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _encoded(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def _fsync_directory(path: Path) -> None:
    """Persist a rename on POSIX; harmless where directories cannot be opened."""
    try:
        descriptor = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(descriptor)
    except OSError:
        pass
    finally:
        os.close(descriptor)


def _atomic_write(path: Path, payload: bytes) -> None:
    temporary = path.parent / f".{path.name}.{secrets.token_hex(8)}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
    descriptor = os.open(temporary, flags, 0o600)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        with contextlib.suppress(OSError):
            os.chmod(path, 0o600)
    except BaseException:
        with contextlib.suppress(OSError):
            temporary.unlink()
        raise


def _read_limited(path: Path, limit: int) -> bytes:
    """Read a regular file without following a final-component symlink."""
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags)
    try:
        with os.fdopen(descriptor, "rb") as handle:
            data = handle.read(limit + 1)
    except BaseException:
        # fdopen owns the descriptor once constructed; a failure before that
        # leaves it open and this extra close is harmless only on success.
        raise
    if len(data) > limit:
        raise ValueError("file exceeds its size limit")
    return data


def _load_json(path: Path, limit: int, not_found: str | None = None) -> dict[str, Any]:
    if path.is_symlink():
        raise _error("SCHEME_STORE_CORRUPT", "Хранилище повреждено: символическая ссылка", "Store is corrupt: symbolic link found")
    try:
        raw = _read_limited(path, limit)
    except FileNotFoundError as error:
        if not_found:
            raise _error(not_found, "Личная схема не найдена", "Personal scheme was not found") from error
        raise
    except IsADirectoryError as error:
        raise _error("SCHEME_STORE_CORRUPT", "Хранилище повреждено: ожидается файл", "Store is corrupt: expected a regular file") from error
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
        raise _error("SCHEME_STORE_CORRUPT", "Хранилище повреждено: файл не читается", "Store is corrupt: file cannot be read") from error
    if not isinstance(value, dict):
        raise _error("SCHEME_STORE_CORRUPT", "Хранилище повреждено: ожидается объект", "Store is corrupt: expected an object")
    return value


def _thread_lock(path: Path) -> threading.Lock:
    key = str(path.resolve())
    with _THREAD_LOCKS_GUARD:
        return _THREAD_LOCKS.setdefault(key, threading.Lock())


@contextlib.contextmanager
def _exclusive_lock(path: Path) -> Iterator[None]:
    """One writer per scheme, across threads and (on POSIX) processes."""
    if not path.parent.is_dir():
        raise FileNotFoundError(path.parent)
    with _thread_lock(path):
        flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
        descriptor = os.open(path, flags, 0o600)
        try:
            try:
                import fcntl  # POSIX only; Windows uses the in-process lock above.
            except ImportError:
                fcntl = None  # type: ignore[assignment]
            if fcntl is not None:
                fcntl.flock(descriptor, fcntl.LOCK_EX)
            try:
                yield
            finally:
                if fcntl is not None:
                    fcntl.flock(descriptor, fcntl.LOCK_UN)
        finally:
            os.close(descriptor)


class SchemeStore:
    def __init__(self, data_root: Path | str, *, builtin_ids: set[str] | frozenset[str] | None = None) -> None:
        self.root = Path(data_root).expanduser().resolve()
        self.schemes = self.root / "schemes"
        self.archive = self.root / "archive"
        self.locks = self.root / ".locks"
        self.builtin_ids = frozenset(builtin_ids) if builtin_ids is not None else None

    # ---- layout ---------------------------------------------------------
    def ensure_layout(self) -> None:
        """Create or validate the versioned data directory, idempotently."""
        if self.root.exists() and (self.root.is_symlink() or not self.root.is_dir()):
            raise _error("SCHEME_STORE_INVALID", "Каталог личных данных должен быть обычным каталогом", "Personal data root must be a real directory")
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        marker_path = self.root / "user_store.json"
        if not marker_path.exists():
            _atomic_write(marker_path, _encoded({"schema": STORE_SCHEMA}))
        marker = _load_json(marker_path, 1024)
        if marker != {"schema": STORE_SCHEMA}:
            raise _error("SCHEME_STORE_UNSUPPORTED", "Версия хранилища не поддерживается; данные не изменены", "Store version is not supported; no data was changed")
        if self.schemes.exists() and (self.schemes.is_symlink() or not self.schemes.is_dir()):
            raise _error("SCHEME_STORE_INVALID", "Каталог схем должен быть обычным каталогом", "Schemes directory must be a real directory")
        self.schemes.mkdir(parents=True, exist_ok=True, mode=0o700)
        for directory, ru, en in (
            (self.archive, "Каталог архива должен быть обычным каталогом", "Archive directory must be a real directory"),
            (self.locks, "Каталог блокировок должен быть обычным каталогом", "Locks directory must be a real directory"),
        ):
            if directory.exists() and (directory.is_symlink() or not directory.is_dir()):
                raise _error("SCHEME_STORE_INVALID", ru, en)
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)

    # ---- low-level records ---------------------------------------------
    def _checked_id(self, scheme_id: Any) -> str:
        if not isinstance(scheme_id, str) or not SCHEME_ID.fullmatch(scheme_id):
            raise _error("INVALID_SCHEME_ID", "Неверный идентификатор личной схемы", "Invalid personal scheme id")
        return scheme_id

    def _directory(self, scheme_id: str) -> Path:
        return self.schemes / self._checked_id(scheme_id)

    def _lock_path(self, scheme_id: str) -> Path:
        # Locks live outside a scheme directory so that a scheme can be renamed
        # on every supported OS while the same lock is held.
        return self.locks / f"{self._checked_id(scheme_id)}.lock"

    def _load_record(self, scheme_id: str, *, directory: Path | None = None) -> dict[str, Any]:
        path = (directory if directory is not None else self._directory(scheme_id)) / "scheme.json"
        value = _load_json(path, _RECORD_LIMIT, not_found="SCHEME_NOT_FOUND")
        allowed = {"schema", "id", "current_revision", "revisions", "created_at", "updated_at"}
        revisions = value.get("revisions")
        valid = (
            set(value) == allowed
            and value.get("schema") == RECORD_SCHEMA
            and value.get("id") == scheme_id
            and isinstance(value.get("created_at"), str)
            and isinstance(value.get("updated_at"), str)
            and isinstance(revisions, list)
            and bool(revisions)
            and all(isinstance(item, int) and not isinstance(item, bool) and item >= 1 for item in revisions)
            and revisions == sorted(set(revisions))
            and value.get("current_revision") == revisions[-1]
        )
        if not valid:
            raise _error("SCHEME_STORE_CORRUPT", "Запись схемы повреждена", "Scheme record is corrupt", scheme_id=scheme_id)
        return value

    def _load_revision(self, scheme_id: str, revision: int, *, directory: Path | None = None) -> dict[str, Any]:
        path = (directory if directory is not None else self._directory(scheme_id)) / "revisions" / f"{revision:06d}.json"
        value = _load_json(path, _REVISION_LIMIT, not_found="SCHEME_REVISION_NOT_FOUND")
        if (
            set(value) != {"schema", "scheme_id", "revision", "created_at", "scheme"}
            or value.get("schema") != REVISION_SCHEMA
            or value.get("scheme_id") != scheme_id
            or value.get("revision") != revision
            or not isinstance(value.get("created_at"), str)
        ):
            raise _error("SCHEME_STORE_CORRUPT", "Ревизия схемы повреждена", "Scheme revision is corrupt", scheme_id=scheme_id, revision=revision)
        try:
            canonical = normalize_user_scheme(value.get("scheme"))
        except DspError as error:
            raise _error("SCHEME_STORE_CORRUPT", "Содержимое ревизии не прошло проверку", "Stored revision failed validation", scheme_id=scheme_id, revision=revision) from error
        return {
            "schema": REVISION_SCHEMA,
            "scheme_id": scheme_id,
            "revision": revision,
            "created_at": value["created_at"],
            "scheme": canonical,
        }

    def _view(self, scheme_id: str, record: dict[str, Any], revision: int) -> dict[str, Any]:
        stored = self._load_revision(scheme_id, revision)
        return {
            "id": scheme_id,
            "current_revision": record["current_revision"],
            "created_at": record["created_at"],
            "updated_at": record["updated_at"],
            "is_current": revision == record["current_revision"],
            "revision": {
                "revision": revision,
                "created_at": stored["created_at"],
                "scheme": stored["scheme"],
            },
        }

    def _check_base(self, scheme: dict[str, Any]) -> None:
        base = scheme["base"]
        if base["kind"] == "builtin":
            if self.builtin_ids is not None and base["id"] not in self.builtin_ids:
                raise _error("SCHEME_BASE_UNKNOWN", "Такой встроенной основы нет", "No such built-in starting point", base=base)
        else:
            # Referencing an older revision is intentional: provenance points
            # at immutable content, not at a scheme's moving latest revision.
            # An archived scheme is not in the library anymore, but existing
            # descendants still need its frozen revision to validate their base.
            source_id = base["scheme_id"]
            directory = self._directory(source_id)
            if not directory.exists():
                directory = self.archive / source_id
                if not directory.exists():
                    raise _error("SCHEME_NOT_FOUND", "Личная схема не найдена", "Personal scheme was not found")
            if directory.is_symlink() or not directory.is_dir():
                raise _error("SCHEME_STORE_CORRUPT", "Хранилище повреждено: ожидается каталог схемы", "Store is corrupt: expected a scheme directory")
            record = self._load_record(source_id, directory=directory)
            revision = base["revision"]
            if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1 or revision not in record["revisions"]:
                raise _error("SCHEME_REVISION_NOT_FOUND", "Такая ревизия не найдена", "Revision was not found", scheme_id=source_id, revision=revision)
            self._load_revision(source_id, revision, directory=directory)

    def _root_base(self, base: dict[str, Any]) -> dict[str, Any]:
        """Resolve personal provenance to the built-in root for a transferable copy."""
        current = base
        seen: set[tuple[str, int]] = set()
        while current["kind"] == "scheme":
            key = (current["scheme_id"], current["revision"])
            if key in seen or len(seen) >= 128:
                raise _error("SCHEME_STORE_CORRUPT", "Цепочка происхождения схемы повреждена", "Scheme provenance contains a cycle or is too deep")
            seen.add(key)
            source_id = current["scheme_id"]
            directory = self._directory(source_id)
            if not directory.exists():
                directory = self.archive / source_id
            if not directory.exists():
                raise _error("SCHEME_BASE_UNKNOWN", "Исходная личная схема для экспорта не найдена", "The personal source scheme for this export was not found")
            if directory.is_symlink() or not directory.is_dir():
                raise _error("SCHEME_STORE_CORRUPT", "Хранилище повреждено: ожидается каталог схемы", "Store is corrupt: expected a scheme directory")
            record = self._load_record(source_id, directory=directory)
            revision = current["revision"]
            if revision not in record["revisions"]:
                raise _error("SCHEME_REVISION_NOT_FOUND", "Ревизия происхождения не найдена", "Provenance revision was not found", scheme_id=source_id, revision=revision)
            stored = self._load_revision(source_id, revision, directory=directory)
            current = stored["scheme"]["base"]
        if self.builtin_ids is not None and current["id"] not in self.builtin_ids:
            raise _error("SCHEME_BASE_UNKNOWN", "Встроенная основа экспортируемой схемы недоступна", "The built-in starting point for this export is unavailable")
        return {"kind": "builtin", "id": current["id"]}

    def _revision_files(self, directory: Path) -> list[int]:
        revisions_dir = directory / "revisions"
        if not revisions_dir.is_dir():
            raise _error("SCHEME_STORE_CORRUPT", "Каталог ревизий отсутствует", "Revisions directory is missing")
        numbers: list[int] = []
        for entry in revisions_dir.iterdir():
            match = _REVISION_FILE.fullmatch(entry.name)
            if match and entry.is_file() and not entry.is_symlink():
                numbers.append(int(match.group(1)))
        return numbers

    # ---- public operations ---------------------------------------------
    def list_schemes(self) -> list[dict[str, Any]]:
        self.ensure_layout()
        summaries: list[dict[str, Any]] = []
        for entry in self.schemes.iterdir():
            if entry.name.startswith("."):
                continue
            if not SCHEME_ID.fullmatch(entry.name) or entry.is_symlink() or not entry.is_dir():
                raise _error("SCHEME_STORE_CORRUPT", "В каталоге схем есть посторонняя запись", "Unexpected entry in schemes directory", name=entry.name)
            record = self._load_record(entry.name)
            current = self._load_revision(entry.name, record["current_revision"])
            scheme = current["scheme"]
            summaries.append(
                {
                    "id": entry.name,
                    "name": scheme["name"],
                    "note": scheme["note"],
                    "current_revision": record["current_revision"],
                    "created_at": record["created_at"],
                    "updated_at": record["updated_at"],
                    "enabled_outputs": [item["output"] for item in scheme["outputs"] if item["enabled"]],
                }
            )
        return sorted(summaries, key=lambda item: (item["updated_at"], item["id"]), reverse=True)

    def get_scheme(self, scheme_id: str, revision: int | None = None) -> dict[str, Any]:
        self.ensure_layout()
        record = self._load_record(scheme_id)
        if revision is None:
            revision = record["current_revision"]
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1 or revision not in record["revisions"]:
            raise _error("SCHEME_REVISION_NOT_FOUND", "Такая ревизия не найдена", "Revision was not found", scheme_id=scheme_id, revision=revision)
        return self._view(scheme_id, record, revision)

    def export_scheme(self, scheme_id: str) -> dict[str, Any]:
        """Return one canonical saved scheme in a self-contained JSON envelope.

        Personal IDs, revision history and the internal personal base reference
        are deliberately omitted: an imported copy must not depend on another
        library.  The built-in root is recorded as provenance only.
        """
        view = self.get_scheme(scheme_id)
        scheme = json.loads(json.dumps(view["revision"]["scheme"]))
        scheme["base"] = self._root_base(scheme["base"])
        return {"schema": EXPORT_SCHEMA, "exported_at": _utc_now(), "scheme": scheme}

    def import_scheme(self, payload: Any) -> dict[str, Any]:
        """Validate one DSP Studio export and create a new, independent scheme.

        This is intentionally not a project importer.  Only the strict versioned
        JSON envelope is accepted; SigmaDSP/SigmaStudio and arbitrary archives
        are neither parsed nor interpreted.  The new random ID makes overwriting
        an existing scheme impossible.
        """
        if not isinstance(payload, dict) or set(payload) != {"schema", "exported_at", "scheme"}:
            raise _error("SCHEME_IMPORT_INVALID", "Это не файл экспорта одной схемы DSP Studio. Импорт проектов SigmaDSP и SigmaStudio не поддерживается.", "This is not a DSP Studio single-scheme export. SigmaDSP and SigmaStudio projects are not supported.")
        if payload["schema"] != EXPORT_SCHEMA:
            raise _error("SCHEME_IMPORT_INVALID", "Неизвестный формат файла. Поддерживается только экспорт одной схемы DSP Studio; SigmaDSP и SigmaStudio не поддерживаются.", "Unknown file format. Only a DSP Studio single-scheme export is supported; SigmaDSP and SigmaStudio are not supported.")
        if not isinstance(payload["exported_at"], str) or len(payload["exported_at"]) > 80:
            raise _error("SCHEME_IMPORT_INVALID", "Неверная отметка времени в файле экспорта", "Invalid export timestamp")
        if not isinstance(payload["scheme"], dict):
            raise _error("SCHEME_IMPORT_INVALID", "В файле экспорта отсутствует схема", "The export does not contain a scheme")
        try:
            canonical = normalize_user_scheme(payload["scheme"])
        except DspError as error:
            raise _error("SCHEME_IMPORT_INVALID", "Схема в файле не прошла проверку; файл не импортирован", "The exported scheme failed validation and was not imported", reason=error.code) from error
        if canonical["base"]["kind"] != "builtin":
            raise _error("SCHEME_IMPORT_INVALID", "Файл ссылается на другую личную схему. Экспортируйте исходную схему из библиотеки DSP Studio.", "The file references another personal scheme. Export the source scheme from the DSP Studio library instead.")
        try:
            return self.create_scheme(canonical)
        except DspError as error:
            if error.code != "SCHEME_BASE_UNKNOWN":
                raise
            raise _error("SCHEME_IMPORT_INVALID", "Схема ссылается на неизвестный шаблон; файл не импортирован.", "The scheme references an unknown template; the file was not imported.", reason=error.code) from error

    def create_scheme(self, data: Any) -> dict[str, Any]:
        canonical = normalize_user_scheme(data)
        self.ensure_layout()
        self._check_base(canonical)
        for _ in range(16):
            scheme_id = "sch_" + secrets.token_hex(8)
            destination = self.schemes / scheme_id
            if destination.exists():
                continue
            temporary = Path(tempfile.mkdtemp(prefix=".tmp-", dir=self.schemes))
            try:
                with contextlib.suppress(OSError):
                    os.chmod(temporary, 0o700)
                revisions_dir = temporary / "revisions"
                revisions_dir.mkdir(mode=0o700)
                now = _utc_now()
                revision = {
                    "schema": REVISION_SCHEMA,
                    "scheme_id": scheme_id,
                    "revision": 1,
                    "created_at": now,
                    "scheme": canonical,
                }
                _atomic_write(revisions_dir / "000001.json", _encoded(revision))
                record = {
                    "schema": RECORD_SCHEMA,
                    "id": scheme_id,
                    "current_revision": 1,
                    "revisions": [1],
                    "created_at": now,
                    "updated_at": now,
                }
                _atomic_write(temporary / "scheme.json", _encoded(record))
                _fsync_directory(revisions_dir)
                os.rename(temporary, destination)
                _fsync_directory(self.schemes)
                return self.get_scheme(scheme_id)
            except FileExistsError:
                # Only a vanished/raced directory could get here; a retry picks
                # another random id.  A partial directory is never visible.
                pass
            finally:
                if temporary.exists():
                    import shutil

                    shutil.rmtree(temporary, ignore_errors=True)
        raise _error("SCHEME_ID_EXHAUSTED", "Не удалось выделить идентификатор схемы", "Could not allocate a scheme id")

    def update_scheme(self, scheme_id: str, data: Any, *, expected_revision: int) -> dict[str, Any]:
        """Save one new immutable revision.  expected_revision prevents overwrite."""
        self.ensure_layout()
        if isinstance(expected_revision, bool) or not isinstance(expected_revision, int) or expected_revision < 1:
            raise _error("INVALID_EXPECTED_REVISION", "Укажите номер загруженной ревизии", "Specify the loaded revision number")
        canonical = normalize_user_scheme(data)
        lock_path = self._lock_path(scheme_id)
        # Probe before creating a lock file: a missing id must not leave an
        # empty directory behind.  The authoritative check repeats under lock.
        self._load_record(scheme_id)
        with _exclusive_lock(lock_path):
            record = self._load_record(scheme_id)
            if record["current_revision"] != expected_revision:
                raise _error(
                    "SCHEME_REVISION_CONFLICT",
                    "Схема уже изменена в другом месте; откройте последнюю ревизию заново",
                    "Scheme was changed elsewhere; reload its latest revision",
                    scheme_id=scheme_id,
                    expected_revision=expected_revision,
                    current_revision=record["current_revision"],
                )
            self._check_base(canonical)
            directory = self._directory(scheme_id)
            revisions_dir = directory / "revisions"
            # Orphaned files from a crash were never in the record.  Never
            # overwrite them: their bytes remain immutable evidence.
            all_on_disk = self._revision_files(directory)
            next_number = max([*record["revisions"], *all_on_disk, 0]) + 1
            now = _utc_now()
            revision = {
                "schema": REVISION_SCHEMA,
                "scheme_id": scheme_id,
                "revision": next_number,
                "created_at": now,
                "scheme": canonical,
            }
            _atomic_write(revisions_dir / f"{next_number:06d}.json", _encoded(revision))
            _fsync_directory(revisions_dir)
            updated = {
                **record,
                "current_revision": next_number,
                "revisions": [*record["revisions"], next_number],
                "updated_at": now,
            }
            _atomic_write(directory / "scheme.json", _encoded(updated))
            _fsync_directory(directory)
            return self._view(scheme_id, updated, next_number)

    def delete_scheme(self, scheme_id: str, *, expected_revision: int) -> dict[str, Any]:
        """Remove a scheme from the library while keeping immutable evidence.

        The revision check is the same as for a save: a stale page must not
        delete a scheme that was changed elsewhere after it was loaded.  The
        library stops listing and opening the scheme; its directory is moved
        intact into archive/ so old base references continue to validate.
        """
        self.ensure_layout()
        if isinstance(expected_revision, bool) or not isinstance(expected_revision, int) or expected_revision < 1:
            raise _error("INVALID_EXPECTED_REVISION", "Укажите номер загруженной ревизии", "Specify the loaded revision number")
        self._load_record(scheme_id)
        with _exclusive_lock(self._lock_path(scheme_id)):
            record = self._load_record(scheme_id)
            if record["current_revision"] != expected_revision:
                raise _error(
                    "SCHEME_REVISION_CONFLICT",
                    "Схема уже изменена в другом месте; откройте последнюю ревизию заново",
                    "Scheme was changed elsewhere; reload its latest revision",
                    scheme_id=scheme_id,
                    expected_revision=expected_revision,
                    current_revision=record["current_revision"],
                )
            stored = self._load_revision(scheme_id, expected_revision)
            directory = self._directory(scheme_id)
            destination = self.archive / scheme_id
            if destination.exists() or destination.is_symlink():
                raise _error("SCHEME_STORE_CORRUPT", "Схема уже есть в архиве", "Scheme already exists in the archive", scheme_id=scheme_id)
            os.rename(directory, destination)
            _fsync_directory(self.schemes)
            _fsync_directory(self.archive)
            return {
                "schema": "dspstudio.volumio.scheme_deleted.v1",
                "id": scheme_id,
                "name": stored["scheme"]["name"],
                "revision": expected_revision,
            }
