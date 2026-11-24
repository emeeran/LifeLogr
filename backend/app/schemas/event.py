"""Pydantic schemas for calendar events."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

RecurrenceUnit = Literal["daily", "weekly", "monthly", "yearly"]


class EventCreate(BaseModel):
    """Create a calendar event.

    Leave ``recurrence`` null for a one-shot event; set ``weekdays`` only for
    weekly recurrence (comma-separated day numbers, 0=Mon..6=Sun).
    """

    title: str = Field(max_length=255)
    description: str | None = Field(default=None, max_length=100_000)
    start_at: datetime
    end_at: datetime | None = None
    all_day: bool = False
    color: str | None = Field(default=None, max_length=20)
    recurrence: RecurrenceUnit | None = None
    interval: int = Field(default=1, ge=1, le=1000)
    weekdays: str | None = Field(default=None, max_length=13)
    until: date | None = None
    notify_at: datetime | None = None

    @model_validator(mode="after")
    def _validate_shape(self) -> EventCreate:
        if self.end_at is not None and self.end_at < self.start_at:
            raise ValueError("end_at must not be before start_at")
        if self.recurrence is None and (self.weekdays is not None or self.until is not None):
            raise ValueError("weekdays/until require recurrence to be set")
        if self.weekdays is not None:
            if self.recurrence != "weekly":
                raise ValueError("weekdays applies only to weekly recurrence")
            for token in self.weekdays.split(","):
                if token not in {"0", "1", "2", "3", "4", "5", "6"}:
                    raise ValueError(f"invalid weekday token {token!r} (0=Mon..6=Sun)")
        return self


class EventUpdate(BaseModel):
    """Update an event.

    ``recurrence``/``weekdays``/``until`` accept an explicit ``null`` to clear
    the recurrence (model_fields_set distinguishes absent from explicit null).
    """

    title: str | None = Field(default=None, max_length=255)
    description: str | None = Field(default=None, max_length=100_000)
    start_at: datetime | None = None
    end_at: datetime | None = None
    all_day: bool | None = None
    color: str | None = Field(default=None, max_length=20)
    recurrence: RecurrenceUnit | None = None
    interval: int | None = Field(default=None, ge=1, le=1000)
    weekdays: str | None = Field(default=None, max_length=13)
    until: date | None = None
    notify_at: datetime | None = None

    @model_validator(mode="after")
    def _validate_shape(self) -> EventUpdate:
        for token in (self.weekdays or "").split(","):
            if token and token not in {"0", "1", "2", "3", "4", "5", "6"}:
                raise ValueError(f"invalid weekday token {token!r} (0=Mon..6=Sun)")
        return self


class EventResponse(BaseModel):
    """A stored event row (occurrence-free)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    uuid: str | None
    title: str
    description: str | None
    start_at: datetime
    end_at: datetime | None
    all_day: bool
    color: str | None
    recurrence: RecurrenceUnit | None
    interval: int
    weekdays: str | None
    until: date | None
    notify_at: datetime | None
    notified_at: datetime | None
    is_deleted: bool
    created_at: datetime
    updated_at: datetime


class EventOccurrence(BaseModel):
    """One materialised occurrence of an event inside a query window.

    Non-recurring events yield exactly one; recurring events yield one per
    repetition that starts within the requested [from, to] window.
    """

    event_id: int
    title: str
    color: str | None
    all_day: bool
    occurrence_start: datetime
    occurrence_end: datetime | None
