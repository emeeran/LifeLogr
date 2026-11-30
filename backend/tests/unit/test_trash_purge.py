"""Trash retention sweep covers tasks and notes (T21 regression).

``scheduler_service._run_trash_purge`` swept only entries and events:
``TaskService.purge_expired_trash`` had zero callers and notes had no purge
path at all, so task and note trash lived forever. The sweep now runs both,
and notes get the same purge contract as entries — soft-deleted rows past
``TRASH_RETENTION_DAYS`` are hard-deleted, with attachment files unlinked only
after the DB commit.
"""

from datetime import datetime, timedelta, timezone

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.note import Note
from app.models.note_media import NoteMedia
from app.models.task import Task
from app.services.scheduler_service import _run_trash_purge

# Comfortably past the default 30-day retention for the "expired" rows.
_OLD_DAYS = settings.TRASH_RETENTION_DAYS + 10


def _old_stamp() -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=_OLD_DAYS)


async def _refresh_view(db_session: AsyncSession) -> None:
    """Drop this session's snapshot + cached objects so sweep writes are visible.

    The sweep commits through its own session (APScheduler runs outside FastAPI
    DI), so the test session must not keep reading a pre-sweep snapshot or its
    stale identity-map objects.
    """
    await db_session.rollback()
    db_session.expire_all()


class TestSweepCoversTasksAndNotes:
    async def test_expired_task_and_note_purged_recent_survive(
        self, db_session: AsyncSession
    ) -> None:
        old_task = Task(title="old task", is_deleted=True, deleted_at=_old_stamp())
        old_note = Note(title="old note", body="gone", is_deleted=True, deleted_at=_old_stamp())
        recent_task = Task(
            title="recent task", is_deleted=True, deleted_at=datetime.now(timezone.utc)
        )
        recent_note = Note(
            title="recent note",
            body="kept",
            is_deleted=True,
            deleted_at=datetime.now(timezone.utc),
        )
        live_task = Task(title="live task")
        live_note = Note(title="live note", body="kept too")
        db_session.add_all([old_task, old_note, recent_task, recent_note, live_task, live_note])
        await db_session.commit()
        # Snapshot ids as plain ints before the sweep: expire_all() below
        # expires the ORM objects, and touching an expired attribute from the
        # (now greenlet-free) test task would raise MissingGreenlet.
        recent_task_id, live_task_id = recent_task.id, live_task.id
        recent_note_id, live_note_id = recent_note.id, live_note.id

        await _run_trash_purge()
        await _refresh_view(db_session)

        task_ids = set((await db_session.execute(select(Task.id))).scalars().all())
        assert task_ids == {recent_task_id, live_task_id}, "only expired task trash is purged"
        note_ids = set((await db_session.execute(select(Note.id))).scalars().all())
        assert note_ids == {recent_note_id, live_note_id}, "only expired note trash is purged"

    async def test_note_media_file_unlinked_after_commit(self, db_session: AsyncSession) -> None:
        note = Note(title="with media", body="b", is_deleted=True, deleted_at=_old_stamp())
        db_session.add(note)
        await db_session.commit()
        note_id = note.id

        storage_path = "notes/purge-me.png"
        full_path = settings.MEDIA_DIR / storage_path
        full_path.parent.mkdir(parents=True, exist_ok=True)
        full_path.write_bytes(b"pngdata")
        db_session.add(
            NoteMedia(
                note_id=note_id,
                filename="purge-me.png",
                media_type="image",
                file_size=len(b"pngdata"),
                storage_path=storage_path,
            )
        )
        await db_session.commit()

        await _run_trash_purge()
        await _refresh_view(db_session)

        assert not full_path.exists(), "purge is the step that destroys the file"
        rows = (
            (await db_session.execute(select(NoteMedia).where(NoteMedia.note_id == note_id)))
            .scalars()
            .all()
        )
        assert rows == []

    async def test_task_link_to_purged_note_is_cleared(self, db_session: AsyncSession) -> None:
        """Tasks link to notes polymorphically (no DB FK) — purge must clear them."""
        note = Note(title="linked", body="b", is_deleted=True, deleted_at=_old_stamp())
        db_session.add(note)
        await db_session.commit()
        note_id = note.id
        task = Task(title="check note", linked_entity_type="note", linked_entity_id=note_id)
        db_session.add(task)
        await db_session.commit()
        task_id = task.id

        await _run_trash_purge()
        await _refresh_view(db_session)

        survived = (await db_session.execute(select(Task).where(Task.id == task_id))).scalar_one()
        assert survived.linked_entity_type is None
        assert survived.linked_entity_id is None

    async def test_purge_leaves_no_fts_residue(self, db_session: AsyncSession) -> None:
        """The hard delete fires ``fts_note_ad`` — no orphan rows in notes_fts."""
        live = Note(title="live", body="live body")
        old = Note(title="old", body="gone body", is_deleted=True, deleted_at=_old_stamp())
        db_session.add_all([live, old])
        await db_session.commit()
        live_id = live.id

        # Control: the live note is indexed (the soft-deleted one never was —
        # the INSERT trigger only indexes is_deleted = 0 rows).
        indexed = (
            await db_session.execute(
                text("SELECT rowid FROM notes_fts WHERE rowid = :id"), {"id": live_id}
            )
        ).scalar()
        assert indexed == live_id

        await _run_trash_purge()
        await _refresh_view(db_session)

        remaining = (await db_session.execute(text("SELECT count(*) FROM notes_fts"))).scalar_one()
        assert remaining == 1, "only the live note's index row remains"

    async def test_zero_retention_disables_sweep(
        self, db_session: AsyncSession, monkeypatch
    ) -> None:
        old_task = Task(title="kept task", is_deleted=True, deleted_at=_old_stamp())
        old_note = Note(title="kept note", body="b", is_deleted=True, deleted_at=_old_stamp())
        db_session.add_all([old_task, old_note])
        await db_session.commit()

        monkeypatch.setattr(settings, "TRASH_RETENTION_DAYS", 0)
        await _run_trash_purge()
        await _refresh_view(db_session)

        assert (await db_session.execute(select(Task.id))).scalars().all()
        assert (await db_session.execute(select(Note.id))).scalars().all()
