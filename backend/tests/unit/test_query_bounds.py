"""T58 — bounded queries: tombstone cap.

``sync_service.changes`` caps the tombstone batch at 500, oldest-first so the
phone can page on with the returned ``tombstone_cursor`` (previously one
response loaded every tombstone).
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.sync import SyncTombstone
from app.services import sync_service

_TRASH_CAP = 500


class TestTombstoneCap:
    async def test_changes_tombstone_batch_is_capped_and_resumable(
        self, db_session: AsyncSession
    ) -> None:
        # Non-zero microseconds keep the cursor round-trip exact: SQLite's
        # DATETIME bind always writes ".ffffff", so whole-second values would
        # re-match the boundary row on the next page (pre-existing protocol
        # behavior, not what this test is about).
        base = datetime(2026, 1, 1)
        db_session.add_all(
            SyncTombstone(
                entity="media",
                entity_id=i,
                uuid=f"cap-{i:04d}",
                deleted_at=base + timedelta(minutes=i, microseconds=1),
            )
            for i in range(_TRASH_CAP + 100)
        )
        await db_session.commit()

        result = await sync_service.changes(db_session, "", "entries")
        page_one: list[dict[str, Any]] = result["tombstones"]
        assert len(page_one) == _TRASH_CAP, "the pull must not drag 600 tombstones at once"
        stamps = [t["deleted_at"] for t in page_one]
        assert stamps == sorted(stamps), "oldest first — the cursor can resume from the last"
        assert result["tombstone_cursor"], "an empty item page returns the tombstone cursor"

        # The phone pages on with the returned cursor; everything arrives.
        pulled: list[dict[str, Any]] = list(page_one)
        cursor: str = result["tombstone_cursor"]
        for _ in range(10):
            nxt = await sync_service.changes(db_session, cursor, "entries")
            pulled.extend(nxt["tombstones"])
            if not nxt["tombstones"]:
                break
            cursor = nxt["tombstone_cursor"]

        assert {t["uuid"] for t in pulled} == {
            f"cap-{i:04d}" for i in range(_TRASH_CAP + 100)
        }, "capping the batch must not strand the backlog"
