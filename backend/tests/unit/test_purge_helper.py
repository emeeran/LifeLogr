"""The three entry purge paths share one helper — and one ordering rule.

``EntryService._purge_many`` is now the single place that hard-deletes
entries and unlinks their files, so the AGENTS.md rule ("unlink files only
AFTER the DB commit succeeds") is enforced once. These tests pin that
ordering for each of the three callers — explicit purge, empty trash, and
the retention sweep: a FAILED commit must leave both the row and its file
intact, and a successful one must unlink in commit → file → cache-drop
order (test_entry_trash.py covers the row/file end states end-to-end).
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.entry import Entry
from app.models.media import Media
from app.services.entry_service import EntryService

_ATTACHMENT_BYTES = b"purge-helper-attachment"


class _CommitGate:
    """Wraps the session's commit so exactly one commit can be made to fail.

    Installing it on the session instance is enough: every service path
    commits through ``self.db.commit()``.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._real = session.commit
        self.fail_next = False

    async def __call__(self) -> None:
        if self.fail_next:
            self.fail_next = False
            raise RuntimeError("simulated commit failure")
        await self._real()


async def _entry_with_media_file(db_session: AsyncSession, storage_path: str) -> tuple[int, Path]:
    """An entry row plus a media row AND a real file on disk (test_entry_trash's
    style, but built directly so the commit can be gated without HTTP)."""
    entry = Entry(entry_date=date(2026, 5, 1), body="purge me")
    db_session.add(entry)
    await db_session.flush()
    path = settings.MEDIA_DIR / storage_path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(_ATTACHMENT_BYTES)
    db_session.add(
        Media(
            entry_id=entry.id,
            filename=Path(storage_path).name,
            media_type="image",
            file_size=len(_ATTACHMENT_BYTES),
            storage_path=storage_path,
        )
    )
    await db_session.commit()
    return entry.id, path


async def _soft_delete(db_session: AsyncSession, entry_id: int, *, days_ago: int = 0) -> None:
    entry = (await db_session.execute(select(Entry).where(Entry.id == entry_id))).scalar_one()
    entry.is_deleted = True
    entry.deleted_at = datetime.now(timezone.utc) - timedelta(days=days_ago)
    await db_session.commit()


async def _entry_row_exists(db_session: AsyncSession, entry_id: int) -> bool:
    row = (
        (await db_session.execute(select(Entry.id).where(Entry.id == entry_id)))
        .scalars()
        .one_or_none()
    )
    return row is not None


class TestUnlinkOnlyAfterCommit:
    """A commit that fails must never cost a file (the ordering rule)."""

    async def test_purge_single_entry(self, db_session, monkeypatch) -> None:
        entry_id, path = await _entry_with_media_file(db_session, "purge-helper/single.png")
        gate = _CommitGate(db_session)
        monkeypatch.setattr(db_session, "commit", gate)
        gate.fail_next = True

        with pytest.raises(RuntimeError, match="simulated commit failure"):
            await EntryService(db_session).purge(entry_id)

        assert path.exists(), "a failed commit must never unlink the file"
        # Abort the pending DELETE before looking: the SELECT would otherwise
        # read the uncommitted delete inside the still-open transaction.
        await db_session.rollback()
        assert await _entry_row_exists(db_session, entry_id), "the row must survive too"

        gate.fail_next = False
        await EntryService(db_session).purge(entry_id)
        assert not path.exists(), "the retry (commit succeeds) unlinks the file"

    async def test_empty_trash(self, db_session, monkeypatch) -> None:
        entry_id, path = await _entry_with_media_file(db_session, "purge-helper/empty.png")
        await _soft_delete(db_session, entry_id)
        gate = _CommitGate(db_session)
        monkeypatch.setattr(db_session, "commit", gate)
        gate.fail_next = True

        with pytest.raises(RuntimeError, match="simulated commit failure"):
            await EntryService(db_session).empty_trash()

        assert path.exists()
        # Abort the pending DELETE before looking (same reason as above).
        await db_session.rollback()
        assert await _entry_row_exists(db_session, entry_id)

        gate.fail_next = False
        purged = await EntryService(db_session).empty_trash()
        assert purged == 1
        assert not path.exists()

    async def test_retention_sweep(self, db_session, monkeypatch) -> None:
        entry_id, path = await _entry_with_media_file(db_session, "purge-helper/sweep.png")
        await _soft_delete(db_session, entry_id, days_ago=settings.TRASH_RETENTION_DAYS + 1)
        gate = _CommitGate(db_session)
        monkeypatch.setattr(db_session, "commit", gate)
        gate.fail_next = True

        with pytest.raises(RuntimeError, match="simulated commit failure"):
            await EntryService(db_session).purge_expired_trash()

        assert path.exists()
        # Abort the pending DELETE before looking (same reason as above).
        await db_session.rollback()
        assert await _entry_row_exists(db_session, entry_id)

        gate.fail_next = False
        purged = await EntryService(db_session).purge_expired_trash()
        assert purged == 1
        assert not path.exists()


class TestSharedPathOrdering:
    """The three paths share one helper, so they share one event order too."""

    async def test_purge_events_are_commit_then_unlink_then_cache_drop(
        self, db_session, monkeypatch
    ) -> None:
        events: list[str] = []
        entry_id, path = await _entry_with_media_file(db_session, "purge-helper/order.png")

        real_commit = db_session.commit

        async def traced_commit() -> None:
            events.append("commit")
            await real_commit()

        monkeypatch.setattr(db_session, "commit", traced_commit)

        real_unlink = Path.unlink

        def traced_unlink(p: Path) -> None:
            events.append("unlink")
            real_unlink(p)

        monkeypatch.setattr(Path, "unlink", traced_unlink)

        def traced_cache_drop(self: Any, entry_id: int) -> None:
            events.append(f"cache:{entry_id}")

        monkeypatch.setattr(EntryService, "_drop_from_semantic_cache", traced_cache_drop)

        await EntryService(db_session).purge(entry_id)

        assert events == ["commit", "unlink", f"cache:{entry_id}"], (
            "rows die at the commit, files only afterwards, cache last"
        )
        assert not path.exists()


async def test_entry_purge_unlinks_cached_thumbnails(db_session) -> None:
    """Thumbnails/posters of every size and flavour go with the purged entry."""
    from app.services.media_service import MediaService

    entry_id, _path = await _entry_with_media_file(db_session, "purge-helper/thumbs.png")
    media = (await db_session.execute(select(Media).where(Media.entry_id == entry_id))).scalar_one()
    thumbs = MediaService.all_thumb_paths(media)
    for thumb in thumbs:
        thumb.parent.mkdir(parents=True, exist_ok=True)
        thumb.write_bytes(b"webp")
    await _soft_delete(db_session, entry_id)

    await EntryService(db_session).purge(entry_id)

    assert [t for t in thumbs if t.exists()] == []
