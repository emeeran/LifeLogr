"""Task ORM model — hierarchical tasks with Kanban-style status stages.

EPIM-shaped (docs/epim/tasks-ui.md): tree via ``parent_id`` (acyclic, guarded
in the service), sibling order via fractional ``position``, status stages
(todo/in_progress/done) driving the Kanban columns, and priority tiers.
Soft delete is restorable trash — deleting a task stows its whole subtree and
restore brings it back losslessly.
"""

from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from sqlalchemy import DateTime, Float, ForeignKey, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

TASK_STATUSES = ("todo", "in_progress", "done")
TASK_PRIORITIES = ("low", "normal", "high", "highest")


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        Index("ix_tasks_parent", "parent_id"),
        Index("ix_tasks_status", "status"),
        Index("ix_tasks_deleted", "is_deleted"),
        Index("ix_tasks_due", "due_date"),
        # Keyset-pull ordering (mobile sync): the incremental pull walks
        # (updated_at, id) — keep it an index walk, not a scan+sort per page.
        Index("ix_tasks_updated", "updated_at", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # Mobile-sync identity (docs/plans/sync-protocol.md §2): 32-hex, set on
    # insert (plan D4 — registered up front, unlike the reminders backfill).
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: uuid4().hex, unique=True, nullable=True
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    notes: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="todo", nullable=False)
    priority: Mapped[str] = mapped_column(String(20), default="normal", nullable=False)
    start_date: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    due_date: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Set/cleared by the service on status transitions — never written directly.
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Kanban card progress %, EPIM-style (0–100); NULL = no progress tracking.
    progress: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Tree: self-FK with SET NULL on hard delete — a purged parent's children
    # become roots instead of vanishing (soft delete keeps them restorable).
    parent_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True
    )
    # Sibling ordering; fractional values let a drag land between two rows.
    position: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    # Assignment (plan D6): soft link to an entry or note. Polymorphic on
    # purpose — no DB FK, so entry/note purges must clear these explicitly
    # (EntryService._bulk_delete_children does).
    linked_entity_type: Mapped[str | None] = mapped_column(String(10), nullable=True)
    linked_entity_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_deleted: Mapped[bool] = mapped_column(default=False, nullable=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now(), nullable=False
    )
