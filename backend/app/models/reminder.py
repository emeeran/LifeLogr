
"""Reminder ORM model — scheduled journaling reminders."""

from __future__ import annotations

from uuid import uuid4

from datetime import date, datetime, time

from sqlalchemy import Boolean, Date, DateTime, String, Time, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class Reminder(Base):
    __tablename__ = "reminders"

    id: Mapped[int] = mapped_column(primary_key=True)
    # Mobile-sync identity (docs/plans/sync-protocol.md §2): 32-hex, set on
    # insert; NULL allowed on legacy rows until the migration backfills.
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: __import__("uuid").uuid4().hex, unique=True, nullable=True
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    reminder_time: Mapped[time] = mapped_column(Time, nullable=False)
    days_of_week: Mapped[str] = mapped_column(String(20), default="1,2,3,4,5", nullable=False)
    # One-shot event: when set, the reminder fires once at this date +
    # reminder_time (DateTrigger), then auto-pauses; days_of_week is ignored.
    # NULL keeps the legacy weekly-recurring behaviour.
    event_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    last_fired_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now(), nullable=False
    )
