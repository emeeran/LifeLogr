"""Event ORM model — calendar events.

Events subsume the legacy one-shot reminders: an event with ``notify_at``
set is the notification-bearing case the old ``Reminder.event_date`` rows
covered. Recurring events replace the old weekly ``days_of_week`` shape with
an interval/unit model (plan doc D5).
"""

from __future__ import annotations

from datetime import date, datetime
from uuid import uuid4

from sqlalchemy import Boolean, Date, DateTime, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class Event(Base):
    __tablename__ = "events"
    __table_args__ = (
        # Range queries fetch a [from, to] window and expand recurrence inside
        # it; start_at orders the occurrences, until bounds the series scan.
        Index("ix_events_window", "start_at", "until"),
        Index("ix_events_deleted", "is_deleted"),
        # Keyset-pull ordering (mobile sync): the incremental pull walks
        # (updated_at, id) — keep it an index walk, not a scan+sort per page.
        Index("ix_events_updated", "updated_at", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # Mobile-sync identity (docs/plans/sync-protocol.md §2): 32-hex, set on
    # insert; NULL allowed on legacy rows until a migration backfills.
    # Registered now (plan D4) so events never need the backfill reminders did.
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: uuid4().hex, unique=True, nullable=True
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(String, nullable=True)
    start_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    end_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    all_day: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Category colour, EPIM-style (block colour = category swatch). NULL falls
    # back to the UI's default event colour.
    color: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # Recurrence: None = one-shot; else 'daily' | 'weekly' | 'monthly' |
    # 'yearly'. ``interval`` steps the unit; ``weekdays`` ('0'..'6', 0=Mon,
    # comma-separated) applies to weekly only; ``until`` (inclusive) ends the
    # series. No per-occurrence exceptions in v1 (plan D5).
    recurrence: Mapped[str | None] = mapped_column(String(10), nullable=True)
    interval: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    weekdays: Mapped[str | None] = mapped_column(String(13), nullable=True)
    until: Mapped[date | None] = mapped_column(Date, nullable=True)
    # Absorbs the reminder notification (T1.6): when set, the scheduler arms a
    # one-shot desktop notification at this time.
    notify_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Set when the notification actually fired (or was skipped as stale by the
    # catch-up sweep) — prevents re-arming the job and repeat catch-up fires.
    notified_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Soft delete is restorable trash (AGENTS.md convention), same pair as
    # entries/notes so the trash sweep treats events uniformly.
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now(), nullable=False
    )
