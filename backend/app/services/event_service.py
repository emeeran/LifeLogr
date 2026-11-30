"""EventService — CRUD, windowed recurrence expansion, restorable trash."""

from __future__ import annotations

import calendar
import logging
import math
from datetime import date, datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import NotFoundError, ValidationError
from app.models.event import Event
from app.schemas.event import EventCreate, EventOccurrence, EventUpdate

logger = logging.getLogger(__name__)

# Recurring series expand only inside the queried window, but a pathological
# interval=1 daily series with a far `until` still gets a hard iteration cap
# per event so a bad row can't stall a month fetch (plan risk: expansion cost).
# Hitting it logs (never raises — one bad row must not break the fetch) and
# returns what was materialised; see the warning after the branch chain.
_MAX_SERIES_ITERATIONS = 2000

# Trash listings are a "recent deletions" view: cap the query (newest first,
# matching the deletion-order sort) so a runaway soft-delete loop can't drag
# an unbounded row set into one response.
_TRASH_LIST_CAP = 500

_WEEKDAY_TOKENS = {"0", "1", "2", "3", "4", "5", "6"}


def _parse_weekdays(weekdays: str | None) -> set[int]:
    if not weekdays:
        return set()
    tokens = {t.strip() for t in weekdays.split(",") if t.strip()}
    bad = tokens - _WEEKDAY_TOKENS
    if bad:
        raise ValidationError(f"Invalid weekday tokens: {sorted(bad)} (0=Mon..6=Sun)")
    return {int(t) for t in tokens}


def _ics_escape(value: str) -> str:
    """RFC 5545 §3.3.11 TEXT escaping, on one line (newlines → \\n)."""
    return (
        value.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


class EventService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    # -- CRUD ------------------------------------------------------------

    async def create(self, data: EventCreate) -> Event:
        event = Event(
            title=data.title,
            description=data.description,
            start_at=data.start_at,
            end_at=data.end_at,
            all_day=data.all_day,
            color=data.color,
            recurrence=data.recurrence,
            interval=data.interval,
            weekdays=data.weekdays,
            until=data.until,
            notify_at=data.notify_at,
        )
        self.db.add(event)
        await self.db.commit()
        await self.db.refresh(event)
        return event

    async def get(self, event_id: int, *, include_deleted: bool = True) -> Event:
        result = await self.db.execute(select(Event).where(Event.id == event_id))
        event = result.scalar_one_or_none()
        if not event or (event.is_deleted and not include_deleted):
            raise NotFoundError(f"Event {event_id} not found")
        return event

    async def update(self, event_id: int, data: EventUpdate) -> Event:
        event = await self.get(event_id)
        # Non-nullable fields: present-and-non-null wins.
        for name in ("title", "start_at", "all_day", "interval"):
            value = getattr(data, name)
            if value is not None:
                setattr(event, name, value)
        # Nullable fields: "absent" (leave as-is) must stay distinct from
        # "explicit null" (clear it), same as Reminder.event_date. Without
        # this gate, a PATCH sending end_at: null (single-point events) or
        # an emptied description/colour could never take effect.
        for name in ("description", "end_at", "color", "notify_at",
                     "recurrence", "weekdays", "until"):
            if name in data.model_fields_set:
                setattr(event, name, getattr(data, name))
        if event.end_at is not None and event.end_at < event.start_at:
            raise ValidationError("end_at must not be before start_at")
        await self.db.commit()
        await self.db.refresh(event)
        return event

    async def delete(self, event_id: int) -> None:
        """Soft delete — restorable trash, no file unlinking involved."""
        event = await self.get(event_id)
        event.is_deleted = True
        event.deleted_at = datetime.now(timezone.utc)
        await self.db.commit()

    async def restore(self, event_id: int) -> Event:
        event = await self.get(event_id)
        event.is_deleted = False
        event.deleted_at = None
        await self.db.commit()
        await self.db.refresh(event)
        return event

    async def list_deleted(self) -> list[Event]:
        """Soft-deleted events (trash view), newest deletion first.

        Capped at ``_TRASH_LIST_CAP`` rows, newest-first to match the
        deletion-order sort — the trash UI is a recent-deletions view, not a
        full archive browser.
        """
        result = await self.db.execute(
            select(Event)
            .where(Event.is_deleted == True)  # noqa: E712
            .order_by(Event.deleted_at.desc())
            .limit(_TRASH_LIST_CAP)
        )
        return list(result.scalars().all())

    async def purge_expired_trash(self) -> int:
        """Hard-delete events soft-deleted past ``TRASH_RETENTION_DAYS``.

        Same contract as ``EntryService.purge_expired_trash``: a retention
        setting of 0 disables the sweep entirely.
        """
        if settings.TRASH_RETENTION_DAYS <= 0:
            return 0
        cutoff = datetime.now(timezone.utc) - timedelta(days=settings.TRASH_RETENTION_DAYS)
        result = await self.db.execute(
            select(Event).where(Event.is_deleted.is_(True), Event.deleted_at < cutoff)
        )
        expired = list(result.scalars().all())
        for event in expired:
            await self.db.delete(event)
        if expired:
            await self.db.commit()
            logger.info("Purged %d expired event(s) from trash", len(expired))
        return len(expired)

    # -- ICS import / export (T1.7) --------------------------------------

    async def import_ics(self, content: str) -> dict[str, Any]:
        """Import VEVENTs from ICS text.

        RRULEs map onto LifeLogr's recurrence columns where they fit
        (daily/weekly/monthly/yearly + interval + BYDAY + UNTIL); anything
        else imports as a one-time occurrence and is reported in warnings.
        """
        from app.services.ics_service import parse_ics

        parsed = parse_ics(content, include_rrule=True)
        warnings = list(parsed["warnings"])
        imported = 0
        for item in parsed["events"]:
            rrule = item.get("rrule") or None
            recurrence = rrule["freq"] if rrule else None
            weekdays = rrule.get("weekdays") if rrule else None
            until = date.fromisoformat(rrule["until"]) if rrule and rrule.get("until") else None
            start = datetime.fromisoformat(item["start"])
            end = datetime.fromisoformat(item["end"]) if item["end"] else None
            if end is not None and end < start:
                end = None
                warnings.append(f"Skipped an unreadable end date on {item['summary']!r}.")
            self.db.add(
                Event(
                    title=item["summary"],
                    description=item["description"],
                    start_at=start,
                    end_at=end,
                    all_day=bool(item["all_day"]),
                    recurrence=recurrence,
                    interval=rrule["interval"] if rrule else 1,
                    weekdays=weekdays,
                    until=until,
                )
            )
            imported += 1
        if imported:
            await self.db.commit()
        return {"imported": imported, "warnings": warnings}

    async def export_ics(self) -> str:
        """Render every non-deleted event as ICS text (RFC 5545, CRLF lines)."""
        result = await self.db.execute(
            select(Event)
            .where(Event.is_deleted.is_(False))
            .order_by(Event.start_at)
        )
        events = list(result.scalars().all())

        lines = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//LifeLogr//Calendar//EN",
        ]
        for e in events:
            lines.append("BEGIN:VEVENT")
            lines.append(f"UID:{e.uuid or f'lifelogr-event-{e.id}'}@lifelogr.local")
            lines.append(f"DTSTAMP:{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}")
            lines.append(
                f"SUMMARY:{_ics_escape(e.title)}"
            )
            if e.description:
                lines.append(f"DESCRIPTION:{_ics_escape(e.description)}")
            if e.all_day:
                lines.append(f"DTSTART;VALUE=DATE:{e.start_at.strftime('%Y%m%d')}")
                if e.end_at is not None:
                    # DTEND for all-day VEVENTs is exclusive — add a day.
                    lines.append(
                        f"DTEND;VALUE=DATE:{(e.end_at + timedelta(days=1)).strftime('%Y%m%d')}"
                    )
            else:
                lines.append(f"DTSTART:{e.start_at.strftime('%Y%m%dT%H%M%S')}")
                if e.end_at is not None:
                    lines.append(f"DTEND:{e.end_at.strftime('%Y%m%dT%H%M%S')}")
            if e.recurrence:
                rrule = f"RRULE:FREQ={e.recurrence.upper()}"
                if e.interval != 1:
                    rrule += f";INTERVAL={e.interval}"
                if e.weekdays:
                    names = {0: "MO", 1: "TU", 2: "WE", 3: "TH", 4: "FR", 5: "SA", 6: "SU"}
                    rrule += ";BYDAY=" + ",".join(
                        names[int(d)] for d in e.weekdays.split(",") if d.strip().isdigit()
                    )
                if e.until:
                    rrule += f";UNTIL={e.until.strftime('%Y%m%d')}"
                lines.append(rrule)
            lines.append("END:VEVENT")
        lines.append("END:VCALENDAR")
        return "\r\n".join(lines) + "\r\n"

    # -- Range fetch with recurrence expansion ---------------------------

    async def list_occurrences(
        self, window_start: datetime, window_end: datetime
    ) -> list[EventOccurrence]:
        """All occurrences starting within [window_start, window_end).

        Deleted events are excluded. The DB prefilter pulls events whose
        series *could* overlap the window (a recurring series starting before
        the window still fires inside it), then expansion narrows precisely.
        """
        result = await self.db.execute(
            select(Event)
            .where(
                Event.is_deleted.is_(False),
                Event.start_at < window_end,
                (Event.until.is_(None)) | (Event.until >= window_start.date()),
            )
            .order_by(Event.start_at)
        )
        occurrences: list[EventOccurrence] = []
        for event in result.scalars().all():
            occurrences.extend(self.expand_occurrences(event, window_start, window_end))
        occurrences.sort(key=lambda o: o.occurrence_start)
        return occurrences

    @staticmethod
    def expand_occurrences(
        event: Event, window_start: datetime, window_end: datetime
    ) -> list[EventOccurrence]:
        """Materialise the event's occurrences starting inside the window.

        Pure/static so the UI-facing list and unit tests share one engine.
        All datetimes are naive local, matching every existing model.
        """
        duration = (event.end_at - event.start_at) if event.end_at else timedelta(0)
        until_dt = (
            datetime.combine(event.until, datetime.max.time()) if event.until else None
        )

        def occ(start: datetime) -> EventOccurrence:
            return EventOccurrence(
                event_id=event.id,
                title=event.title,
                color=event.color,
                all_day=bool(event.all_day),
                occurrence_start=start,
                occurrence_end=start + duration if duration else None,
            )

        if not event.recurrence:
            if window_start <= event.start_at < window_end:
                return [occ(event.start_at)]
            return []

        interval = max(1, event.interval or 1)
        out: list[EventOccurrence] = []

        def within(candidate: datetime) -> bool:
            # RFC 5545: no occurrence precedes DTSTART — the weekly grid's
            # anchor week can otherwise yield earlier BYDAY days.
            return (
                candidate >= event.start_at
                and window_start <= candidate < window_end
                and (until_dt is None or candidate <= until_dt)
            )

        iterations = 0

        def budget() -> bool:
            nonlocal iterations
            iterations += 1
            return iterations <= _MAX_SERIES_ITERATIONS

        if event.recurrence == "daily":
            step = timedelta(days=interval)
            candidate = event.start_at
            if candidate < window_start:
                # Direct jump to the window instead of stepping across years.
                candidate += step * math.ceil((window_start - candidate) / step)
            while candidate < window_end and budget():
                if within(candidate):
                    out.append(occ(candidate))
                candidate += step

        elif event.recurrence == "weekly":
            weekdays = _parse_weekdays(event.weekdays) or {event.start_at.weekday()}
            # Anchor the week grid on the series' start week (Monday-based),
            # so interval=2 means "every 2nd week from the anchor week".
            anchor_monday = (
                event.start_at - timedelta(days=event.start_at.weekday())
            ).date()
            week = max(
                anchor_monday,
                (window_start - timedelta(days=window_start.weekday())).date(),
            )
            while week <= window_end.date() and budget():
                if ((week - anchor_monday).days // 7) % interval == 0:
                    for wd in sorted(weekdays):
                        day_occ = datetime.combine(
                            week + timedelta(days=wd), event.start_at.time()
                        )
                        if within(day_occ):
                            out.append(occ(day_occ))
                week += timedelta(weeks=1)

        elif event.recurrence == "monthly":
            # Same day-of-month; months lacking the day are skipped, not
            # clamped (Jan 31 → no Feb 28 drift).
            # Jump straight to the window's month (the same direct jump the
            # daily branch does) instead of stepping from the anchor: every
            # skipped past month burns one iteration of the budget, so a
            # far-past DTSTART (ICS import does no date bounds validation)
            # could exhaust the cap before the walk ever reaches the window
            # and silently drop occurrences inside it.
            months_to_window = (window_start.year - event.start_at.year) * 12 + (
                window_start.month - event.start_at.month
            )
            months_from_anchor = (
                math.ceil(months_to_window / interval) * interval
                if months_to_window > 0
                else 0
            )
            while budget():
                year = event.start_at.year + (
                    event.start_at.month - 1 + months_from_anchor
                ) // 12
                month = (event.start_at.month - 1 + months_from_anchor) % 12 + 1
                if date(year, month, 1) > window_end.date():
                    break
                if event.start_at.day <= calendar.monthrange(year, month)[1]:
                    day_occ = datetime.combine(
                        date(year, month, event.start_at.day), event.start_at.time()
                    )
                    if within(day_occ):
                        out.append(occ(day_occ))
                months_from_anchor += interval

        elif event.recurrence == "yearly":
            # Same direct jump as monthly: start at the first series year that
            # can reach the window, not at the anchor year.
            years_to_window = window_start.year - event.start_at.year
            year = (
                event.start_at.year + math.ceil(years_to_window / interval) * interval
                if years_to_window > 0
                else event.start_at.year
            )
            while year <= window_end.year and budget():
                try:
                    day_occ = datetime.combine(
                        date(year, event.start_at.month, event.start_at.day),
                        event.start_at.time(),
                    )
                except ValueError:
                    # Feb 29 in a non-leap year — skip, don't clamp.
                    day_occ = None
                if day_occ is not None and within(day_occ):
                    out.append(occ(day_occ))
                year += interval

        else:
            logger.warning(
                "Event %s has unknown recurrence %r — treated as one-shot",
                event.id,
                event.recurrence,
            )
            if window_start <= event.start_at < window_end:
                return [occ(event.start_at)]
            return []

        if iterations > _MAX_SERIES_ITERATIONS:
            # Budget exhausted (a window far larger than the cap, or a series
            # the jumps can't help): name the event and the window, never
            # raise — one pathological row must not break the whole fetch.
            logger.warning(
                "Event %s recurrence expansion hit the %d-iteration cap for "
                "window [%s, %s) — occurrences inside the window may be truncated",
                event.id,
                _MAX_SERIES_ITERATIONS,
                window_start,
                window_end,
            )
        return out
