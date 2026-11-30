"""T57 — monthly/yearly recurrence expansion jumps to the query window.

The pre-fix branches iterated from the series anchor (``months_from_anchor
= 0`` / ``year = start.year``), spending one slot of the
``_MAX_SERIES_ITERATIONS`` budget per skipped past month/year. A far-past
DTSTART — the ICS importer does no date-bounds validation — could exhaust
the 2000-iteration cap before the walk ever reached the queried window and
silently drop every occurrence inside it. Daily/weekly already jumped; these
tests pin the same jump for monthly/yearly and the cap's log-don't-raise
contract.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.event import Event
from app.services.event_service import EventService

# 2400 months between DTSTART and the window: past the 2000-iteration cap, so
# the pre-fix walk died at ~year 1992 and never reached the 2026 window.
_FAR_PAST_MONTHLY_START = datetime(1826, 6, 15, 9, 0)
# 2000 years between DTSTART and the window: exactly the cap — the pre-fix
# yearly walk's 2000th iteration was the year *before* the window.
_FAR_PAST_YEARLY_START = datetime(26, 6, 15, 9, 0)


def make_event(**overrides: object) -> Event:
    base: dict[str, object] = dict(
        id=1,
        title="Old series",
        start_at=datetime(2016, 6, 15, 9, 0),
        end_at=None,
        all_day=False,
        recurrence=None,
        interval=1,
    )
    base.update(overrides)
    return Event(**base)  # type: ignore[arg-type]


def starts(event: Event, window_start: datetime, window_end: datetime) -> list[datetime]:
    return [
        occ.occurrence_start
        for occ in EventService.expand_occurrences(event, window_start, window_end)
    ]


class TestMonthlyJump:
    def test_ten_year_old_dtstart_fires_inside_the_window(self) -> None:
        event = make_event(recurrence="monthly")
        occ = starts(event, datetime(2026, 11, 1), datetime(2026, 12, 1))
        assert occ == [datetime(2026, 11, 15, 9, 0)]

    def test_far_past_dtstart_reaches_the_window(self) -> None:
        """The regression: 2400 anchor-to-window months > the 2000 cap.

        The pre-fix code silently truncated here — no occurrence, no log.
        """
        event = make_event(recurrence="monthly", start_at=_FAR_PAST_MONTHLY_START)
        occ = starts(event, datetime(2026, 6, 1), datetime(2026, 7, 1))
        assert occ == [datetime(2026, 6, 15, 9, 0)]

    def test_jump_keeps_the_interval_alignment(self) -> None:
        """Every 3rd month from the anchor — the jump must not drift the grid."""
        event = make_event(recurrence="monthly", start_at=datetime(2020, 1, 15, 9, 0), interval=3)
        occ = starts(event, datetime(2026, 10, 1), datetime(2027, 2, 1))
        assert occ == [datetime(2026, 10, 15, 9, 0), datetime(2027, 1, 15, 9, 0)]

    def test_occurrences_before_window_start_are_still_filtered(self) -> None:
        # The window starts on the 20th, so the 15th of the window's own month
        # is skipped, exactly as the walked-out version did.
        event = make_event(recurrence="monthly")
        occ = starts(event, datetime(2026, 11, 20), datetime(2026, 12, 20))
        assert occ == [datetime(2026, 12, 15, 9, 0)]

    def test_window_before_the_anchor_still_walks_from_the_anchor(self) -> None:
        event = make_event(recurrence="monthly", start_at=datetime(2026, 6, 15, 9, 0))
        assert starts(event, datetime(2026, 1, 1), datetime(2026, 3, 1)) == []


class TestYearlyJump:
    def test_ten_year_old_dtstart_fires_inside_the_window(self) -> None:
        event = make_event(recurrence="yearly")
        occ = starts(event, datetime(2026, 1, 1), datetime(2027, 1, 1))
        assert occ == [datetime(2026, 6, 15, 9, 0)]

    def test_far_past_dtstart_reaches_the_window(self) -> None:
        """2000 anchor-to-window years: the pre-fix walk stopped one year short."""
        event = make_event(recurrence="yearly", start_at=_FAR_PAST_YEARLY_START)
        occ = starts(event, datetime(2026, 1, 1), datetime(2027, 1, 1))
        assert occ == [datetime(2026, 6, 15, 9, 0)]

    def test_jump_keeps_the_interval_alignment(self) -> None:
        event = make_event(recurrence="yearly", start_at=datetime(2018, 6, 15, 9, 0), interval=2)
        occ = starts(event, datetime(2026, 1, 1), datetime(2030, 1, 1))
        assert occ == [datetime(2026, 6, 15, 9, 0), datetime(2028, 6, 15, 9, 0)]


class TestCapContract:
    def test_cap_hit_logs_a_warning_and_never_raises(self, caplog) -> None:
        """A ~7-year daily window exceeds the 2000-slot budget: log and return
        the materialised prefix rather than raising (one bad row must not
        break the calendar fetch)."""
        event = make_event(id=42, recurrence="daily")
        window_start, window_end = datetime(2026, 1, 1), datetime(2033, 1, 1)
        with caplog.at_level(logging.WARNING, logger="app.services.event_service"):
            occ = starts(event, window_start, window_end)

        assert len(occ) == 2000, "the budget itself, not the window, bounds the result"
        assert occ[0] == datetime(2026, 1, 1, 9, 0)
        assert occ[-1] == datetime(2026, 1, 1, 9, 0) + timedelta(days=1999)
        warning = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert any("2000-iteration cap" in r.message for r in warning), (
            "the cap must be reported, not silently truncating"
        )
        hit = next(r for r in warning if "2000-iteration cap" in r.message)
        assert "42" in hit.message and str(window_start) in hit.message, (
            "the warning must name the event id and the window"
        )


class TestDbRoundTrip:
    """list_occurrences (DB prefilter + expansion) with a far-past DTSTART."""

    async def test_old_series_returns_occurrences_in_a_recent_window(
        self, db_session: AsyncSession
    ) -> None:
        db_session.add(
            Event(
                title="imported from a bad ICS",
                start_at=datetime(1816, 6, 15, 9, 0),
                recurrence="monthly",
                interval=1,
            )
        )
        db_session.add(
            Event(
                title="plain old monthly",
                start_at=datetime(2016, 11, 15, 9, 0),
                recurrence="monthly",
                interval=1,
            )
        )
        await db_session.commit()

        occurrences = await EventService(db_session).list_occurrences(
            datetime(2026, 11, 1), datetime(2026, 12, 1)
        )
        starts_in_window = [o.occurrence_start for o in occurrences]
        assert datetime(2026, 11, 15, 9, 0) in starts_in_window
        assert datetime(1816, 6, 15, 9, 0) not in starts_in_window
