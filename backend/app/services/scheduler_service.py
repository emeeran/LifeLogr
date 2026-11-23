"""Automated backup scheduling with APScheduler and cloud provider support."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import tarfile
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any, TypedDict, cast

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.cron import last_scheduled_occurrence as _last_scheduled_occurrence
from app.core.jobs import ProgressReporter, jobs

logger = logging.getLogger(__name__)

# Global scheduler instance
_scheduler: Any = None


class ScheduleEntry(TypedDict, total=False):
    """Persisted active backup schedule, round-tripped through JSON on disk.

    ``cron`` is always present; then either ``config_id`` (cloud mode) or
    ``backup_path`` + ``retention`` (local mode). ``last_run`` is optional.
    """

    cron: str
    config_id: int
    backup_path: str
    retention: int
    last_run: str


# ── Schedule persistence (DB-backed; source of truth) ────────────────────
# The active schedule lives as a singleton row (id=1) in ``backup_schedule``.
# APScheduler's default job store is in-memory, so the ``auto_backup`` job
# vanishes on every process exit; ``_restore_backup_schedule`` re-registers it
# from the DB on startup.
#
# The DB survives app restarts, data-dir relocations and reinstalls. The
# earlier JSON-only store (``.backup-schedule.json``) did not — it was silently
# lost on such events, stopping daily backups with no fallback. That file is now
# only a one-time legacy input, migrated into the DB on the first post-upgrade
# boot (see ``_restore_backup_schedule``).

_SCHEDULE_ID = 1  # the single active-schedule row


@dataclass(slots=True)
class ActiveSchedule:
    """Snapshot of the active schedule row (plain data; safe off the session)."""

    cron: str
    config_id: int | None
    backup_path: str | None
    retention: int
    last_run_at: datetime | None


def _schedule_store_path() -> Path:
    """Path to the *legacy* on-disk schedule (migration input only)."""
    from app.core.config import settings

    return Path(settings.DATA_DIR) / ".backup-schedule.json"


def _load_legacy_schedule() -> ScheduleEntry | None:
    """Read the legacy on-disk schedule, or None if absent/unreadable.

    Used only by the one-time migration in ``_restore_backup_schedule``.
    """
    path = _schedule_store_path()
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text())
        # JSON structure isn't statically verifiable; trust the on-disk shape
        # (written by the legacy code path with a ScheduleEntry).
        return cast(ScheduleEntry, data) if isinstance(data, dict) else None
    except Exception:
        logger.warning("Failed to read legacy backup schedule", exc_info=True)
        return None


def _clear_legacy_schedule() -> None:
    """Remove the legacy on-disk schedule (best-effort)."""
    try:
        _schedule_store_path().unlink(missing_ok=True)
    except Exception:
        logger.warning("Failed to clear legacy backup schedule", exc_info=True)


async def _save_schedule(entry: ScheduleEntry) -> None:
    """Upsert the singleton active-schedule row (source of truth).

    ``last_run_at`` is intentionally not written here, so re-saving a schedule
    preserves the existing run history.
    """
    from sqlalchemy import select

    from app.core.database import async_session
    from app.models.backup import BackupSchedule

    async with async_session() as session:
        row = (
            await session.execute(select(BackupSchedule).where(BackupSchedule.id == _SCHEDULE_ID))
        ).scalar_one_or_none()
        if row is None:
            row = BackupSchedule(id=_SCHEDULE_ID, cron=entry["cron"])
            session.add(row)
        row.cron = entry["cron"]
        row.config_id = entry.get("config_id")
        row.backup_path = entry.get("backup_path")
        row.retention = int(entry.get("retention", 10) or 10)
        await session.commit()


async def _get_active_schedule() -> ActiveSchedule | None:
    """Return the active schedule as a plain record (read while the session is open)."""
    from sqlalchemy import select

    from app.core.database import async_session
    from app.models.backup import BackupSchedule

    async with async_session() as session:
        row = (
            await session.execute(select(BackupSchedule).where(BackupSchedule.id == _SCHEDULE_ID))
        ).scalar_one_or_none()
        if row is None:
            return None
        return ActiveSchedule(
            cron=row.cron,
            config_id=row.config_id,
            backup_path=row.backup_path,
            retention=row.retention,
            last_run_at=row.last_run_at,
        )


async def _delete_schedule() -> None:
    """Remove the active-schedule row (called on unschedule)."""
    from sqlalchemy import delete

    from app.core.database import async_session
    from app.models.backup import BackupSchedule

    async with async_session() as session:
        await session.execute(delete(BackupSchedule).where(BackupSchedule.id == _SCHEDULE_ID))
        await session.commit()


async def _mark_backup_run() -> None:
    """Stamp the active schedule with the time of the last successful run.

    The startup catch-up sweep uses this to tell a missed backup from one that
    already ran today.
    """
    from sqlalchemy import select

    from app.core.database import async_session
    from app.models.backup import BackupSchedule

    async with async_session() as session:
        row = (
            await session.execute(select(BackupSchedule).where(BackupSchedule.id == _SCHEDULE_ID))
        ).scalar_one_or_none()
        if row is not None:
            row.last_run_at = datetime.now(timezone.utc)
            await session.commit()


async def _set_config_schedule_cron(config_id: int, cron: str) -> None:
    """Keep ``backup_config.schedule_cron`` in sync for a cloud schedule.

    The DB ``backup_schedule`` row is the scheduler's source of truth; this only
    mirrors the cron onto the config row so the legacy column isn't misleading.
    """
    from sqlalchemy import select

    from app.core.database import async_session
    from app.models.backup import BackupConfig

    async with async_session() as session:
        cfg = (
            await session.execute(select(BackupConfig).where(BackupConfig.id == config_id))
        ).scalar_one_or_none()
        if cfg is not None:
            cfg.schedule_cron = cron
            await session.commit()


async def _clear_config_schedule_cron() -> None:
    """Clear ``schedule_cron`` on every config (the active schedule was removed)."""
    from sqlalchemy import select

    from app.core.database import async_session
    from app.models.backup import BackupConfig

    async with async_session() as session:
        configs = (
            (
                await session.execute(
                    select(BackupConfig).where(BackupConfig.schedule_cron.isnot(None))
                )
            )
            .scalars()
            .all()
        )
        if not configs:
            return
        for cfg in configs:
            cfg.schedule_cron = None
        await session.commit()


class SchedulerService:
    """Manages automated backup scheduling."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    @staticmethod
    def get_scheduler() -> Any:
        global _scheduler
        if _scheduler is None:
            from apscheduler.schedulers.asyncio import AsyncIOScheduler

            _scheduler = AsyncIOScheduler()
        return _scheduler

    @staticmethod
    def _cron_trigger(cron_expr: str) -> Any:
        """Build an APScheduler CronTrigger from a 5-field cron expression."""
        parts = cron_expr.split()
        if len(parts) != 5:
            raise ValueError(f"Invalid cron expression: {cron_expr}")
        from apscheduler.triggers.cron import CronTrigger

        return CronTrigger(
            minute=parts[0],
            hour=parts[1],
            day=parts[2],
            month=parts[3],
            day_of_week=parts[4],
        )

    @staticmethod
    def _register_backup_job(
        trigger: Any,
        *,
        backup_path: str | None = None,
        retention: int = 10,
        config_id: int | None = None,
    ) -> None:
        """(Re)create the single ``auto_backup`` job for *trigger*.

        ``coalesce`` collapses missed fires into one, and ``misfire_grace_time``
        lets a slightly-late fire still run instead of being dropped.
        """
        sched = SchedulerService.get_scheduler()
        if sched.get_job("auto_backup"):
            sched.remove_job("auto_backup")
        if config_id is not None:
            sched.add_job(
                _run_cloud_backup,
                trigger=trigger,
                id="auto_backup",
                kwargs={"config_id": config_id},
                replace_existing=True,
                coalesce=True,
                misfire_grace_time=3600,
                max_instances=1,
            )
        else:
            if not backup_path:
                raise ValueError("backup_path is required when config_id is not provided")
            sched.add_job(
                _run_backup,
                trigger=trigger,
                id="auto_backup",
                kwargs={"backup_path": backup_path, "retention": retention},
                replace_existing=True,
                coalesce=True,
                misfire_grace_time=3600,
                max_instances=1,
            )

    @staticmethod
    async def start() -> None:
        """Start the global scheduler and (re)sync reminder/backup jobs."""
        sched = SchedulerService.get_scheduler()
        if not sched.running:
            sched.start()
            logger.info("Backup scheduler started")
        # (Re)register every active reminder so they fire after a restart.
        await SchedulerService.sync_reminders()
        # Re-register the persisted backup schedule (lost on restart because
        # APScheduler's job store is in-memory).
        await SchedulerService._restore_backup_schedule()
        # Daily DB maintenance (incremental vacuum) keeps the SQLite file compact.
        await SchedulerService.register_db_maintenance()
        # Daily trash sweep: permanently purge entries past their retention window.
        await SchedulerService.register_trash_purge()
        # Daily staging sweep: crash/SIGKILL mid-export otherwise orphans
        # DB+media-sized files under DATA_DIR/tmp (and tmp*.tar.gz beside it)
        # forever.
        await SchedulerService.register_tmp_sweep()
        # Weekly full integrity_check: boot only runs quick_check (LW-4.1), so
        # the exhaustive scan lives here (corruption alerts and heals at the
        # next boot — see _run_full_integrity_check).
        await SchedulerService.register_weekly_integrity_check()
        # Run a missed backup shortly after boot, mirroring reminder catch-up.
        if sched.running:
            from apscheduler.triggers.date import DateTrigger

            sched.add_job(
                SchedulerService._backup_catchup,
                trigger=DateTrigger(run_date=datetime.now() + timedelta(seconds=45)),
                id="backup_catchup",
                replace_existing=True,
                coalesce=True,
                max_instances=1,
                misfire_grace_time=120,
            )

    @staticmethod
    async def shutdown() -> None:
        """Stop the global scheduler."""
        sched = SchedulerService.get_scheduler()
        if sched.running:
            # wait=False: a running backup job is long, and the process is
            # already on its way out (the app's shutdown guard has decided).
            sched.shutdown(wait=False)
            logger.info("Backup scheduler stopped")

    async def schedule_backup(
        self,
        cron_expr: str,
        backup_path: str | None = None,
        retention: int = 10,
        config_id: int | None = None,
    ) -> dict[str, str | int | None]:
        """Schedule an automated backup job and persist it across restarts.

        ``cron_expr`` is a cron expression (e.g. "0 2 * * *" for 2am daily).
        ``backup_path`` (local mode only) is the directory to store backups in,
        keeping ``retention`` of them. ``config_id`` — a BackupConfig id for
        cloud upload (e.g. Google Drive) — makes the job use
        BackupService.run_backup() instead.
        """
        sched = self.get_scheduler()
        if not sched.running:
            sched.start()
            logger.info("Backup scheduler auto-started")

        # Defence-in-depth: a local backup_path must be contained before we
        # persist it. The endpoint also checks and returns HTTP 400; this guard
        # protects non-HTTP callers (restored schedules re-fire via _run_backup).
        if config_id is None and backup_path:
            from app.core.paths import resolve_backup_path

            resolve_backup_path(backup_path)

        trigger = SchedulerService._cron_trigger(cron_expr)
        SchedulerService._register_backup_job(
            trigger, backup_path=backup_path, retention=retention, config_id=config_id
        )

        # Persist to the DB (source of truth) so the job survives restarts.
        # last_run_at on the existing row is preserved by _save_schedule.
        entry: ScheduleEntry = {"cron": cron_expr}
        if config_id is not None:
            entry["config_id"] = config_id
            await _set_config_schedule_cron(config_id, cron_expr)
        else:
            # _register_backup_job above raises ValueError if backup_path is
            # falsy when config_id is None, so it is guaranteed non-None here.
            assert backup_path is not None
            entry["backup_path"] = backup_path
            entry["retention"] = retention
        await _save_schedule(entry)

        # Retention is enforced at save time too, not just on each run: lowering
        # the count prunes the folder immediately instead of waiting for the next
        # backup. Cloud mode has no folder — nothing to prune. A failed prune
        # (permissions, vanished folder) must not fail the save.
        if config_id is None and backup_path:
            try:
                from app.core.paths import resolve_backup_path

                _cleanup_old_backups(resolve_backup_path(backup_path), retention)
            except (OSError, ValueError):
                logger.warning("Eager retention prune failed for %s", backup_path, exc_info=True)

        job = sched.get_job("auto_backup")
        return {
            "job_id": "auto_backup",
            "cron": cron_expr,
            "config_id": config_id,
            "next_run": str(job.next_run_time) if job else None,
        }

    async def get_status(self) -> dict[str, bool | str | int | None]:
        """Return current scheduler status (backup + reminders)."""
        sched = self.get_scheduler()
        job = sched.get_job("auto_backup")
        reminder_jobs = [j for j in sched.get_jobs() if j.id.startswith("reminder_")]
        return {
            "running": sched.running,
            "backup_scheduled": job is not None,
            "next_run": str(job.next_run_time) if job else None,
            "reminders_scheduled": len(reminder_jobs),
        }

    async def get_active_schedule(self) -> ActiveSchedule | None:
        """Return the active schedule record, or None if none is configured."""
        return await _get_active_schedule()

    async def unschedule_backup(self) -> dict[str, bool]:
        """Remove the automated backup job and its persisted schedule."""
        sched = self.get_scheduler()
        if sched.get_job("auto_backup"):
            sched.remove_job("auto_backup")
        await _delete_schedule()
        await _clear_config_schedule_cron()
        _clear_legacy_schedule()  # tidy any leftover legacy file
        return {"removed": True}

    @staticmethod
    async def _restore_backup_schedule() -> None:
        """Re-register the persisted backup job after a restart.

        Source of truth is the ``backup_schedule`` DB row. If none exists but a
        legacy ``.backup-schedule.json`` is present (pre-upgrade install), migrate
        it into the DB and remove the file. No-op when nothing is active.
        """
        sched = SchedulerService.get_scheduler()
        if not sched.running:
            return

        active = await _get_active_schedule()
        if active is None:
            # One-time upgrade migration from the legacy JSON store.
            legacy = _load_legacy_schedule()
            if not legacy or not legacy.get("cron"):
                return
            await _save_schedule(legacy)
            _clear_legacy_schedule()
            active = await _get_active_schedule()
            if active is None:
                return
            logger.info("Migrated backup schedule from legacy file (cron=%s)", legacy["cron"])

        cron = active.cron
        config_id = active.config_id
        backup_path = active.backup_path
        retention = active.retention

        try:
            if config_id is not None:
                # Don't re-register a schedule whose config was deleted.
                from sqlalchemy import select

                from app.core.database import async_session
                from app.models.backup import BackupConfig

                async with async_session() as session:
                    still_exists = (
                        await session.execute(
                            select(BackupConfig.id).where(BackupConfig.id == int(config_id))
                        )
                    ).scalar_one_or_none()
                if still_exists is None:
                    logger.info(
                        "Persisted backup config %s no longer exists; clearing schedule",
                        config_id,
                    )
                    await _delete_schedule()
                    await _clear_config_schedule_cron()
                    return
                SchedulerService._register_backup_job(
                    SchedulerService._cron_trigger(cron), config_id=int(config_id)
                )
                logger.info(
                    "Restored cloud backup schedule (config_id=%s, cron=%s)", config_id, cron
                )
            elif backup_path:
                SchedulerService._register_backup_job(
                    SchedulerService._cron_trigger(cron),
                    backup_path=str(backup_path),
                    retention=int(retention),
                )
                logger.info("Restored local backup schedule (cron=%s, path=%s)", cron, backup_path)
            else:
                await _delete_schedule()
        except Exception:
            logger.warning("Failed to restore backup schedule", exc_info=True)

    @staticmethod
    async def _backup_catchup() -> None:
        """Run a scheduled backup that was missed while the app was offline.

        Fires once shortly after startup. If the most recent scheduled
        occurrence has no matching successful run on record (and isn't too
        stale), the backup runs immediately — so a laptop that was closed at
        2am still gets its daily backup when opened the next morning.
        """
        active = await _get_active_schedule()
        if active is None:
            return

        now_local = datetime.now()  # naive local time — schedules are local
        last_occurrence = _last_scheduled_occurrence(active.cron, now_local)
        if last_occurrence is None:
            return

        last_run: datetime | None = None
        if active.last_run_at is not None:
            lr = active.last_run_at
            # _mark_backup_run stores UTC, and SQLite hands it back with the
            # offset stripped — so a naive stamp here *is* UTC. Treating it as
            # local compared a UTC clock against a local one and re-ran backups
            # that had already happened (anywhere ahead of UTC).
            if lr.tzinfo is None:
                last_run = lr.replace(tzinfo=timezone.utc).astimezone().replace(tzinfo=None)
            else:
                last_run = lr.astimezone().replace(tzinfo=None)

        if last_run is not None and last_run >= last_occurrence:
            return  # already backed up for the most recent scheduled occurrence
        if (now_local - last_occurrence) > timedelta(hours=48):
            return  # too stale to catch up automatically

        try:
            if active.config_id is not None:
                logger.info("Running missed cloud backup (config_id=%s)", active.config_id)
                await _run_cloud_backup(active.config_id)
            elif active.backup_path:
                logger.info("Running missed local backup")
                await _run_backup(active.backup_path, active.retention)
        except Exception:
            logger.warning("Backup catch-up failed", exc_info=True)

    # ── Reminder scheduling ──────────────────────────────────────────
    # Reminders recur weekly on selected days at a fixed time-of-day.
    # Each active reminder gets its own APScheduler job (id="reminder_{id}").
    # A single fire-and-forget background task (id="reminder_catchup") runs
    # shortly after startup to deliver any reminders whose time passed while
    # the app was offline.

    @staticmethod
    async def sync_reminders() -> int:
        """Reconcile scheduled reminder jobs with the DB.

        Adds jobs for active reminders, removes jobs for deleted/inactive ones.
        Returns the number of reminder jobs currently scheduled. Safe to call
        repeatedly (idempotent via ``replace_existing=True``).
        """
        from app.models.reminder import Reminder

        sched = SchedulerService.get_scheduler()
        if not sched.running:
            return 0

        from sqlalchemy import select

        from app.core.database import async_session

        async with async_session() as session:
            reminders = (await session.execute(select(Reminder))).scalars().all()

        active_ids = {r.id for r in reminders if r.is_active}
        # Remove jobs for reminders that no longer exist or are inactive.
        for job in list(sched.get_jobs()):
            if job.id.startswith("reminder_") and job.id != "reminder_catchup":
                try:
                    rid = int(job.id.split("_", 1)[1])
                except ValueError:
                    continue
                if rid not in active_ids:
                    sched.remove_job(job.id)

        # (Re)add jobs for active reminders.
        from apscheduler.triggers.cron import CronTrigger
        from apscheduler.triggers.date import DateTrigger

        for r in reminders:
            if not r.is_active:
                continue
            job_id = f"reminder_{r.id}"
            if r.event_date is not None:
                # One-shot event: fire once at the exact date+time. A date
                # already in the past registers too — the job is simply
                # skipped by APScheduler (past the misfire grace), and the
                # catch-up sweep is what delivers a missed event.
                trigger = DateTrigger(
                    run_date=datetime.combine(
                        r.event_date, time(r.reminder_time.hour, r.reminder_time.minute)
                    )
                )
            else:
                days = SchedulerService._parse_days_of_week(r.days_of_week)
                trigger = CronTrigger(
                    hour=r.reminder_time.hour,
                    minute=r.reminder_time.minute,
                    second=r.reminder_time.second,
                    day_of_week=days,
                )
            sched.add_job(
                _fire_reminder,
                trigger=trigger,
                id=job_id,
                kwargs={"reminder_id": r.id},
                replace_existing=True,
                # APScheduler's default grace is 1s: a momentarily blocked
                # event loop at the fire instant silently drops the fire for
                # the whole week (catch-up runs only 30s after boot). Match
                # the backup jobs' tolerance; coalesce collapses pileups.
                misfire_grace_time=3600,
                coalesce=True,
            )

        return len([j for j in sched.get_jobs() if j.id.startswith("reminder_")])

    @staticmethod
    async def unschedule_reminder(reminder_id: int) -> None:
        """Remove a single reminder's job (called on delete/deactivate)."""
        sched = SchedulerService.get_scheduler()
        job_id = f"reminder_{reminder_id}"
        if sched.get_job(job_id):
            sched.remove_job(job_id)

    @staticmethod
    def _parse_days_of_week(days_of_week: str) -> str:
        """Convert our "0=Mon..6=Sun" list to APScheduler's mon-sun names.

        APScheduler accepts comma-separated ints where 0=Monday by default,
        which matches our own convention, so this is mostly validation.
        """
        _NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
        out: list[str] = []
        for part in str(days_of_week).split(","):
            part = part.strip()
            if not part:
                continue
            try:
                idx = int(part)
            except ValueError:
                continue
            if 0 <= idx <= 6 and _NAMES[idx] not in out:
                out.append(_NAMES[idx])
        return ",".join(out) or "mon,tue,wed,thu,fri,sat,sun"

    @staticmethod
    async def schedule_catchup() -> None:
        """Deliver reminders whose time passed while offline.

        Runs once ~30s after startup. For each active reminder whose
        ``reminder_time`` is earlier than now and which did not already fire
        today (``last_fired_at``), fire it immediately.
        """
        from sqlalchemy import select

        from app.core.database import async_session
        from app.models.reminder import Reminder

        try:
            async with async_session() as session:
                reminders = (await session.execute(select(Reminder))).scalars().all()
            now = datetime.now(timezone.utc)
            for r in reminders:
                if not r.is_active:
                    continue
                due = _reminder_due_for_catchup(r, now)
                if due:
                    await _fire_reminder(r.id, mark_fired=True)
        except Exception:
            logger.warning("Reminder catch-up sweep failed", exc_info=True)

    @staticmethod
    async def register_db_maintenance() -> int:
        """Register the daily incremental-vacuum job (keeps the SQLite file compact).

        Runs at 03:00 local, coalesced + single-instance so a missed fire catches
        up once without overlap. No-op (returns 0) when the scheduler isn't
        running. Idempotent via ``replace_existing``.
        """
        sched = SchedulerService.get_scheduler()
        if not sched.running:
            return 0
        sched.add_job(
            _run_incremental_vacuum,
            trigger=SchedulerService._cron_trigger("0 3 * * *"),
            id="db_vacuum",
            replace_existing=True,
            coalesce=True,
            misfire_grace_time=3600,
            max_instances=1,
        )
        return 1

    @staticmethod
    async def register_trash_purge() -> int:
        """Register the daily trash sweep (purges entries past retention).

        Runs at 03:10 local — just after the vacuum job, same coalesced +
        single-instance discipline. No-op (returns 0) when the scheduler
        isn't running. Idempotent via ``replace_existing``.
        """
        sched = SchedulerService.get_scheduler()
        if not sched.running:
            return 0
        sched.add_job(
            _run_trash_purge,
            trigger=SchedulerService._cron_trigger("10 3 * * *"),
            id="trash_purge",
            replace_existing=True,
            coalesce=True,
            misfire_grace_time=3600,
            max_instances=1,
        )
        return 1

    @staticmethod
    async def register_tmp_sweep() -> int:
        """Register the daily staging sweep for orphaned export/backup files.

        Export archives, spooled uploads and cloud staging files all live
        under ``DATA_DIR/tmp`` (plus legacy ``tmp*.tar.gz`` beside it); their
        normal cleanup is response-time unlinking or the in-memory job TTL,
        so a crash or SIGKILL mid-export orphans them forever. Files older
        than 24 h are unreferenced by any live request or job and are swept.
        """
        sched = SchedulerService.get_scheduler()
        if not sched.running:
            return 0
        sched.add_job(
            _run_tmp_sweep,
            trigger=SchedulerService._cron_trigger("20 3 * * *"),
            id="tmp_sweep",
            replace_existing=True,
            coalesce=True,
            misfire_grace_time=3600,
            max_instances=1,
        )
        return 1

    @staticmethod
    async def register_weekly_integrity_check() -> int:
        """Register the weekly full ``PRAGMA integrity_check`` (LW-4.1).

        Boot only runs ``quick_check`` (see ``core/database``); the exhaustive
        page-level scan runs here — Sundays 04:00 local, coalesced +
        single-instance like the other maintenance jobs. On corruption it
        alerts (log + app-integrity report); the quarantine/restore itself
        happens at the next boot, where the preflight runs before any session
        opens. No-op (returns 0) when the scheduler isn't running. Idempotent
        via ``replace_existing``.
        """
        sched = SchedulerService.get_scheduler()
        if not sched.running:
            return 0
        sched.add_job(
            _run_full_integrity_check,
            trigger=SchedulerService._cron_trigger("0 4 * * 0"),
            id="full_integrity_check",
            replace_existing=True,
            coalesce=True,
            misfire_grace_time=3600,
            max_instances=1,
        )
        return 1

    @staticmethod
    async def schedule_app_integrity_check(delay_seconds: int = 60) -> bool:
        """Schedule the app-integrity battery as a one-shot ~60 s post-boot job.

        The battery (``startup_checks.check_app_integrity``) is warn-only and
        results surface via ``/api/v1/system/integrity`` and ``/health`` — but
        running it inline blocked readiness on every boot (LW-4.3). Returns
        True when the job was scheduled; False when the scheduler isn't
        running, in which case the caller should run the battery inline so
        findings still surface (same behaviour as before deferral).
        """
        sched = SchedulerService.get_scheduler()
        if not sched.running:
            return False
        from apscheduler.triggers.date import DateTrigger

        sched.add_job(
            _run_app_integrity,
            trigger=DateTrigger(run_date=datetime.now() + timedelta(seconds=delay_seconds)),
            id="app_integrity_deferred",
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            misfire_grace_time=300,
        )
        return True


async def _run_trash_purge() -> None:
    """Purge soft-deleted entries past ``TRASH_RETENTION_DAYS`` (daily).

    Never raises — a maintenance task must not wedge the scheduler. Opens its
    own session (APScheduler runs outside FastAPI DI).
    """
    from app.core.database import async_session
    from app.services.entry_service import EntryService

    try:
        async with async_session() as session:
            await EntryService(session).purge_expired_trash()
    except Exception:
        logger.warning("Trash purge sweep failed", exc_info=True)


# Files in DATA_DIR/tmp younger than this may still belong to a live request
# or export job — the sweep only touches clearly-orphaned age.
_TMP_SWEEP_MIN_AGE_SECONDS = 24 * 3600


def _sweep_stale_tmp_sync(data_dir: Path, min_age_seconds: int) -> int:
    """Delete staging files older than *min_age_seconds*; return the count.

    Covers ``DATA_DIR/tmp`` (export archives, spooled uploads, cloud staging)
    and the legacy ``tmp*.tar.gz`` files that used to be staged beside the DB.
    Runs in a worker thread — pure filesystem walking.
    """
    cutoff = datetime.now(timezone.utc).timestamp() - min_age_seconds
    removed = 0
    candidates: list[Path] = (
        list((data_dir / "tmp").glob("*")) if (data_dir / "tmp").is_dir() else []
    )
    candidates.extend(data_dir.glob("tmp*.tar.gz"))
    for p in candidates:
        try:
            if p.is_file() and p.stat().st_mtime < cutoff:
                p.unlink()
                removed += 1
        except OSError:
            logger.warning("Tmp sweep could not remove %s", p, exc_info=True)
    return removed


async def _run_tmp_sweep() -> None:
    """Sweep orphaned staging files under DATA_DIR/tmp (daily). Never raises."""
    from app.core.config import settings

    try:
        removed = await asyncio.to_thread(
            _sweep_stale_tmp_sync, Path(settings.DATA_DIR), _TMP_SWEEP_MIN_AGE_SECONDS
        )
        if removed:
            logger.info("Tmp sweep removed %d orphaned staging file(s)", removed)
    except Exception:
        logger.warning("Tmp sweep failed", exc_info=True)


async def _run_incremental_vacuum() -> None:
    """Reclaim up to 100 free DB pages via incremental vacuum (daily, off-peak).

    No-op unless ``auto_vacuum=INCREMENTAL`` (==2). Never raises — a maintenance
    task must never wedge the scheduler. Opens its own session (APScheduler runs
    outside FastAPI DI).
    """
    from sqlalchemy import text

    from app.core.database import async_session

    try:
        async with async_session() as session:
            mode = (await session.execute(text("PRAGMA auto_vacuum"))).scalar()
            if mode != 2:
                return  # not INCREMENTAL — incremental_vacuum would be a no-op anyway
            await session.execute(text("PRAGMA incremental_vacuum(100)"))
            await session.commit()
    except Exception:
        logger.warning("Incremental vacuum failed", exc_info=True)


async def _run_full_integrity_check() -> None:
    """Run the exhaustive ``PRAGMA integrity_check`` and alert if corrupt (weekly).

    Boot only runs ``quick_check``; this job is where the full scan lives
    (LW-4.1). On failure it does NOT repair in place: the old live swap
    (quarantine + restore + ``reinit_engine``) raced in-flight writers — commits
    landing between the unlink and the reinit wrote into the orphaned inode and
    vanished. Quarantine + restore is only safe before any session opens, which
    is exactly what the boot preflight does, so this job alerts loudly (log +
    app-integrity report / health banner) and lets the next boot heal. Never
    raises — a maintenance task must not wedge the scheduler.
    """
    from app.core.config import settings
    from app.core.database import _integrity_check_sync

    db_path = settings.db_path
    if not db_path.exists() or db_path.stat().st_size == 0:
        return
    try:
        # File-level scans run off the event loop on throwaway sync connections
        # (mirrors the boot preflight in core/database).
        result = await asyncio.to_thread(_integrity_check_sync, db_path)
        if result == "ok":
            logger.info("Weekly full integrity check: OK")
            return
        logger.error(
            "Weekly full integrity_check FAILED for %s (%s) — restart the app to "
            "recover from the newest boot snapshot (live repair was removed: it "
            "could lose in-flight writes).",
            db_path,
            result,
        )
        from app.core.startup_checks import stash_db_corruption_alert

        stash_db_corruption_alert(
            f"Database file failed the full integrity check ({result}). "
            "Writes continue at your own risk — restart to recover from the "
            "newest boot snapshot."
        )
    except Exception:
        logger.warning("Weekly full integrity check failed", exc_info=True)


async def _run_app_integrity() -> None:
    """Run the deferred app-integrity battery (one-shot, ~60 s post-boot).

    Findings surface through the existing mechanisms — the stashed report read
    by ``/api/v1/system/integrity`` and ``/health`` — exactly as when the
    battery ran inline at boot (LW-4.3). Never raises.
    """
    from app.core.startup_checks import check_app_integrity

    try:
        await check_app_integrity()
    except Exception:
        logger.warning("Deferred app-integrity check failed", exc_info=True)


async def _run_cloud_backup(config_id: int) -> None:
    """Execute a cloud backup job using BackupService.run_backup().

    Opens its own DB session since APScheduler runs outside FastAPI's
    dependency injection. All errors are logged — never raises.
    """
    from app.core.database import async_session
    from app.services.backup_service import BackupService

    logger.info("Running scheduled cloud backup (config_id=%d)", config_id)

    try:
        async with async_session() as session:
            svc = BackupService(session)
            snapshot = await svc.run_backup(config_id)
            logger.info(
                "Cloud backup complete: snapshot_id=%d, status=%s",
                snapshot.id,
                snapshot.status,
            )
            if snapshot.status == "completed":
                await _mark_backup_run()
    except Exception:
        logger.error("Scheduled cloud backup failed (config_id=%d)", config_id, exc_info=True)


async def _checkpoint_wal_robust(attempts: int = 5, delay: float = 0.5) -> bool:
    """Best-effort WAL checkpoint that retries while the database is busy.

    ``PRAGMA wal_checkpoint(TRUNCATE)`` returns ``(busy, log, checkpointed)``;
    ``busy != 0`` means it couldn't complete because an active reader holds the
    WAL. Retrying lets readers drain (which virtually always succeeds on an
    idle app). Returns True once the checkpoint fully completes, False if it
    stayed busy across all attempts.
    """
    from sqlalchemy import text

    from app.core.database import engine

    for attempt in range(attempts):
        try:
            async with engine.begin() as conn:
                result = await conn.execute(text("PRAGMA wal_checkpoint(TRUNCATE)"))
                row = result.fetchone()
            if row is None or row[0] == 0:
                return True
        except Exception:
            logger.warning(
                "WAL checkpoint attempt %d/%d errored", attempt + 1, attempts, exc_info=True
            )
        await asyncio.sleep(delay)
    return False


async def _run_backup(
    backup_path: str,
    retention: int = 10,
    report: ProgressReporter | None = None,
) -> str:
    """Execute the backup job — creates a .tar.gz archive of DB + media.

    *report* (optional) receives (phase, done, total) progress; phases mirror
    the cloud backup: archive/database, archive/media, retention. When absent
    (the scheduler path) the run registers in the shared job registry so the
    shutdown guard (`GET /system/shutdown-state`) sees it — without that, a
    window close SIGKILLs the pack mid-write.

    The archive is packed to a ``.part`` file and moved into place only when
    complete: a crash or kill can never leave a truncated file under the
    final name (which retention counting globs), and the ``.part`` suffix
    keeps partial files out of that glob.
    """
    from app.core.archive import add_backup_members
    from app.core.config import settings
    from app.core.paths import resolve_backup_path

    logger.info(f"Running scheduled backup to {backup_path}")

    # Constrain writes to user-owned space; blocks arbitrary-path writes from
    # the unauthenticated loopback endpoints and tampered persisted schedules.
    path = resolve_backup_path(backup_path)
    path.mkdir(parents=True, exist_ok=True)

    registry_job = None
    progress: ProgressReporter
    if report is not None:
        progress = report
    else:
        registry_job = jobs.create("backup")
        registry_reporter = jobs.reporter(registry_job.id)

        def progress(
            phase: str, done: int = 0, total: int | None = None, detail: str | None = None
        ) -> None:
            registry_reporter(phase, done, total, detail)

    def _fail_registry_job(exc: BaseException) -> None:
        if registry_job is not None:
            jobs.fail(registry_job.id, f"{type(exc).__name__}: {exc}")

    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    archive_path = path / f"lifelogr-backup-{timestamp}.tar.gz"
    part_path = archive_path.with_name(archive_path.name + ".part")

    # Sweep .part files abandoned by a killed earlier run (crash, SIGKILL at
    # shutdown). Anything older than a day can't be an in-flight write.
    cutoff = datetime.now(timezone.utc).timestamp() - 86400
    for stale in path.glob("*.tar.gz.part"):
        try:
            if stale.stat().st_mtime < cutoff:
                stale.unlink()
                logger.warning("Removed stale partial backup: %s", stale.name)
        except OSError:
            logger.warning("Could not inspect stale partial backup %s", stale, exc_info=True)

    db_file = settings.db_path
    media_dir = settings.MEDIA_DIR

    # Checkpoint the WAL so the main .db file is fully up to date before we
    # copy it. Retry on "busy" (an active reader holds the WAL); -wal/-shm are
    # bundled below as a safety net for the rare case it can't finish.
    if db_file.exists() and not await _checkpoint_wal_robust():
        logger.warning(
            "WAL checkpoint stayed busy; main DB may lag recent commits. "
            "Archive still includes -wal/-shm for completeness."
        )

    try:
        # Gzipping DB + media is synchronous file I/O — offload it so the
        # scheduled backup job doesn't block the event loop.
        def _pack() -> None:
            with tarfile.open(part_path, "w:gz") as tar:
                add_backup_members(tar, db_file, media_dir, report=progress)

        await asyncio.to_thread(_pack)
        # Atomic publish: the final name appears only with a complete archive.
        os.replace(part_path, archive_path)
        logger.info(f"Backup complete: {archive_path}")
        await _mark_backup_run()
        if registry_job is not None:
            jobs.finish(registry_job.id)
        else:
            progress("retention")
    except BaseException as exc:
        logger.error("Backup failed", exc_info=True)
        part_path.unlink(missing_ok=True)
        _fail_registry_job(exc)
        raise

    # Retention: remove oldest backups if exceeding limit
    _cleanup_old_backups(path, retention)
    return str(archive_path)


def _cleanup_old_backups(backup_dir: Path, retention: int) -> None:
    """Remove oldest backup files, keeping only the most recent `retention` count."""
    if retention <= 0:
        return
    backups = sorted(
        backup_dir.glob("*-backup-*.tar.gz"),
        key=lambda p: p.stat().st_mtime,
    )
    if len(backups) > retention:
        for old in backups[:-retention]:
            old.unlink(missing_ok=True)
            logger.info(f"Removed old backup: {old.name}")


async def _on_this_day_count(session: Any) -> int:
    """Number of non-deleted entries from prior years sharing today's date.

    Mirrors ``EntryService.get_on_this_day`` (year-1 tick-epoch artifacts
    excluded; Feb 29 counted on Feb 28 of a non-leap year). Kept as a plain
    SQL count — the notification only needs the number, not the projections.
    """
    from sqlalchemy import func as sa_func
    from sqlalchemy import select

    from app.models.entry import Entry
    from app.services.entry_service import _is_leap

    today = datetime.now().date()
    mmdd = today.strftime("%m-%d")
    patterns = [mmdd]
    if today.month == 2 and today.day == 28 and not _is_leap(today.year):
        patterns.append("02-29")
    q = (
        select(sa_func.count())
        .select_from(Entry)
        .where(
            Entry.is_deleted == False,  # noqa: E712
            Entry.entry_date >= date(2, 1, 1),
            Entry.entry_date < date(today.year, 1, 1),
            sa_func.strftime("%m-%d", Entry.entry_date).in_(patterns),
        )
    )
    total: int = (await session.execute(q)).scalar_one()
    return total


async def _fire_reminder(reminder_id: int, mark_fired: bool = True) -> None:
    """Deliver a single reminder via desktop notification.

    Opens its own DB session (APScheduler runs outside FastAPI DI).
    Records ``last_fired_at`` so the catch-up sweep won't re-fire the same
    day. Never raises — a scheduler job must not crash the loop.
    """
    from sqlalchemy import select

    from app.core.database import async_session
    from app.models.reminder import Reminder
    from app.services.reminder_service import ReminderService

    try:
        async with async_session() as session:
            result = await session.execute(select(Reminder).where(Reminder.id == reminder_id))
            reminder = result.scalar_one_or_none()
            if reminder is None or not reminder.is_active:
                return  # deleted or deactivated since the job was queued
            message = reminder.message or "Time to write in your journal!"
            memories = await _on_this_day_count(session)
            if memories:
                message += (
                    f" You have written {memories} "
                    f"{'entry' if memories == 1 else 'entries'} on this day in past years."
                )
            # Off the event loop: spawning the notification subprocess blocks.
            await asyncio.to_thread(
                ReminderService._send_notification,
                reminder.title,
                message,
            )
            if mark_fired:
                reminder.last_fired_at = datetime.now(timezone.utc)
                if reminder.event_date is not None:
                    # One-shot: done after this fire. Pausing (not deleting)
                    # keeps the event visible in the UI; the next sync won't
                    # re-arm it, and the catch-up sweep skips inactive rows.
                    reminder.is_active = False
                await session.commit()
    except Exception:
        logger.error("Failed to fire reminder %d", reminder_id, exc_info=True)


def _reminder_due_for_catchup(reminder: Any, now_utc: datetime) -> bool:
    """True if a reminder should be fired by the offline catch-up sweep.

    Recurring reminders are due when their scheduled time-of-day has passed
    for the current weekday (per ``days_of_week``) and they haven't already
    fired today (``last_fired_at``). One-shot events (``event_date``) are due
    once their single date+time has passed and they never fired — weekday
    filtering does not apply to them.
    """
    local_now = datetime.now()  # naive local time — reminders are local
    rtime: time = reminder.reminder_time

    event_day = reminder.event_date
    if event_day is not None:
        scheduled = datetime.combine(event_day, rtime)
        if local_now < scheduled:
            return False  # the event is still ahead of time
        if reminder.last_fired_at is not None:
            return False  # already delivered (and auto-paused by the fire)
        return True

    # weekday: Monday=0 .. Sunday=6 — matches our days_of_week convention.
    today_idx = local_now.weekday()
    try:
        active_days = {int(d.strip()) for d in str(reminder.days_of_week).split(",") if d.strip()}
    except ValueError:
        active_days = set(range(7))
    if today_idx not in active_days:
        return False

    scheduled_today = local_now.replace(
        hour=rtime.hour, minute=rtime.minute, second=rtime.second, microsecond=0
    )
    if local_now < scheduled_today:
        return False  # still ahead of time today

    if reminder.last_fired_at is not None:
        last = reminder.last_fired_at
        # Already fired today (compare date in local time). A naive value is
        # UTC, not local: _fire_reminder stores now(timezone.utc) and SQLite
        # strips the offset — .astimezone() on it would assume LOCAL and
        # re-fire on restart whenever the UTC date differs (the same bug
        # fixed for backup catch-up).
        last_local = (
            last.replace(tzinfo=timezone.utc).astimezone() if not last.tzinfo else last.astimezone()
        )
        if last_local.date() == local_now.date():
            return False
    return True
