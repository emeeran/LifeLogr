"""T58 — bounded queries: task list columns, trash listing cap, tombstone cap.

Three per-query bounds that previously loaded unbounded work into one
response/round-trip:

* ``TaskService.list_tasks`` pins its SELECT to the TaskResponse column set
  (``load_only``) — the reorder/tree paths still load full rows;
* ``EventService.list_deleted`` caps the trash listing at 500 newest-first;
* ``sync_service.changes`` caps the tombstone batch at 500, oldest-first so
  the phone can page on with the returned ``tombstone_cursor``.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.event import Event
from app.models.sync import SyncTombstone
from app.models.task import Task
from app.schemas.task import TaskReorder, TaskReorderItem, TaskResponse
from app.services import sync_service
from app.services.event_service import EventService
from app.services.task_service import TaskService

_TRASH_CAP = 500


class TestTaskListColumns:
    async def test_list_tasks_loads_exactly_the_response_columns(
        self, db_session: AsyncSession
    ) -> None:
        root = Task(title="root", notes="root notes", priority="high")
        db_session.add(root)
        await db_session.flush()
        db_session.add(
            Task(title="child", parent_id=root.id, position=2.0, progress=40)
        )
        await db_session.commit()

        tasks = await TaskService(db_session).list_tasks()

        # Validating against TaskResponse touches every shipped field on the
        # returned rows: an attribute load_option forgot would lazy-load and
        # raise MissingGreenlet in the async context, failing right here.
        responses = [TaskResponse.model_validate(t) for t in tasks]
        assert [r.title for r in responses] == ["root", "child"]
        assert responses[0].notes == "root notes"
        assert responses[0].priority == "high"
        assert responses[1].parent_id == root.id
        assert responses[1].progress == 40

    async def test_reorder_still_loads_full_rows(self, db_session: AsyncSession) -> None:
        """The drag-drop path mutates the rows it loads — full objects, no
        load_only (a deferred column write would silently no-op)."""
        a = Task(title="a", position=1.0)
        b = Task(title="b", position=2.0)
        db_session.add_all([a, b])
        await db_session.flush()
        await db_session.commit()

        reordered = await TaskService(db_session).reorder(
            TaskReorder(items=[TaskReorderItem(id=a.id, parent_id=b.id, position=3.5)])
        )
        assert reordered == 1
        fresh = await TaskService(db_session).get(a.id)
        assert fresh.parent_id == b.id
        assert fresh.position == 3.5


class TestEventTrashCap:
    async def test_list_deleted_is_capped_at_500_newest_first(
        self, db_session: AsyncSession
    ) -> None:
        base = datetime(2026, 1, 1, 12, 0, 0)
        db_session.add_all(
            Event(
                title=f"ev{i}",
                start_at=base,
                is_deleted=True,
                deleted_at=base + timedelta(minutes=i),
            )
            for i in range(_TRASH_CAP + 100)
        )
        await db_session.commit()

        listed = await EventService(db_session).list_deleted()

        assert len(listed) == _TRASH_CAP, "600 soft-deleted events must not all come back"
        stamps = [e.deleted_at for e in listed]
        assert stamps == sorted(stamps, reverse=True), "newest-first, matching the sort"
        assert stamps[0] == base + timedelta(minutes=_TRASH_CAP + 99), "the newest made the cut"
        assert base not in stamps, "the oldest 100 were dropped"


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
