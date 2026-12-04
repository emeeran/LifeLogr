"""SQLAlchemy async engine, session factory, and Base declarative model."""

import asyncio
import logging
import shutil
import sqlite3
import uuid
from collections.abc import AsyncGenerator, Iterator
from contextlib import contextmanager
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine, event, func, text
from sqlalchemy.engine import Connection
from sqlalchemy.pool import NullPool
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings
from app.core.fts import fts_populate_sql, fts_trigger_ddl, fts_trigger_names

logger = logging.getLogger(__name__)


def _build_engine() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    """Create a new async engine and session factory.  Single source of truth for all params."""
    is_sqlite = settings.DATABASE_URL.startswith("sqlite")
    eng = create_async_engine(
        settings.DATABASE_URL,
        echo=False,
        # SQLite runs in WAL mode with busy_timeout (see _set_sqlite_pragma), so
        # a normal-sized pool is safe and prevents long background jobs (email
        # sync, backup) from starving reads. Hardcoding size 1/overflow 0 made
        # any long DB session freeze the whole app (the "entries missing" bug).
        pool_size=settings.DB_POOL_SIZE,
        max_overflow=settings.DB_MAX_OVERFLOW,
        pool_pre_ping=True,
        connect_args={"check_same_thread": False} if is_sqlite else {},
    )
    if is_sqlite:
        event.listen(eng.sync_engine, "connect", _set_sqlite_pragma)
    factory = async_sessionmaker(eng, class_=AsyncSession, expire_on_commit=False)
    return eng, factory


def _set_sqlite_pragma(dbapi_conn: Any, connection_record: Any) -> None:
    """Tune SQLite for a local single-writer app: WAL + fast, safe sync.

    WAL enables concurrent readers during writes. ``synchronous=NORMAL`` is safe
    under WAL (no corruption on an app crash; only the last commit is at risk on
    an OS-level power loss) and far faster at committing than the default FULL.
    The cache/temp pragmas keep hot pages and temp tables in RAM.
    """
    cursor = dbapi_conn.cursor()
    # auto_vacuum is a persistent DB-level setting. Only SET it (which acquires
    # the write lock) when it isn't already INCREMENTAL — otherwise every new
    # pooled connection contends for the write lock on connect and the app sees
    # "database is locked" under concurrent load. Must run before journal_mode=WAL,
    # which creates the DB file and would lock auto_vacuum to its default (NONE).
    # pysqlite3's cursor.execute() returns None (unlike stdlib sqlite3, which
    # returns the cursor), so call fetchone() on the cursor directly — don't chain.
    cursor.execute("PRAGMA auto_vacuum")
    if cursor.fetchone()[0] != 2:  # 2 = INCREMENTAL
        cursor.execute("PRAGMA auto_vacuum = INCREMENTAL")
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA synchronous=NORMAL")
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA busy_timeout=10000")
    cursor.execute(
        "PRAGMA cache_size=-4000"
    )  # ~4 MiB page cache (tuned for single-user desktop reads)
    cursor.execute("PRAGMA temp_store=MEMORY")
    cursor.execute("PRAGMA wal_autocheckpoint=1000")  # flush WAL every ~4 MiB so -wal stays bounded
    cursor.close()


_engine_lock = asyncio.Lock()

engine, async_session = _build_engine()


class Base(DeclarativeBase):
    """Base class for all ORM models."""


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Yield a database session per request with automatic rollback on error.

    The session factory is read off the module global without a lock: the read
    is atomic under the GIL, and ``reinit_engine`` swaps the global *before*
    draining the old engine so in-flight requests on the old factory keep
    working. (A lock here serialised every request for no benefit.)
    """
    session = async_session()
    try:
        yield session
    except Exception:
        await session.rollback()
        raise
    finally:
        await session.close()


async def reinit_engine() -> None:
    """Dispose current engine and create a fresh one (for backup restore).

    Swaps globals *before* disposing the old engine so that in-flight
    requests holding a reference to the old session factory continue to
    work while the old engine is drained.
    """
    global engine, async_session
    async with _engine_lock:
        old = engine
        engine, async_session = _build_engine()
        await old.dispose()


async def validate_db_health() -> None:
    """Pre-flight checks before the app starts serving traffic.

    Verifies DATA_DIR writability, DB file accessibility (when it exists),
    SQLite integrity, and FTS5 availability.
    """
    import os
    import tempfile

    data_dir = settings.DATA_DIR

    # 1. DATA_DIR must be writable
    try:
        with tempfile.TemporaryFile(dir=str(data_dir)):
            pass
    except OSError as exc:
        raise RuntimeError(f"DATA_DIR {data_dir!s} is not writable: {exc}") from exc

    if not settings.DATABASE_URL.startswith("sqlite"):
        return  # further checks are SQLite-specific

    db_path = settings.db_path

    # 2. If DB file exists, verify read/write + integrity. Boot uses the cheap
    #    quick_check (LW-4.1); a flagged file escalates to the full
    #    integrity_check before aborting, so only genuine corruption stops boot.
    if db_path.exists():
        if not os.access(str(db_path), os.R_OK | os.W_OK):
            raise RuntimeError(f"Database file {db_path!s} is not readable/writable")

        async with engine.begin() as conn:
            result = await conn.execute(text("PRAGMA quick_check"))
            row = result.scalar()
            if row != "ok":
                logger.warning(
                    "quick_check flagged the database (%s) — running full integrity_check", row
                )
                result = await conn.execute(text("PRAGMA integrity_check"))
                row = result.scalar()
                if row != "ok":
                    raise RuntimeError(f"SQLite integrity check failed: {row}")

    # 3. Verify FTS5 is available (soft check — warn, don't abort)
    _fts5_available = False
    async with engine.begin() as conn:
        try:
            await conn.execute(text("CREATE VIRTUAL TABLE IF NOT EXISTS _fts5_check USING fts5(x)"))
            await conn.execute(text("DROP TABLE IF EXISTS _fts5_check"))
            _fts5_available = True
        except Exception as exc:
            logger.warning(
                "SQLite FTS5 extension is not available: %s. Full-text search will not work.",
                exc,
            )

    logger.info("Database health check passed")


@contextmanager
def sync_autocommit_connection(url: str) -> Iterator[Connection]:
    """A short-lived sync-engine connection in AUTOCOMMIT, disposed after use.

    ``VACUUM`` can't run in a transaction, and mixing sync connections into
    the async engine's aiosqlite pool leaks them — one-shot statements get
    their own engine instead.
    """
    engine = create_engine(url, poolclass=NullPool)
    try:
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            yield conn
    finally:
        engine.dispose()


def _vacuum_sync(sync_url: str) -> bool:
    """Convert a ``NONE``/``FULL`` database to ``auto_vacuum = INCREMENTAL``.

    ``auto_vacuum`` only takes effect when the DB is (re)built, so a legacy DB
    needs a one-time ``VACUUM``. Returns True iff a reformat ran. Idempotent:
    once auto_vacuum is INCREMENTAL (==2) this is a no-op.
    """
    with sync_autocommit_connection(sync_url) as conn:
        mode = conn.execute(text("PRAGMA auto_vacuum")).scalar()
        if mode == 2:
            return False
        logger.info("Converting database to incremental auto_vacuum (one-time VACUUM)...")
        conn.execute(text("PRAGMA auto_vacuum = INCREMENTAL"))
        conn.execute(text("VACUUM"))
        return True


async def _ensure_incremental_vacuum() -> None:
    """Enable incremental vacuum on an existing DB (one-time reformat), off the event loop."""
    await asyncio.to_thread(_vacuum_sync, f"sqlite:///{settings.db_path}")


# ── Boot-time DB safety snapshot + integrity recovery ─────────────────────────
# A rotating in-place copy of lifelogr.db taken before any migration runs, so a
# botched migration, a crash mid-write, or an external tool is always recoverable
# from the last good boot. If the live file fails PRAGMA integrity_check at boot,
# the newest good snapshot is restored automatically instead of aborting to a
# dead app with no entries. All file work uses throwaway sync sqlite3 connections
# off the event loop (mirrors _vacuum_sync), so the async engine never observes a
# corrupt file and recovery is a safe file swap with no open transaction.
_BOOT_SNAPSHOT_PREFIX = "lifelogr.db.boot-bak-"
_CORRUPT_PREFIX = "lifelogr.db.corrupt-"
# Forensic quarantine copies to keep (each is full-DB-size; the newest few
# answer "when did corruption start", older ones are just disk fill).
_CORRUPT_RETENTION = 3
# Boot keeps the 2 newest full copies plus the newest snapshot from each earlier
# ISO week (LW-4.2) — full-DB copies are the expensive part of boot, and the
# weekly tier still answers "what did the DB look like last Tuesday".
_BOOT_SNAPSHOT_RECENT = 2


def _pragma_check_sync(db_path: Path, pragma: str, *, immutable: bool = False) -> str:
    """Return a ``PRAGMA <pragma>`` (integrity/quick check) row via a throwaway
    read-only connection.

    Uses ``sqlite3`` — pysqlite3 in frozen builds (swapped in ``app.main`` at
    import, before this module loads). pysqlite3's ``cursor.execute()`` returns
    ``None`` (unlike stdlib sqlite3 which returns the cursor), so ``fetchone()``
    is called on the cursor directly, never chained — same convention as
    ``_set_sqlite_pragma``.

    ``immutable=True`` (snapshot files, never written concurrently) also stops
    SQLite from creating ``-wal``/``-shm`` sidecars beside the snapshot — those
    would otherwise pollute the snapshot glob that rotation walks.
    """
    uri = f"file:{db_path}?mode=ro&immutable=1" if immutable else f"file:{db_path}?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=5)
        try:
            cur = conn.execute(f"PRAGMA {pragma}")
            return str(cur.fetchone()[0])
        finally:
            conn.close()
    except sqlite3.DatabaseError as exc:
        logger.warning("%s could not run on %s: %s", pragma, db_path, exc)
        return f"unreadable: {exc}"


def _integrity_check_sync(db_path: Path) -> str:
    """Return ``PRAGMA integrity_check`` (the exhaustive scan) for ``db_path``."""
    return _pragma_check_sync(db_path, "integrity_check")


def _snapshot_integrity_check_sync(snap_path: Path) -> str:
    """``integrity_check`` a *snapshot* file (immutable — no sidecar litter)."""
    return _pragma_check_sync(snap_path, "integrity_check", immutable=True)


def _quick_check_sync(db_path: Path) -> str:
    """Return ``PRAGMA quick_check`` (the fast boot-path scan) for ``db_path``.

    ``quick_check`` does a skipping scan of the b-tree pages (no index-vs-table
    cross-verification), which makes it dramatically cheaper on large journals
    while still catching real corruption. Any boot-path caller that sees a
    failure here must escalate to :func:`_integrity_check_sync` before treating
    the file as corrupt.
    """
    return _pragma_check_sync(db_path, "quick_check")


def _checkpoint_wal_sync(db_path: Path) -> bool:
    """Best-effort ``wal_checkpoint(TRUNCATE)`` on a throwaway connection.

    Mirrors ``scheduler_service._checkpoint_wal_robust`` but on a dedicated sync
    connection, so it is safe to run before ``init_db`` opens any pooled async
    connection. Returns False if the WAL stayed busy across retries (the snapshot
    then lags recent commits; the scheduled backup still bundles -wal/-shm).
    """
    try:
        conn = sqlite3.connect(str(db_path), timeout=5)
        try:
            for _ in range(5):
                cur = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                row = cur.fetchone()
                if row is None or row[0] == 0:
                    return True
            return False
        finally:
            conn.close()
    except sqlite3.DatabaseError:
        logger.warning("WAL checkpoint (boot) failed for %s", db_path, exc_info=True)
        return False


def _boot_snapshots(data_dir: Path) -> list[Path]:
    """Existing boot snapshots, oldest first, by the timestamp in the filename.

    Filters out ``-wal``/``-shm`` sidecars: a read-only connection to a
    WAL-mode snapshot once created matching sidecars beside it, and the plain
    glob then counted that litter as snapshots — both for retention counting
    and recovery (a "-shm" name can never be a restorable DB).
    """
    return sorted(
        (
            p
            for p in data_dir.glob(f"{_BOOT_SNAPSHOT_PREFIX}*")
            if not p.name.endswith(("-wal", "-shm"))
        ),
        key=lambda p: p.name,
    )


def _snapshot_week_key(snap: Path) -> str:
    """ISO (year, week) of a snapshot, from the timestamp in its filename.

    Unparseable names (should not exist — every snapshot is written by this
    module) get a unique key so rotation can never destroy a file it cannot
    classify.
    """
    raw = snap.name[len(_BOOT_SNAPSHOT_PREFIX) :]
    try:
        dt = datetime.strptime(raw, "%Y%m%d-%H%M%S")
    except ValueError:
        return f"unknown:{raw}"
    year, week, _ = dt.isocalendar()
    return f"{year}-W{week:02d}"


def _rotate_boot_snapshots(data_dir: Path, keep_recent: int) -> None:
    """Prune boot snapshots to ``keep_recent`` newest + the newest per earlier week.

    Newest-first walk: the first ``keep_recent`` snapshots always survive; after
    those, a snapshot survives only if no newer one from its ISO week was kept.
    Timestamps come from the filename (not mtime): copy2 carries the source DB's
    mtime onto the snapshot, so names are the only chronological ordering.
    """
    snaps = _boot_snapshots(data_dir)
    weeks_seen: set[str] = set()
    keep: set[Path] = set()
    for i, snap in enumerate(reversed(snaps)):
        if i < keep_recent:
            keep.add(snap)
            weeks_seen.add(_snapshot_week_key(snap))
            continue
        week = _snapshot_week_key(snap)
        if week not in weeks_seen:
            keep.add(snap)
            weeks_seen.add(week)
    for old in snaps:
        if old not in keep:
            old.unlink(missing_ok=True)
            logger.info("Pruned old boot snapshot: %s", old.name)


def _create_boot_snapshot_sync(
    db_path: Path, data_dir: Path, retention: int = _BOOT_SNAPSHOT_RECENT, _ts: str | None = None
) -> Path | None:
    """Checkpoint then copy the DB to ``data_dir/lifelogr.db.boot-bak-<ts>``; rotate.

    A plain ``.db`` copy (not tar+media): recovery must be bulletproof-simple and
    the snapshot itself must be directly ``integrity_check``-able. Copied on
    every boot — an "unchanged, skip it" fingerprint on (size, page_count) was
    tried and removed: in-place same-length UPDATEs (an edited body, an
    is_deleted flip) change neither, so the "newest" snapshot could silently be
    weeks old when corruption recovery needs it. Rotation keeps the ``retention``
    newest copies plus one snapshot per earlier ISO week (LW-4.2). ``_ts`` is
    injectable so tests can force distinct filenames (real boots are ≥1 s apart).
    """
    if not db_path.exists() or db_path.stat().st_size == 0:
        return None
    # Fold the WAL into the main file first so the copy is complete even if a
    # later checkpoint can't run.
    if not _checkpoint_wal_sync(db_path):
        logger.warning("Boot snapshot: WAL checkpoint busy; snapshot may lag recent commits.")
    ts = _ts or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    snapshot = data_dir / f"{_BOOT_SNAPSHOT_PREFIX}{ts}"
    try:
        shutil.copy2(db_path, snapshot)
    except OSError:
        logger.warning("Boot snapshot could not be written to %s", snapshot, exc_info=True)
        return None
    _rotate_boot_snapshots(data_dir, retention)
    logger.info("Boot DB snapshot saved: %s", snapshot.name)
    return snapshot


def _recover_from_snapshot_sync(db_path: Path, data_dir: Path, _ts: str | None = None) -> bool:
    """Quarantine a corrupt DB and restore the newest good snapshot over it.

    The corrupt file is preserved as ``lifelogr.db.corrupt-<ts>`` for forensics —
    never silently destroyed. Restores only a snapshot whose own
    ``integrity_check == "ok"`` and clears stale ``-wal``/``-shm`` sidecars so
    SQLite starts clean from the restored main file. Returns True on a clean
    restore, False if no intact snapshot exists.
    """
    ts = _ts or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    corrupt = data_dir / f"{_CORRUPT_PREFIX}{ts}"
    try:
        shutil.copy2(db_path, corrupt)
        db_path.unlink(missing_ok=True)
        logger.error("DB integrity check failed — corrupt file quarantined as %s", corrupt.name)
    except OSError:
        logger.error("Could not quarantine corrupt DB %s", db_path, exc_info=True)
        return False
    # Quarantine copies are full-DB-size; rotate so a failing disk that writes
    # one per boot attempt cannot fill the data dir (mirrors boot-snapshot
    # rotation above; oldest by embedded timestamp goes first).
    corrupts = sorted(data_dir.glob(f"{_CORRUPT_PREFIX}*"), key=lambda p: p.name)
    for old in corrupts[: max(0, len(corrupts) - _CORRUPT_RETENTION)]:
        old.unlink(missing_ok=True)

    snaps = _boot_snapshots(data_dir)
    snaps.reverse()  # newest first — _boot_snapshots returns oldest-first
    for snap in snaps:
        if _snapshot_integrity_check_sync(snap) != "ok":
            continue
        try:
            shutil.copy2(snap, db_path)
        except OSError:
            logger.warning("Snapshot restore copy failed: %s", snap, exc_info=True)
            continue
        # Drop the corrupt DB's stale WAL sidecars so SQLite replays nothing old
        # onto the restored main file.
        for sidecar in (Path(f"{db_path}-wal"), Path(f"{db_path}-shm")):
            sidecar.unlink(missing_ok=True)
        logger.info("DB recovered from snapshot %s", snap.name)
        return True
    logger.error("No intact boot snapshot available for recovery.")
    return False


def _preflight_db_file_sync(db_path: Path, data_dir: Path) -> None:
    """Snapshot + integrity-check the DB file before the async engine touches it.

    Boot runs the cheap ``quick_check`` (LW-4.1); a flagged file escalates to the
    full ``integrity_check`` before anything destructive happens. Snapshot only a
    healthy file (for next boot's recovery). If the live file is corrupt, recover
    from the newest good snapshot; if none exists, raise (the corrupt file is
    still quarantined). Raises ``RuntimeError`` only when the DB cannot be made
    healthy.
    """
    if not db_path.exists() or db_path.stat().st_size == 0:
        return  # fresh DB — nothing to snapshot; create_all will build it.
    if _quick_check_sync(db_path) == "ok":
        _create_boot_snapshot_sync(db_path, data_dir)
        return
    logger.warning("Boot quick_check flagged %s — escalating to full integrity_check", db_path)
    if _integrity_check_sync(db_path) == "ok":
        # quick_check false alarm (it scans less than the full check) — the
        # exhaustive scan is authoritative; treat the file as healthy.
        _create_boot_snapshot_sync(db_path, data_dir)
        return
    if not _recover_from_snapshot_sync(db_path, data_dir):
        raise RuntimeError(
            f"SQLite integrity check failed for {db_path} and no intact boot "
            f"snapshot was available for recovery. The corrupt file was "
            f"quarantined in {data_dir}."
        )
    if _integrity_check_sync(db_path) != "ok":
        raise RuntimeError(f"Database at {db_path} is still corrupt after snapshot recovery.")
    # Snapshot the restored file too so a good copy is always on hand.
    _create_boot_snapshot_sync(db_path, data_dir)


async def _preflight_db_file() -> None:
    """Preflight the DB file (snapshot + integrity + recover) off the event loop."""
    await asyncio.to_thread(_preflight_db_file_sync, settings.db_path, settings.DATA_DIR)


async def init_db() -> None:
    """Create all tables (for dev/bootstrap; desktop uses inline migrations)."""
    # DATA_DIR marks a managed local run — the Tauri desktop sidecar AND the
    # Docker image both set it. For those, a stable SECRET_KEY is auto-generated
    # into the data dir (config._resolve_secret_key) and the bind host stays
    # loopback, so the production guard's two checks are already satisfied by
    # construction; skip it. A *server* deployment that sets neither DATA_DIR
    # nor APP_ENV=production ... still gets the guard the moment it claims
    # production (settings.is_production), so misconfigured servers fail fast.

    # Managed-run detection via the shared signal (DATA_DIR *or*
    # LIFELOGR_DATA_DIR) — the web-deb launcher sets only the latter, and the
    # boot preflight below must cover it too, not just the desktop sidecar.
    from app.core.config import _is_managed_run

    is_desktop_sidecar = _is_managed_run()
    if settings.is_production and not is_desktop_sidecar:
        settings.validate_production()

    # Desktop only: snapshot the DB file and verify its integrity BEFORE the async
    # engine opens a connection. If the live file is corrupt, recover from the
    # newest good boot snapshot so the engine never opens a damaged DB (the
    # documented "entries missing" failure mode). Runs off the event loop on
    # throwaway sync connections; recovery is a safe file swap with no open txn.
    if is_desktop_sidecar:
        await _preflight_db_file()

    await validate_db_health()

    # Ensure every ORM model is registered in Base.metadata before create_all —
    # some are only imported lazily inside service functions and would otherwise
    # be missing from create_all / schema introspection. (Lazy to avoid a
    # load-time cycle: models import Base from this module.)
    import app.models  # noqa: F401

    async with engine.begin() as conn:
        # Removed-feature tables drop BEFORE create_all: a legacy table with a
        # stale schema (e.g. the pre-2026 "task_lists" feature) must not shadow
        # the current ORM model's table — create_all would see the name and skip.
        await _drop_removed_feature_tables(conn)
        await conn.run_sync(Base.metadata.create_all)
        await _migrate_schema(conn)

    # One-time: convert a legacy DB to incremental auto_vacuum so the scheduled
    # maintenance job can reclaim free pages. Desktop sidecar only — avoid a
    # surprise startup VACUUM on server deployments.
    if is_desktop_sidecar:
        await _ensure_incremental_vacuum()

    # Ensure FTS5 virtual table and sync triggers exist.
    # The bundled stdlib sqlite3 in some PyInstaller builds mishandles
    # qualified column names (e.g. "entries.title"); we swap in pysqlite3
    # at import time (see app/main.py) to fix that, so FTS setup is safe in
    # frozen builds too.
    await _setup_fts()

    # Seed built-in templates (idempotent)
    await _seed_builtin_templates()


# Lightweight column migrations for desktop (no Alembic).
# Each entry: (table, column, sql). Safe to run on every startup — skipped if column exists.
_COLUMN_MIGRATIONS = [
    ("note_pages", "color", "ALTER TABLE note_pages ADD COLUMN color VARCHAR(20)"),
    ("backup_config", "label", "ALTER TABLE backup_config ADD COLUMN label VARCHAR"),
    (
        "backup_snapshots",
        "backup_filename",
        "ALTER TABLE backup_snapshots ADD COLUMN backup_filename VARCHAR",
    ),
    ("entries", "summary", "ALTER TABLE entries ADD COLUMN summary VARCHAR(500)"),
    ("entries", "title", "ALTER TABLE entries ADD COLUMN title VARCHAR(255)"),
    ("entries", "mood", "ALTER TABLE entries ADD COLUMN mood VARCHAR(50)"),
    ("entries", "deleted_at", "ALTER TABLE entries ADD COLUMN deleted_at DATETIME"),
    ("entries", "encrypted_at", "ALTER TABLE entries ADD COLUMN encrypted_at DATETIME"),
    ("entries", "latitude", "ALTER TABLE entries ADD COLUMN latitude FLOAT"),
    ("entries", "longitude", "ALTER TABLE entries ADD COLUMN longitude FLOAT"),
    ("entries", "location_name", "ALTER TABLE entries ADD COLUMN location_name VARCHAR(255)"),
    (
        "entries",
        "created_at",
        "ALTER TABLE entries ADD COLUMN created_at DATETIME DEFAULT '1970-01-01 00:00:00'",
    ),
    (
        "entries",
        "updated_at",
        "ALTER TABLE entries ADD COLUMN updated_at DATETIME DEFAULT '1970-01-01 00:00:00'",
    ),
    # voice_recordings: legacy transcription columns. Older databases already
    # have these (is_transcribed is NOT NULL there); databases created after
    # transcription was removed lack them. Add if missing so every DB converges
    # to the same shape. Without this, recording INSERTs fail on old DBs
    # (NOT NULL, no default) and SELECTs fail on new DBs once the model declares
    # the column. Idempotent — skipped when the column already exists.
    (
        "voice_recordings",
        "is_transcribed",
        "ALTER TABLE voice_recordings ADD COLUMN is_transcribed BOOLEAN NOT NULL DEFAULT 0",
    ),
    (
        "voice_recordings",
        "transcription",
        "ALTER TABLE voice_recordings ADD COLUMN transcription VARCHAR",
    ),
    # Encryption — random per-entry/per-note PBKDF2 salt (null on legacy rows).
    (
        "entries",
        "encryption_salt",
        "ALTER TABLE entries ADD COLUMN encryption_salt VARCHAR(64)",
    ),
    (
        "notes",
        "encryption_salt",
        "ALTER TABLE notes ADD COLUMN encryption_salt VARCHAR(64)",
    ),
    # Manual drag order within a rail section (DND-3); 0 keeps recent-first.
    (
        "notes",
        "sort_order",
        "ALTER TABLE notes ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0",
    ),
    # Tag trackers (Diarium Tags.Type=2 import) — definition flag on the tag,
    # verbatim per-entry reading on the association.
    (
        "tags",
        "is_tracker",
        "ALTER TABLE tags ADD COLUMN is_tracker BOOLEAN NOT NULL DEFAULT 0",
    ),
    (
        "entry_tags",
        "tracking_value",
        "ALTER TABLE entry_tags ADD COLUMN tracking_value VARCHAR(500)",
    ),
    # File-based sync (Diarium .diary pull): the source's own entry identity,
    # the source file's mtime, and the text fingerprint at the last import.
    # Diarium has no LastModified column, so ``sync_hash`` is the only way to
    # tell an unchanged row from one edited locally in LifeLogr.
    ("entries", "external_source", "ALTER TABLE entries ADD COLUMN external_source VARCHAR(20)"),
    ("entries", "external_id", "ALTER TABLE entries ADD COLUMN external_id VARCHAR(32)"),
    (
        "entries",
        "external_updated_at",
        "ALTER TABLE entries ADD COLUMN external_updated_at DATETIME",
    ),
    ("entries", "sync_hash", "ALTER TABLE entries ADD COLUMN sync_hash VARCHAR(64)"),
    # Note-under-note nesting: optional self-FK on notes. A child inherits its
    # parent's notebook (service-level rule), so the notes rail renders one
    # tree per section; hard delete SET NULLs, soft delete re-parents children.
    (
        "notes",
        "parent_note_id",
        "ALTER TABLE notes ADD COLUMN parent_note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL",
    ),
    # One-shot event reminders (event_date) were removed with the reminders
    # module — active rows migrate into `events` via
    # _migrate_reminders_to_events below, which then drops the table.
    # Mobile-sync incremental pull (sync-protocol §changes): the tables that
    # only had created_at gain updated_at so the keyset cursor can advance
    # past the first page (previously every pull re-sent the first 50 rows by
    # id and rows past id 50 never reached the phone). Nullable with no DDL
    # default — legacy rows stay NULL until the backfill in _migrate_schema
    # fills them; the models' server_default covers fresh INSERTs.
    ("entry_tags", "updated_at", "ALTER TABLE entry_tags ADD COLUMN updated_at DATETIME"),
    ("note_tags", "updated_at", "ALTER TABLE note_tags ADD COLUMN updated_at DATETIME"),
    ("media", "updated_at", "ALTER TABLE media ADD COLUMN updated_at DATETIME"),
    (
        "voice_recordings",
        "updated_at",
        "ALTER TABLE voice_recordings ADD COLUMN updated_at DATETIME",
    ),
    ("note_media", "updated_at", "ALTER TABLE note_media ADD COLUMN updated_at DATETIME"),
    # tags: the pull cursor needs a timestamp on every synced entity. Legacy
    # databases only gained these when the uuid block below ran (i.e. they
    # predated sync); this converges every other shape. Same epoch default
    # that block uses, so existing rows stay visible to a first pull.
    (
        "tags",
        "created_at",
        "ALTER TABLE tags ADD COLUMN created_at DATETIME DEFAULT '1970-01-01 00:00:00'",
    ),
    (
        "tags",
        "updated_at",
        "ALTER TABLE tags ADD COLUMN updated_at DATETIME DEFAULT '1970-01-01 00:00:00'",
    ),
    # Denormalized word count for the stats aggregates and the calendar
    # projection (get_stats SUMs it instead of loading every body). NULL on
    # rows that predate the column — the backfill in _migrate_schema computes
    # them; NULL afterwards also marks out-of-band SQL writes until the next
    # boot heals them.
    ("entries", "word_count", "ALTER TABLE entries ADD COLUMN word_count INTEGER"),
    # Mobile-sync pull coverage for Calendar & Tasks + the desktop-computed
    # enrichment rows (Android plan Phase A, docs/plans/
    # 2026-12-04-android-plan.md §5): every synced entity needs (uuid,
    # updated_at) for the keyset pull. events/tasks declared both at birth
    # (plan D4), so these are skipped on every modern DB — they exist to
    # converge a database that created the tables before the columns.
    # entry_events/entry_prompts/entry_sentiments predate sync entirely.
    # NULL rows are backfilled by the uuid/updated_at passes in _migrate_schema.
    ("events", "uuid", "ALTER TABLE events ADD COLUMN uuid VARCHAR(36)"),
    ("events", "updated_at", "ALTER TABLE events ADD COLUMN updated_at DATETIME"),
    ("tasks", "uuid", "ALTER TABLE tasks ADD COLUMN uuid VARCHAR(36)"),
    ("tasks", "updated_at", "ALTER TABLE tasks ADD COLUMN updated_at DATETIME"),
    ("entry_events", "uuid", "ALTER TABLE entry_events ADD COLUMN uuid VARCHAR(36)"),
    (
        "entry_events",
        "updated_at",
        "ALTER TABLE entry_events ADD COLUMN updated_at DATETIME",
    ),
    ("entry_prompts", "uuid", "ALTER TABLE entry_prompts ADD COLUMN uuid VARCHAR(36)"),
    (
        "entry_prompts",
        "updated_at",
        "ALTER TABLE entry_prompts ADD COLUMN updated_at DATETIME",
    ),
    ("entry_sentiments", "uuid", "ALTER TABLE entry_sentiments ADD COLUMN uuid VARCHAR(36)"),
    (
        "entry_sentiments",
        "updated_at",
        "ALTER TABLE entry_sentiments ADD COLUMN updated_at DATETIME",
    ),
]

# Tables that get a hard-delete tombstone trigger (mobile sync FR-21). Maps
# table → the row-key column referenced as OLD.<col> in the trigger. Most
# tables have an ``id`` PK, but the junction tables are composite-keyed
# (entry_tags: entry_id+tag_id, note_tags: note_id+tag_id) — using OLD.id
# there made every DELETE on the table fail with "no such column: OLD.id",
# which took down tag removal, Empty Trash, and the retention sweep wherever
# the migration had run.
_TOMBSTONE_TABLES: dict[str, str] = {
    "media": "id",
    "voice_recordings": "id",
    "tags": "id",
    "entry_tags": "entry_id",
    "note_tags": "note_id",
    "note_media": "id",
    "entries": "id",
    "notes": "id",
    "note_folders": "id",
    # Phase A (Android plan): events/tasks are soft-delete tables, but the
    # purge endpoints (explicit purge + the daily trash sweep) hard-delete
    # them — same reason entries/notes/note_folders are listed. The three
    # enrichment tables only ever hard-delete (CASCADE on entry purge).
    "events": "id",
    "tasks": "id",
    "entry_events": "id",
    "entry_prompts": "id",
    "entry_sentiments": "id",
}

_INDEX_MIGRATIONS = [
    (
        "ix_events_window",
        "CREATE INDEX IF NOT EXISTS ix_events_window ON events (start_at, until)",
    ),
    (
        "ix_events_deleted",
        "CREATE INDEX IF NOT EXISTS ix_events_deleted ON events (is_deleted)",
    ),
    (
        "ix_tasks_parent",
        "CREATE INDEX IF NOT EXISTS ix_tasks_parent ON tasks (parent_id)",
    ),
    (
        "ix_tasks_status",
        "CREATE INDEX IF NOT EXISTS ix_tasks_status ON tasks (status)",
    ),
    (
        "ix_tasks_deleted",
        "CREATE INDEX IF NOT EXISTS ix_tasks_deleted ON tasks (is_deleted)",
    ),
    (
        "ix_tasks_due",
        "CREATE INDEX IF NOT EXISTS ix_tasks_due ON tasks (due_date)",
    ),
    (
        "ix_entries_uuid",
        "CREATE INDEX IF NOT EXISTS ix_entries_uuid ON entries (uuid)",
    ),
    (
        "ix_sync_devices_revoked",
        "CREATE INDEX IF NOT EXISTS ix_sync_devices_revoked ON sync_devices (revoked_at)",
    ),
    (
        "ix_sync_tombstones_deleted",
        "CREATE INDEX IF NOT EXISTS ix_sync_tombstones_deleted ON sync_tombstones (deleted_at)",
    ),
    (
        "ix_entries_deleted_date",
        "CREATE INDEX IF NOT EXISTS ix_entries_deleted_date ON entries (is_deleted, entry_date)",
    ),
    (
        "ix_entries_deleted_mood",
        "CREATE INDEX IF NOT EXISTS ix_entries_deleted_mood ON entries (is_deleted, mood)",
    ),
    (
        "ix_entry_tags_tag_id",
        "CREATE INDEX IF NOT EXISTS ix_entry_tags_tag_id ON entry_tags (tag_id)",
    ),
    # Entry events (Diarium weather import) — also model-declared.
    (
        "ix_entry_events_entry_id",
        "CREATE INDEX IF NOT EXISTS ix_entry_events_entry_id ON entry_events (entry_id)",
    ),
    # Notes (also model-declared; listed for parity with entries + idempotent safety).
    (
        "ix_notes_folder_pinned_updated",
        "CREATE INDEX IF NOT EXISTS ix_notes_folder_pinned_updated ON notes (is_deleted, folder_id, is_pinned, updated_at)",
    ),
    (
        "ix_notes_deleted_updated",
        "CREATE INDEX IF NOT EXISTS ix_notes_deleted_updated ON notes (is_deleted, updated_at)",
    ),
    ("ix_note_tags_tag_id", "CREATE INDEX IF NOT EXISTS ix_note_tags_tag_id ON note_tags (tag_id)"),
    (
        "ix_note_folders_deleted",
        "CREATE INDEX IF NOT EXISTS ix_note_folders_deleted ON note_folders (is_deleted)",
    ),
    # Missing foreign-key indexes (SQLite does not create them automatically).
    # Without these, deleting a parent row (entries/notes/media cascade) and the
    # per-parent lookups behind the media/timeline endpoints full-scan the child
    # table. Same names the models declare, so a fresh DB and a migrated legacy
    # DB converge on one shape.
    ("ix_media_entry_id", "CREATE INDEX IF NOT EXISTS ix_media_entry_id ON media (entry_id)"),
    (
        "ix_voice_recordings_entry_id",
        "CREATE INDEX IF NOT EXISTS ix_voice_recordings_entry_id ON voice_recordings (entry_id)",
    ),
    (
        "ix_voice_recordings_media_id",
        "CREATE INDEX IF NOT EXISTS ix_voice_recordings_media_id ON voice_recordings (media_id)",
    ),
    (
        "ix_video_notes_entry_id",
        "CREATE INDEX IF NOT EXISTS ix_video_notes_entry_id ON video_notes (entry_id)",
    ),
    (
        "ix_note_media_note_id",
        "CREATE INDEX IF NOT EXISTS ix_note_media_note_id ON note_media (note_id)",
    ),
    (
        "ix_note_pages_note_order",
        "CREATE INDEX IF NOT EXISTS ix_note_pages_note_order ON note_pages (note_id, sort_order)",
    ),
    (
        "ix_entry_prompts_entry_id",
        "CREATE INDEX IF NOT EXISTS ix_entry_prompts_entry_id ON entry_prompts (entry_id)",
    ),
    (
        "ix_backup_snapshots_config_id",
        "CREATE INDEX IF NOT EXISTS ix_backup_snapshots_config_id ON backup_snapshots (config_id)",
    ),
    # One row per source entry. Partial so the 1393 legacy rows imported before
    # identity tracking (external_id IS NULL) never collide with each other.
    (
        "ix_entries_external",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_entries_external "
        "ON entries (external_source, external_id) WHERE external_id IS NOT NULL",
    ),
    # Keyset-pull ordering (same names the models declare, so a fresh DB and a
    # migrated legacy DB converge on one shape): the incremental pull walks
    # (updated_at, tiebreaker) with LIMIT — without these, every pull page is a
    # scan+sort instead of an index walk. The tiebreakers match each table's
    # unique key: id where there is one, the (parent, tag) pair on the two
    # composite-keyed junctions.
    (
        "ix_entry_tags_updated",
        "CREATE INDEX IF NOT EXISTS ix_entry_tags_updated "
        "ON entry_tags (updated_at, entry_id, tag_id)",
    ),
    (
        "ix_note_tags_updated",
        "CREATE INDEX IF NOT EXISTS ix_note_tags_updated "
        "ON note_tags (updated_at, note_id, tag_id)",
    ),
    ("ix_media_updated", "CREATE INDEX IF NOT EXISTS ix_media_updated ON media (updated_at, id)"),
    (
        "ix_voice_recordings_updated",
        "CREATE INDEX IF NOT EXISTS ix_voice_recordings_updated "
        "ON voice_recordings (updated_at, id)",
    ),
    (
        "ix_note_media_updated",
        "CREATE INDEX IF NOT EXISTS ix_note_media_updated ON note_media (updated_at, id)",
    ),
    # Phase A (Android plan): keyset-pull ordering for the Calendar & Tasks
    # entities + enrichment mirrors (same names the models declare, so a
    # fresh DB and a migrated legacy DB converge on one shape).
    ("ix_events_updated", "CREATE INDEX IF NOT EXISTS ix_events_updated ON events (updated_at, id)"),
    ("ix_tasks_updated", "CREATE INDEX IF NOT EXISTS ix_tasks_updated ON tasks (updated_at, id)"),
    (
        "ix_entry_events_updated",
        "CREATE INDEX IF NOT EXISTS ix_entry_events_updated ON entry_events (updated_at, id)",
    ),
    (
        "ix_entry_prompts_updated",
        "CREATE INDEX IF NOT EXISTS ix_entry_prompts_updated ON entry_prompts (updated_at, id)",
    ),
    (
        "ix_entry_sentiments_updated",
        "CREATE INDEX IF NOT EXISTS ix_entry_sentiments_updated ON entry_sentiments (updated_at, id)",
    ),
    # Non-unique uuid lookups (entries pattern — the ALTER-added column on a
    # legacy DB carries no UNIQUE constraint).
    ("ix_events_uuid", "CREATE INDEX IF NOT EXISTS ix_events_uuid ON events (uuid)"),
    ("ix_tasks_uuid", "CREATE INDEX IF NOT EXISTS ix_tasks_uuid ON tasks (uuid)"),
]


async def _drop_removed_feature_tables(conn: Any) -> None:
    """Drop tables from removed or never-active features.

    Idempotent (``IF EXISTS``); child-first so inbound FKs don't block. Purges
    the data as part of removing these features. Safe to run on every boot.
    """
    for table in (
        # Email / Contacts / Tasks / Schedule / Google sync (recently removed)
        "email_attachments",
        "email_messages",
        "email_folders",
        "email_accounts",
        "spam_blocklist",
        "contact_group_members",
        "contact_groups",
        "contacts",
        # NOTE: the modern task tree (models/task.py) owns "tasks" — it must
        # NOT appear here. Only its pre-2026 legacy helper table is dropped.
        "task_lists",
        "schedule_events",
        "google_sync_account",
        # Older legacy tables — no ORM model, no active code path (verified unused)
        # "reminders": normally dropped by _migrate_reminders_to_events (which
        # migrates its data first); this is the safety net for a table whose
        # migration already ran on another data dir, or a partially-created one.
        "reminders",
        "alembic_version",
        "digests",
        "entry_revisions",
        "ocr_results",
        "plugin_hooks",
        "plugins",
    ):
        # f-string is safe by construction: `table` comes from the hardcoded
        # teardown list above, never from user input. Don't copy this pattern
        # for anything interpolated from data.
        await conn.execute(text(f"DROP TABLE IF EXISTS {table}"))


async def _migrate_reminders_to_events(conn: Any) -> None:
    """Convert active reminder rows into calendar events, then drop the table.

    Calendar & Tasks plan (docs/Calendar_Tasks_add_plan.md, D7):
    - one-shot reminders (``event_date`` set) → one-time events whose
      ``notify_at`` re-arms the desktop notification;
    - weekly recurring reminders → recurring events (``recurrence='weekly'``
      + ``weekdays``), anchored at the next upcoming listed weekday;
    - deactivated reminders are dropped (they were already invisible).
    Idempotent: skipped whenever the ``reminders`` table is absent.
    """
    tables = {
        row[0]
        for row in (await conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))).fetchall()
    }
    if "reminders" not in tables:
        return

    rows = (
        await conn.execute(
            text(
                "SELECT title, message, reminder_time, days_of_week, event_date, is_active "
                "FROM reminders"
            )
        )
    ).fetchall()

    def _parse_time(value: Any) -> time:
        # Raw-text queries bypass SQLAlchemy's Time type: SQLite hands back
        # "HH:MM:SS" / "HH:MM:SS.SSSSSS" strings (or a time on fresh binds).
        if isinstance(value, time):
            return value
        parts = str(value).split(":")
        return time(int(parts[0]), int(parts[1]))

    migrated = 0
    for row in rows:
        if not row.is_active:
            continue  # deactivated reminders are dropped, not migrated (plan D7)
        t = _parse_time(row.reminder_time)
        if row.event_date is not None:
            start = datetime.combine(
                date.fromisoformat(str(row.event_date)[:10]), t
            )
            recurrence = None
            weekdays = None
            notify_at = start
        else:
            # Anchor the weekly series at its next upcoming listed weekday so
            # the calendar opens on a sensible first occurrence.
            days = {int(d) for d in str(row.days_of_week).split(",") if d.strip().isdigit()}
            days = {d for d in days if 0 <= d <= 6} or set(range(7))
            today = date.today()
            anchor = next(
                today + timedelta(days=off)
                for off in range(8)
                if (today + timedelta(days=off)).weekday() in days
            )
            start = datetime.combine(anchor, t)
            recurrence = "weekly"
            weekdays = ",".join(str(d) for d in sorted(days))
            notify_at = None  # v1: one-shot notifications only
        await conn.execute(
            text(
                "INSERT INTO events (uuid, title, description, start_at, end_at, all_day,"
                " color, recurrence, interval, weekdays, until, notify_at, is_deleted,"
                " created_at, updated_at)"
                " VALUES (:uuid, :title, :description, :start_at, NULL, 0, NULL,"
                " :recurrence, 1, :weekdays, NULL, :notify_at, 0, :now, :now)"
            ),
            {
                "uuid": uuid.uuid4().hex,
                "title": row.title,
                "description": row.message,
                "start_at": start.strftime("%Y-%m-%d %H:%M:%S.%f"),
                "recurrence": recurrence,
                "weekdays": weekdays,
                "notify_at": (
                    notify_at.strftime("%Y-%m-%d %H:%M:%S.%f") if notify_at else None
                ),
                "now": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f"),
            },
        )
        migrated += 1

    await conn.execute(text("DROP TABLE reminders"))
    logger.info(
        "Migrated %d active reminder(s) into events; reminders table dropped", migrated
    )


async def _create_sync_tombstone_triggers(conn: Any) -> None:
    """(Re)create the hard-delete tombstone triggers over ``_TOMBSTONE_TABLES``.

    Idempotent — DROP + CREATE per call, so every boot re-heals the trigger
    bodies on existing databases (a pre-fix database carries an ``OLD.id``
    trigger on the composite-key junction tables, which made any DELETE on
    them fail).
    """
    for table, key_col in _TOMBSTONE_TABLES.items():
        await conn.execute(text(f"DROP TRIGGER IF EXISTS sync_tombstone_{table}"))  # noqa: S608
        await conn.execute(
            text(
                f"""
                CREATE TRIGGER sync_tombstone_{table}
                AFTER DELETE ON {table}
                BEGIN
                    INSERT OR REPLACE INTO sync_tombstones (entity, entity_id, uuid)
                    VALUES ('{table}', OLD.{key_col}, OLD.uuid);
                END
            """  # noqa: S608
            )
        )


async def _create_note_tags_touch_trigger(conn: Any) -> None:
    """Stamp ``note_tags.updated_at`` on insert (idempotent DROP + CREATE).

    The junction's ORM mapping lives in ``models/note.py``, which cannot
    declare the migration-added column — so this trigger is the one write
    path that keeps newly linked note-tags visible to the mobile-sync
    incremental pull: a NULL ``updated_at`` never matches the keyset cursor,
    which would silently strand the row phone-side. Junction rows are
    insert/delete only (tags re-derive wholesale from the body), so there is
    no UPDATE half to cover.
    """
    await conn.execute(text("DROP TRIGGER IF EXISTS note_tags_touch_updated_at"))  # noqa: S608
    await conn.execute(
        text(
            """
            CREATE TRIGGER note_tags_touch_updated_at
            AFTER INSERT ON note_tags
            BEGIN
                UPDATE note_tags SET updated_at = CURRENT_TIMESTAMP
                WHERE note_id = NEW.note_id AND tag_id = NEW.tag_id;
            END
            """  # noqa: S608
        )
    )


async def _backfill_entry_word_counts(conn: Any) -> None:
    """Compute ``entries.word_count`` for rows where it is still NULL.

    Runs on every boot but only touches NULL rows (new writes always set it),
    so a healed database costs one zero-match scan. NULL means the row
    predates the column or was written by out-of-band SQL — either way the
    count is derived from the stored body with the exact whitespace-run
    definition the services use (imported lazily to avoid the import cycle:
    ``entry_service`` → models → this module). Encrypted entries count 0,
    matching every read path that reports them.
    """
    from app.services.entry_service import _word_count

    rows = (
        await conn.execute(
            text("SELECT id, body, is_encrypted FROM entries WHERE word_count IS NULL")  # noqa: S608
        )
    ).fetchall()
    for row in rows:
        await conn.execute(
            text("UPDATE entries SET word_count = :wc WHERE id = :id"),
            {
                "wc": 0 if row.is_encrypted else _word_count(row.body),
                "id": row.id,
            },
        )
    if rows:
        logger.info("Backfilled entries.word_count for %d row(s).", len(rows))


async def _migrate_schema(conn: Any) -> None:
    """Add missing columns and indexes to existing tables (idempotent).

    This is the **canonical** desktop/lightweight migration path: LifeLogr runs
    on SQLite in embedded (Tauri sidecar) mode where a single-process startup
    must self-heal its schema without an external tool. Add new columns here as
    ``(table, column, ALTER)`` tuples and new indexes to ``_INDEX_MIGRATIONS``;
    both lists are idempotent (skipped if the object already exists). A full
    Alembic setup was removed to avoid drift between two competing systems.
    """
    for table, column, sql in _COLUMN_MIGRATIONS:
        existing = {
            row[1] for row in (await conn.execute(text(f"PRAGMA table_info({table})"))).fetchall()
        }
        if column not in existing:
            logger.info("Adding column %s.%s ...", table, column)
            await conn.execute(text(sql))

    # entries.template_id (FK -> templates.id). Handled outside
    # _COLUMN_MIGRATIONS so the one-time content-match backfill runs atomically
    # with the column's first creation — and never again on later startups.
    entries_cols = {
        row[1] for row in (await conn.execute(text("PRAGMA table_info(entries)"))).fetchall()
    }
    if "template_id" not in entries_cols:
        logger.info("Adding column entries.template_id ...")
        await conn.execute(text("ALTER TABLE entries ADD COLUMN template_id INTEGER NULL"))
        await _backfill_entry_templates(conn)

    # Reminders module removal (Calendar & Tasks plan T1.5): active reminder
    # rows become `events` (one-shot → one-time events, weekly recurring →
    # recurring events), then the table drops. No-op on fresh DBs that never
    # had the reminders table.
    await _migrate_reminders_to_events(conn)

    # Sync identity (mobile sync, docs/plans/sync-protocol.md §2): uuid on
    # every synced table + timestamps on tags (the pull cursor needs them;
    # tags never had either). The column may already exist via create_all
    # (the models declare it) — so the NULL backfill runs on EVERY boot:
    # it's one indexed UPDATE per table with no NULLs to touch.
    uuid_missing_tables = []
    for table in (
        "entries",
        "tags",
        "entry_tags",
        "note_folders",
        "notes",
        "note_pages",
        "note_tags",
        "note_media",
        "media",
        "voice_recordings",
        "templates",
        # Phase A (Android plan): Calendar & Tasks + enrichment mirrors. The
        # columns normally arrive via _COLUMN_MIGRATIONS above (or the models
        # at create_all) — this loop is the every-boot NULL backfill that
        # keeps rows written by out-of-band SQL visible to the pull.
        "events",
        "tasks",
        "entry_events",
        "entry_prompts",
        "entry_sentiments",
    ):
        cols = {
            row[1]
            for row in (await conn.execute(text(f"PRAGMA table_info({table})"))).fetchall()
        }
        if "uuid" not in cols:
            uuid_missing_tables.append(table)
        else:
            await conn.execute(
                text(f"UPDATE {table} SET uuid = lower(hex(randomblob(16))) WHERE uuid IS NULL")  # noqa: S608
            )
    if uuid_missing_tables:
        logger.info("Adding sync uuid columns to %s ...", uuid_missing_tables)
        for table in uuid_missing_tables:
            await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN uuid VARCHAR(36)"))  # noqa: S608
            await conn.execute(
                text(f"UPDATE {table} SET uuid = lower(hex(randomblob(16))) WHERE uuid IS NULL")  # noqa: S608
            )
        await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_entries_uuid ON entries(uuid)"))
        # tags: the sync cursor needs updated_at; created_at for parity.
        tags_cols = {
            row[1] for row in (await conn.execute(text("PRAGMA table_info(tags)"))).fetchall()
        }
        if "updated_at" not in tags_cols:
            await conn.execute(
                text("ALTER TABLE tags ADD COLUMN created_at DATETIME DEFAULT '1970-01-01 00:00:00'")
            )
            await conn.execute(
                text("ALTER TABLE tags ADD COLUMN updated_at DATETIME DEFAULT '1970-01-01 00:00:00'")
            )

    # Sync-pull cursor backfill: fill updated_at for rows that predate the
    # column — created_at where the table has one, epoch for the two junction
    # tables (they have no created_at; the first pull's empty cursor still
    # sweeps them). Runs on EVERY boot: after the first run there are no NULLs
    # to touch (one no-op UPDATE per table, same shape as the uuid backfill
    # above), and it heals rows written by out-of-band SQL since.
    for table, backfill in (
        ("media", "created_at"),
        ("voice_recordings", "created_at"),
        ("note_media", "created_at"),
        ("entry_tags", "'1970-01-01 00:00:00'"),
        ("note_tags", "'1970-01-01 00:00:00'"),
        # Phase A (Android plan): created_at where the table has one; the
        # created_at-less entry_events gets the epoch (junction pattern).
        ("events", "created_at"),
        ("tasks", "created_at"),
        ("entry_events", "'1970-01-01 00:00:00'"),
        ("entry_prompts", "created_at"),
        ("entry_sentiments", "created_at"),
    ):
        # f-string is safe by construction: `table`/`backfill` come from the
        # hardcoded list above, never from user input.
        await conn.execute(
            text(f"UPDATE {table} SET updated_at = {backfill} WHERE updated_at IS NULL")  # noqa: S608
        )

    # entries.word_count backfill: NULL-keyed so it is idempotent on every
    # boot — after the first run the SELECT matches zero rows. Computed with
    # the same whitespace-run counter the services maintain (imported lazily:
    # entry_service pulls the model/service graph, which cycles back here).
    await _backfill_entry_word_counts(conn)

    # note_tags' touch trigger (see _create_note_tags_touch_trigger): the
    # junction's ORM mapping lives in models/note.py, which does not declare
    # updated_at, so the DB-level trigger is what keeps new rows visible to
    # the incremental pull.
    await _create_note_tags_touch_trigger(conn)

    # Hard-delete tombstone triggers (mobile sync FR-21): the tables with no
    # soft delete record their deletes so the phone's pull picks them up.
    # Idempotent: DROP+CREATE per run. Also covers purge endpoints (they go
    # through these tables' DELETEs); entry/note purge deletes those parents,
    # cascading to media/recordings → triggers fire for the attachments.
    await _create_sync_tombstone_triggers(conn)

    # Ensure performance indexes exist
    existing_indexes = {
        row[1]
        for row in (
            await conn.execute(text("SELECT type, name FROM sqlite_master WHERE type='index'"))
        ).fetchall()
    }
    for idx_name, sql in _INDEX_MIGRATIONS:
        if idx_name not in existing_indexes:
            logger.info("Creating index %s ...", idx_name)
            await conn.execute(text(sql))

    await _stamp_schema_version(conn)


# Bumped whenever a new column/index migration is added to _COLUMN_MIGRATIONS /
# _INDEX_MIGRATIONS. Stamped into ``_schema_meta`` only after a completed
# migration run, so a partial/crashed run stays detectable on the next startup
# (the previous, lower stamp remains; the idempotent migrations then re-run and
# heal). NOTE: ``PRAGMA user_version`` is reserved for FTS-index rebuild tracking.
# v8: Calendar & Tasks + enrichment tables join the mobile-sync pull set —
# uuid/updated_at columns, keyset indexes, tombstone triggers (Android plan
# Phase A).
_SCHEMA_VERSION = 8


async def _stamp_schema_version(conn: Any) -> None:
    """Record that the schema migration run reached the current version.

    Uses a small ``_schema_meta`` key/value table. Also appends a short auditable
    log of completed runs (capped to the last 10) so recoverability is visible.
    """
    import json
    from datetime import datetime, timezone

    await conn.execute(
        text("CREATE TABLE IF NOT EXISTS _schema_meta (key TEXT PRIMARY KEY, value TEXT)")
    )
    prev = (
        await conn.execute(text("SELECT value FROM _schema_meta WHERE key='schema_version'"))
    ).scalar()
    prev_int = int(prev) if prev and str(prev).isdigit() else 0
    await conn.execute(
        text(
            "INSERT INTO _schema_meta(key, value) VALUES('schema_version', :v) "
            "ON CONFLICT(key) DO UPDATE SET value = :v"
        ),
        {"v": str(_SCHEMA_VERSION)},
    )
    log_row = (
        await conn.execute(text("SELECT value FROM _schema_meta WHERE key='migration_log'"))
    ).scalar()
    try:
        runs = json.loads(log_row) if log_row else []
    except (ValueError, TypeError):
        runs = []
    runs.append(
        {
            "from": prev_int,
            "to": _SCHEMA_VERSION,
            "at": datetime.now(timezone.utc).isoformat(),
        }
    )
    runs = runs[-10:]
    await conn.execute(
        text(
            "INSERT INTO _schema_meta(key, value) VALUES('migration_log', :v) "
            "ON CONFLICT(key) DO UPDATE SET value = :v"
        ),
        {"v": json.dumps(runs)},
    )
    logger.info("Schema migrations complete: version %d (was %d)", _SCHEMA_VERSION, prev_int)


async def _backfill_entry_templates(conn: Any) -> None:
    """One-time best-effort link of existing entries to a template.

    Assigns ``template_id`` to entries whose body starts with a template's body
    — the signature of "created from this template". Runs only when
    ``entries.template_id`` is first added. Longest template bodies are tried
    first so a specific template wins over a shorter/prefix one; template
    bodies shorter than 15 chars are ignored to avoid matching everything.
    """
    min_body = 15
    templates = (await conn.execute(text("SELECT id, body FROM templates"))).fetchall()
    candidates = [(row[0], row[1]) for row in templates if len((row[1] or "").strip()) >= min_body]
    candidates.sort(key=lambda item: len(item[1]), reverse=True)  # most specific first
    if not candidates:
        return

    rows = (await conn.execute(text("SELECT id, body FROM entries"))).fetchall()
    for entry_id, body in rows:
        if not body:
            continue
        for template_id, template_body in candidates:
            if body.startswith(template_body):
                await conn.execute(
                    text("UPDATE entries SET template_id = :tid WHERE id = :eid"),
                    {"tid": template_id, "eid": entry_id},
                )
                break
    logger.info("Backfilled entries.template_id by content match.")


# Bump to force a one-time rebuild of the FTS5 index on every existing database
# (tracked via ``PRAGMA user_version``). Needed because the FTS5 ``'delete'``
# sync command requires the supplied column values to *exactly* match the row in
# the index — once the index drifts out of sync with ``entries`` (a historical
# issue), every ``UPDATE entries`` (soft-delete, edits, AI enrichment) fails with
# "SQL logic error". A clean rebuild re-aligns the index so the sync triggers
# keep it consistent from then on.
_FTS_REBUILD_VERSION = 2

# The same rebuild contract for ``notes_fts``. ``PRAGMA user_version`` is a
# single integer already owned by the entries index, so the notes index and the
# (shared) trigger contract are tracked in the ``_schema_meta`` key/value table
# instead — same semantics, different storage.
_NOTES_FTS_REBUILD_VERSION = 1
_FTS_TRIGGER_VERSION = 1

_FTS_VERSION_KEY_NOTES = "fts_notes_version"
_FTS_VERSION_KEY_TRIGGERS = "fts_trigger_version"


async def _fts_stamp_get(conn: Any, key: str | None) -> int:
    """Read an FTS contract version stamp. ``key=None`` → ``PRAGMA user_version``."""
    if key is None:
        return int((await conn.execute(text("PRAGMA user_version"))).scalar() or 0)
    # _schema_meta is created by _stamp_schema_version during migrations, but
    # _setup_fts can run against a DB that hasn't migrated yet — treat a missing
    # table as "no stamp" rather than raising.
    has_meta = (
        await conn.execute(
            text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='_schema_meta'")
        )
    ).scalar()
    if not has_meta:
        return 0
    value = (
        await conn.execute(text("SELECT value FROM _schema_meta WHERE key = :k"), {"k": key})
    ).scalar()
    return int(value) if value and str(value).isdigit() else 0


async def _fts_stamp_set(conn: Any, key: str | None, value: int) -> None:
    """Persist an FTS contract version stamp (only after the work completed)."""
    if key is None:
        await conn.execute(text(f"PRAGMA user_version = {int(value)}"))
        return
    await conn.execute(
        text("CREATE TABLE IF NOT EXISTS _schema_meta (key TEXT PRIMARY KEY, value TEXT)")
    )
    await conn.execute(
        text(
            "INSERT INTO _schema_meta(key, value) VALUES(:k, :v) "
            "ON CONFLICT(key) DO UPDATE SET value = :v"
        ),
        {"k": key, "v": str(int(value))},
    )


async def _setup_fts_table(
    conn: Any, base: str, *, index_version: int, version_key: str | None
) -> bool:
    """Create/heal the ``<base>_fts`` index. True iff the virtual table is usable.

    Two escalation levels, both version-gated so the expensive work happens once
    per contract change rather than on every boot:

    * recorded index version behind (or table missing) → full drop + repopulate;
    * otherwise compare the indexed rowid set with the live indexable id set
      (ids only — cheap even for a large journal) and repopulate on any
      difference. A pure ``COUNT(*)`` comparison misses the case where a stale
      row was removed and a new one added between boots, which is exactly the
      drift a crash-interrupted trigger leaves behind.
    """
    fts = f"{base}_fts"
    exists = (
        await conn.execute(
            text("SELECT name FROM sqlite_master WHERE type='table' AND name=:n"), {"n": fts}
        )
    ).scalar()
    stamp = await _fts_stamp_get(conn, version_key)

    if not exists or stamp < index_version:
        if exists:
            logger.info(
                "Forcing %s rebuild (index version %d < %d) to heal index drift...",
                fts,
                stamp,
                index_version,
            )
        else:
            logger.info("Creating %s index and populating...", fts)
        # Drop sync triggers + table so repopulation starts clean. Resetting the
        # trigger stamp makes the install step below re-create them even though
        # the trigger *contract* itself hasn't changed — otherwise a rebuild
        # (e.g. a future index-version bump) would leave the table unguarded.
        for name in fts_trigger_names(base):
            await conn.execute(text(f"DROP TRIGGER IF EXISTS {name}"))
        await conn.execute(text(f"DROP TABLE IF EXISTS {fts}"))
        await conn.execute(text(f"CREATE VIRTUAL TABLE {fts} USING fts5(title, body)"))
        await conn.execute(text(fts_populate_sql(base)))
        await _fts_stamp_set(conn, version_key, index_version)
        await _fts_stamp_set(conn, _FTS_VERSION_KEY_TRIGGERS, 0)
        return True

    try:
        base_ids = {
            row[0]
            for row in (
                await conn.execute(
                    text(f"SELECT id FROM {base} WHERE is_deleted = 0 AND is_encrypted = 0")
                )
            ).fetchall()
        }
        fts_ids = {
            row[0] for row in (await conn.execute(text(f"SELECT rowid FROM {fts}"))).fetchall()
        }
        if base_ids != fts_ids:
            logger.info(
                "%s drifted (%d indexed / %d live ids), repopulating...",
                fts,
                len(fts_ids),
                len(base_ids),
            )
            await conn.execute(text(f"DELETE FROM {fts}"))
            await conn.execute(text(fts_populate_sql(base)))
    except Exception:
        logger.warning("%s corrupt, rebuilding...", fts, exc_info=True)
        for name in fts_trigger_names(base):
            await conn.execute(text(f"DROP TRIGGER IF EXISTS {name}"))
        await conn.execute(text(f"DROP TABLE IF EXISTS {fts}"))
        await conn.execute(text(f"CREATE VIRTUAL TABLE {fts} USING fts5(title, body)"))
        await conn.execute(text(fts_populate_sql(base)))
        await _fts_stamp_set(conn, version_key, index_version)
        await _fts_stamp_set(conn, _FTS_VERSION_KEY_TRIGGERS, 0)
    return True


async def _install_fts_triggers(conn: Any, base: str) -> bool:
    """(Re)install the sync triggers for ``base``. True iff all were created."""
    fts = f"{base}_fts"
    try:
        exists = (
            await conn.execute(
                text("SELECT name FROM sqlite_master WHERE type='table' AND name=:n"), {"n": fts}
            )
        ).scalar()
        if not exists:
            return False
        for name in fts_trigger_names(base):
            await conn.execute(text(f"DROP TRIGGER IF EXISTS {name}"))
        for ddl in fts_trigger_ddl(base):
            await conn.execute(text(ddl))
        return True
    except Exception:
        logger.warning("Could not install %s FTS sync triggers", base, exc_info=True)
        return False


async def _setup_fts() -> None:
    """Create the FTS5 indexes, heal drift, and install their sync triggers.

    The DDL lives in :mod:`app.core.fts` so the test fixtures build identical
    triggers. Trigger recreation is gated on ``_FTS_TRIGGER_VERSION``: dropping
    and re-creating all 14 triggers on *every* process start let a concurrently
    starting desktop sidecar and web server race — one dropped a trigger while
    the other was writing, silently desyncing the index. With the stamp, the
    DROP/CREATE runs once per trigger-contract change.
    """
    tables: list[tuple[str, str | None, int]] = [
        ("entries", None, _FTS_REBUILD_VERSION),
        ("notes", _FTS_VERSION_KEY_NOTES, _NOTES_FTS_REBUILD_VERSION),
    ]

    # Isolated per table so a failure in one index can never break the other.
    usable: list[str] = []
    for base, key, version in tables:
        try:
            async with engine.begin() as conn:
                if await _setup_fts_table(conn, base, index_version=version, version_key=key):
                    usable.append(base)
        except Exception:
            logger.warning("%s FTS5 setup failed — search unavailable", base, exc_info=True)

    if not usable:
        logger.warning("FTS5 setup failed — full-text search unavailable")
        return

    try:
        async with engine.begin() as conn:
            if (await _fts_stamp_get(conn, _FTS_VERSION_KEY_TRIGGERS)) >= _FTS_TRIGGER_VERSION:
                return
            installed_all = True
            for base in usable:
                if not await _install_fts_triggers(conn, base):
                    installed_all = False
            # Stamp only a complete install so a partial run retries next boot.
            if installed_all:
                await _fts_stamp_set(conn, _FTS_VERSION_KEY_TRIGGERS, _FTS_TRIGGER_VERSION)
                logger.info(
                    "FTS sync triggers installed (trigger version %d)", _FTS_TRIGGER_VERSION
                )
    except Exception:
        logger.warning(
            "FTS5 trigger setup failed — index may go stale until next boot", exc_info=True
        )


async def rebuild_search_index() -> dict[str, int]:
    """Repopulate the ``entries_fts`` / ``notes_fts`` indexes from base tables.

    Lightweight drift repair used by the startup integrity check (self-heal)
    and the Diagnostics "Rebuild search index" action: clears and re-inserts
    the indexable rows, leaving the FTS virtual tables and their triggers in
    place. Tables that don't yet exist are skipped (count 0). Idempotent.

    Uses the module ``async_session`` (not ``engine`` directly) so tests that
    repoint it at a temp DB are followed.
    """
    counts: dict[str, int] = {}
    async with async_session() as session:
        for fts, base in (("entries_fts", "entries"), ("notes_fts", "notes")):
            exists = (
                await session.execute(
                    text("SELECT 1 FROM sqlite_master WHERE type='table' AND name=:n"), {"n": fts}
                )
            ).scalar()
            if not exists:
                counts[base] = 0
                continue
            try:
                await session.execute(text(f"DELETE FROM {fts}"))
                await session.execute(
                    text(f"""
                        INSERT INTO {fts}(rowid, title, body)
                        SELECT {base}.id, COALESCE({base}.title, ''), {base}.body
                        FROM {base}
                        WHERE {base}.is_deleted = 0 AND {base}.is_encrypted = 0
                    """)
                )
                counts[base] = int(
                    (await session.execute(text(f"SELECT COUNT(*) FROM {fts}"))).scalar() or 0
                )
            except Exception:
                # Corrupt FTS table — full DROP+CREATE recovery happens at next
                # boot via _setup_fts; here we roll back so the *other* index can
                # still rebuild, and skip this one.
                await session.rollback()
                logger.warning(
                    "%s rebuild failed (may be corrupt); will recover on next boot",
                    fts,
                    exc_info=True,
                )
                counts[base] = 0
        await session.commit()
    logger.info("Search index rebuilt: %s", counts)
    return counts


async def _seed_builtin_templates() -> None:
    from sqlalchemy import select

    from app.models.template import Template

    async with async_session() as session:
        # Use lightweight COUNT instead of loading ORM objects
        count = (
            await session.execute(
                select(func.count()).select_from(Template).where(Template.is_builtin.is_(True))
            )
        ).scalar() or 0
        if count > 0:
            return  # already seeded

        logger.info("Seeding built-in templates...")
        builtins = [
            Template(
                name="Daily Reflection",
                body="## How I'm feeling\n\n\n## What I did today\n\n\n## Grateful for\n\n",
                is_builtin=True,
            ),
            Template(
                name="Gratitude Journal",
                body="## Three things I'm grateful for\n\n1. \n2. \n3. \n\n## Why\n\n",
                is_builtin=True,
            ),
            Template(
                name="Travel Log",
                body="## Location\n\n\n## Highlights\n\n\n## Photos & Memories\n\n",
                is_builtin=True,
            ),
            Template(
                name="Weekly Review",
                body="## Wins this week\n\n\n## Challenges\n\n\n## Goals for next week\n\n",
                is_builtin=True,
            ),
        ]
        session.add_all(builtins)
        await session.commit()
