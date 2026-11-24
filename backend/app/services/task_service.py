"""TaskService — CRUD, tree reorder/reparent, restorable subtree trash."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import NotFoundError, ValidationError
from app.models.task import TASK_STATUSES, Task
from app.schemas.task import TaskCreate, TaskReorder, TaskUpdate

logger = logging.getLogger(__name__)


class TaskService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    # ── CRUD ─────────────────────────────────────────────────────────────

    async def create(self, data: TaskCreate) -> Task:
        if data.parent_id is not None:
            await self._require_live_task(data.parent_id)
        position = await self._next_position(data.parent_id)
        task = Task(
            title=data.title,
            notes=data.notes,
            status=data.status,
            priority=data.priority,
            start_date=data.start_date,
            due_date=data.due_date,
            progress=data.progress,
            parent_id=data.parent_id,
            linked_entity_type=data.linked_entity_type,
            linked_entity_id=data.linked_entity_id,
            position=position,
            # A subtask of a done parent starts done-adjacent in EPIM; keep v1
            # simple: every new task starts in its requested status as-is.
            completed_at=datetime.now(timezone.utc) if data.status == "done" else None,
        )
        self.db.add(task)
        await self.db.commit()
        await self.db.refresh(task)
        return task

    async def get(self, task_id: int, *, include_deleted: bool = True) -> Task:
        result = await self.db.execute(select(Task).where(Task.id == task_id))
        task = result.scalar_one_or_none()
        if not task or (task.is_deleted and not include_deleted):
            raise NotFoundError(f"Task {task_id} not found")
        return task

    async def list_tasks(
        self,
        *,
        status: str | None = None,
        include_done: bool = True,
        include_deleted: bool = False,
    ) -> list[Task]:
        """All tasks ordered parent→child; the client assembles the tree.

        ``status`` filters to one Kanban stage; done tasks drop out unless
        ``include_done`` (the Smart-List "Completed" needs them).
        """
        q = select(Task).order_by(Task.position, Task.id)
        if not include_deleted:
            q = q.where(Task.is_deleted == False)  # noqa: E712
        if status is not None:
            if status not in TASK_STATUSES:
                raise ValidationError(f"Unknown status {status!r} (one of {TASK_STATUSES})")
            q = q.where(Task.status == status)
        elif not include_done:
            q = q.where(Task.status != "done")
        return list((await self.db.execute(q)).scalars().all())

    async def update(self, task_id: int, data: TaskUpdate) -> Task:
        task = await self.get(task_id)
        for name in ("title", "notes", "priority", "start_date", "due_date"):
            value = getattr(data, name)
            if value is not None:
                setattr(task, name, value)
        if data.progress is not None:
            task.progress = data.progress
        # parent_id: explicit null promotes to root; a real id reparents
        # (cycle-guarded). model_fields_set distinguishes absent from null.
        if "parent_id" in data.model_fields_set:
            if data.parent_id is not None:
                if data.parent_id == task_id:
                    raise ValidationError("A task cannot be its own parent")
                if await self._would_create_cycle(task_id, data.parent_id):
                    raise ValidationError("A task cannot be nested under one of its own children")
                await self._require_live_task(data.parent_id)
                task.position = await self._next_position(data.parent_id)
            task.parent_id = data.parent_id
        # Link fields: explicit null clears; absent leaves as-is.
        if "linked_entity_type" in data.model_fields_set:
            task.linked_entity_type = data.linked_entity_type
            task.linked_entity_id = data.linked_entity_id
        elif data.linked_entity_id is not None:
            task.linked_entity_id = data.linked_entity_id
        # Status transition drives completed_at — the one source of truth.
        if data.status is not None:
            task.status = data.status
            task.completed_at = datetime.now(timezone.utc) if data.status == "done" else None
        await self.db.commit()
        await self.db.refresh(task)
        return task

    async def delete(self, task_id: int) -> int:
        """Soft delete the task **and its subtree** (restorable trash).

        Returns the number of rows stowed. Descendants share the deleted_at
        stamp so the retention sweep treats the subtree as one unit.
        """
        task = await self.get(task_id)
        ids = await self._subtree_ids(task_id)
        now = datetime.now(timezone.utc)
        await self.db.execute(
            update(Task)
            .where(Task.id.in_(ids))
            .values(is_deleted=True, deleted_at=now)
        )
        await self.db.commit()
        await self.db.refresh(task)
        return len(ids)

    async def restore(self, task_id: int) -> Task:
        """Restore the task and its subtree.

        The parent chain is left as-is: restoring a child whose parent is
        still trashed surfaces the child in the tree render as a root orphan
        (client-side tolerance), matching "restore is lossless" — nothing is
        silently re-parented.
        """
        task = await self.get(task_id)
        ids = await self._subtree_ids(task_id, include_deleted_only=True)
        await self.db.execute(
            update(Task)
            .where(Task.id.in_(ids))
            .values(is_deleted=False, deleted_at=None)
        )
        await self.db.commit()
        await self.db.refresh(task)
        return task

    async def purge_expired_trash(self) -> int:
        """Hard-delete tasks soft-deleted past ``TRASH_RETENTION_DAYS``.

        Same contract as the entry/event sweeps: retention 0 disables. Rows
        whose deleted_at is inside the window stay recoverable; expired
        children of a surviving (recently deleted) parent are removed too —
        a half-restorable subtree is worse than a pruned one.
        """
        if settings.TRASH_RETENTION_DAYS <= 0:
            return 0
        cutoff = datetime.now(timezone.utc) - timedelta(days=settings.TRASH_RETENTION_DAYS)
        result = await self.db.execute(
            select(Task.id).where(Task.is_deleted == True, Task.deleted_at < cutoff)  # noqa: E712
        )
        expired = set(result.scalars().all())
        if not expired:
            return 0
        await self.db.execute(Task.__table__.delete().where(Task.id.in_(expired)))
        await self.db.commit()
        logger.info("Purged %d expired task(s) from trash", len(expired))
        return len(expired)

    async def reorder(self, data: TaskReorder) -> int:
        """Apply a drag-drop batch: new parents + fractional positions.

        All-or-nothing (an unknown or deleted id fails the whole batch — the
        client sends the complete dragged view). Every reparent in the batch
        is cycle-checked against the **pre-batch** tree plus the batch's own
        edges, so dragging a parent under its own descendant fails cleanly.
        """
        by_id = {item.id: item for item in data.items}
        rows = (
            (
                await self.db.execute(
                    select(Task).where(
                        Task.id.in_(list(by_id)), Task.is_deleted == False  # noqa: E712
                    )
                )
            )
            .scalars()
            .all()
        )
        found = {t.id for t in rows}
        missing = sorted(set(by_id) - found)
        if missing:
            raise NotFoundError(f"Tasks not found: {', '.join(str(i) for i in missing)}")

        # Validate the batch as a forest: no self-parent, no cycle reachable
        # through existing ancestors or other batch edges.
        new_parent: dict[int, int | None] = {t.id: by_id[t.id].parent_id for t in rows}
        for tid, pid in new_parent.items():
            if pid == tid:
                raise ValidationError(f"Task {tid} cannot be its own parent")
        for tid in new_parent:
            seen: set[int] = set()
            cur: int | None = new_parent[tid]
            while cur is not None and cur not in seen:
                if cur == tid:
                    raise ValidationError(f"Reorder batch nests task {tid} under its own child")
                seen.add(cur)
                # Prefer the batch's own edge; fall back to the stored tree.
                cur = (
                    new_parent[cur]
                    if cur in new_parent
                    else await self._parent_id(cur)
                )

        for task in rows:
            task.parent_id = by_id[task.id].parent_id
            task.position = by_id[task.id].position
        await self.db.commit()
        return len(rows)

    # ── Tree helpers ─────────────────────────────────────────────────────

    async def _require_live_task(self, task_id: int) -> Task:
        task = await self.get(task_id)
        if task.is_deleted:
            raise ValidationError(f"Task {task_id} is in the trash")
        return task

    async def _parent_id(self, task_id: int) -> int | None:
        return (
            await self.db.execute(select(Task.parent_id).where(Task.id == task_id))
        ).scalar_one_or_none()

    async def _would_create_cycle(self, task_id: int, new_parent_id: int) -> bool:
        """True if ``new_parent_id`` sits inside ``task_id``'s descendant set.

        Walk the candidate parent's existing ancestor chain (same shape as the
        NoteFolder guard): nesting under own child/descendant closes a cycle.
        """
        cur: int | None = new_parent_id
        seen: set[int] = set()
        while cur is not None and cur not in seen:
            if cur == task_id:
                return True
            seen.add(cur)
            cur = await self._parent_id(cur)
        return False

    async def _next_position(self, parent_id: int | None) -> float:
        """One past the current max sibling position (append at the end)."""
        q = select(func.coalesce(func.max(Task.position), 0)).where(
            Task.parent_id == parent_id  # type: ignore[arg-type]
        )
        return float((await self.db.execute(q)).scalar_one()) + 1.0

    async def _subtree_ids(
        self, task_id: int, *, include_deleted_only: bool = False
    ) -> set[int]:
        """The task plus all descendants, BFS over parent_id.

        ``include_deleted_only`` (restore path) limits the walk to soft-deleted
        rows so restoring one branch never resurrects a sibling branch the
        user deleted separately.
        """
        ids = {task_id}
        frontier = [task_id]
        while frontier:
            rows = (
                await self.db.execute(
                    select(Task.id).where(Task.parent_id.in_(frontier))  # type: ignore[arg-type]
                )
            ).scalars().all()
            new = {r for r in rows if r not in ids}
            ids |= new
            frontier = list(new)
        if include_deleted_only:
            rows = (
                await self.db.execute(
                    select(Task.id).where(
                        Task.id.in_(list(ids)), Task.is_deleted == True  # noqa: E712
                    )
                )
            ).scalars().all()
            return set(rows)
        return ids
