"""Trash retention sweep covers notes (T21 regression).

Notes used to have no purge path at all, so note trash lived forever. The
daily sweep now runs them with the same purge contract as entries —
soft-deleted rows past ``TRASH_RETENTION_DAYS`` are hard-deleted, with
attachment files unlinked only after the DB commit.
"""

from datetime import datetime, timedelta, timezone

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.note import Note
from app.models.note_media import NoteMedia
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


class TestSweepCoversNotes:
    async def test_expired_note_purged_recent_survive(self, db_session: AsyncSession) -> None:
        old_note = Note(title="old note", body="gone", is_deleted=True, deleted_at=_old_stamp())
        recent_note = Note(
            title="recent note",
            body="kept",
            is_deleted=True,
            deleted_at=datetime.now(timezone.utc),
        )
        live_note = Note(title="live note", body="kept too")
        db_session.add_all([old_note, recent_note, live_note])
        await db_session.commit()
        # Snapshot ids as plain ints before the sweep: expire_all() below
        # expires the ORM objects, and touching an expired attribute from the
        # (now greenlet-free) test task would raise MissingGreenlet.
        recent_note_id, live_note_id = recent_note.id, live_note.id

        await _run_trash_purge()
        await _refresh_view(db_session)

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
        old_note = Note(title="kept note", body="b", is_deleted=True, deleted_at=_old_stamp())
        db_session.add(old_note)
        await db_session.commit()

        monkeypatch.setattr(settings, "TRASH_RETENTION_DAYS", 0)
        await _run_trash_purge()
        await _refresh_view(db_session)

        assert (await db_session.execute(select(Note.id))).scalars().all()


class TestPurgeRemovesCachedThumbnails:
    """A viewable preview of purged content must not outlive it in thumbs/."""

    async def test_note_purge_unlinks_every_thumb_variant(self, db_session: AsyncSession) -> None:
        from app.services.media_service import MediaService

        note = Note(title="thumbs", body="b", is_deleted=True, deleted_at=_old_stamp())
        db_session.add(note)
        await db_session.commit()
        storage_path = "notes/purge-thumbs.png"
        (settings.MEDIA_DIR / storage_path).parent.mkdir(parents=True, exist_ok=True)
        (settings.MEDIA_DIR / storage_path).write_bytes(b"pngdata")
        media = NoteMedia(
            note_id=note.id,
            filename="purge-thumbs.png",
            media_type="image",
            file_size=7,
            storage_path=storage_path,
        )
        db_session.add(media)
        await db_session.commit()
        thumbs = MediaService.all_thumb_paths(media)
        assert len(thumbs) == 4  # two sizes × plaintext/encrypted flavours
        for thumb in thumbs:
            thumb.parent.mkdir(parents=True, exist_ok=True)
            thumb.write_bytes(b"webp")

        await _run_trash_purge()
        await _refresh_view(db_session)

        assert [t for t in thumbs if t.exists()] == []
