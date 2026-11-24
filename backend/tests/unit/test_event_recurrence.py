"""Unit tests for EventService recurrence expansion (pure logic, no DB)."""

from datetime import date, datetime

from app.models.event import Event


def make_event(**overrides) -> Event:
    base = dict(
        id=1,
        title="Standup",
        start_at=datetime(2026, 6, 1, 9, 0),  # a Monday
        end_at=datetime(2026, 6, 1, 9, 30),
        all_day=False,
        recurrence=None,
        interval=1,
    )
    base.update(overrides)
    return Event(**base)


def starts(event: Event, window_start: datetime, window_end: datetime) -> list[datetime]:
    from app.services.event_service import EventService

    return [
        occ.occurrence_start
        for occ in EventService.expand_occurrences(event, window_start, window_end)
    ]


class TestNonRecurring:
    def test_single_occurrence_inside_window(self) -> None:
        event = make_event()
        occ = starts(event, datetime(2026, 6, 1), datetime(2026, 6, 8))
        assert occ == [datetime(2026, 6, 1, 9, 0)]

    def test_outside_window_is_empty(self) -> None:
        event = make_event()
        assert starts(event, datetime(2026, 7, 1), datetime(2026, 7, 8)) == []


class TestDaily:
    def test_interval_one_yields_each_day(self) -> None:
        event = make_event(recurrence="daily")
        occ = starts(event, datetime(2026, 6, 1), datetime(2026, 6, 4))
        assert occ == [
            datetime(2026, 6, 1, 9, 0),
            datetime(2026, 6, 2, 9, 0),
            datetime(2026, 6, 3, 9, 0),
        ]

    def test_interval_three_steps(self) -> None:
        event = make_event(recurrence="daily", interval=3)
        occ = starts(event, datetime(2026, 6, 1), datetime(2026, 6, 10))
        assert occ == [datetime(2026, 6, 1, 9, 0), datetime(2026, 6, 4, 9, 0), datetime(2026, 6, 7, 9, 0)]


class TestWeekly:
    def test_weekday_set_expands_within_week(self) -> None:
        # Mon (0) and Thu (3) of each week.
        event = make_event(recurrence="weekly", weekdays="0,3")
        occ = starts(event, datetime(2026, 6, 1), datetime(2026, 6, 8))
        assert occ == [
            datetime(2026, 6, 1, 9, 0),
            datetime(2026, 6, 4, 9, 0),
        ]

    def test_weekday_set_ignores_series_weekday(self) -> None:
        # Anchor is Monday but only Friday requested.
        event = make_event(recurrence="weekly", weekdays="4")
        occ = starts(event, datetime(2026, 6, 1), datetime(2026, 6, 8))
        assert occ == [datetime(2026, 6, 5, 9, 0)]

    def test_interval_two_skips_alternate_weeks(self) -> None:
        event = make_event(recurrence="weekly", interval=2)
        occ = starts(event, datetime(2026, 6, 1), datetime(2026, 6, 22))
        # Jun 1 (week 0), Jun 8 (week 1 — skipped), Jun 15 (week 2).
        assert occ == [datetime(2026, 6, 1, 9, 0), datetime(2026, 6, 15, 9, 0)]


class TestMonthly:
    def test_same_day_next_month(self) -> None:
        event = make_event(recurrence="monthly", start_at=datetime(2026, 1, 10, 12, 0), end_at=None)
        occ = starts(event, datetime(2026, 1, 1), datetime(2026, 4, 1))
        assert occ == [
            datetime(2026, 1, 10, 12, 0),
            datetime(2026, 2, 10, 12, 0),
            datetime(2026, 3, 10, 12, 0),
        ]

    def test_missing_day_is_skipped_not_clamped(self) -> None:
        # Jan 31 has no Feb equivalent; the series must skip, not drift to 28.
        event = make_event(recurrence="monthly", start_at=datetime(2026, 1, 31, 9, 0), end_at=None)
        occ = starts(event, datetime(2026, 1, 1), datetime(2026, 4, 1))
        assert datetime(2026, 2, 28, 9, 0) not in occ
        assert datetime(2026, 3, 31, 9, 0) in occ


class TestYearly:
    def test_feb29_skipped_in_non_leap_years(self) -> None:
        event = make_event(recurrence="yearly", start_at=datetime(2028, 2, 29, 9, 0), end_at=None)
        occ = starts(event, datetime(2028, 1, 1), datetime(2031, 1, 1))
        assert occ == [datetime(2028, 2, 29, 9, 0)]  # 2029/2030 have no Feb 29


class TestUntil:
    def test_until_bounds_the_series(self) -> None:
        event = make_event(recurrence="daily", until=date(2026, 6, 2))
        occ = starts(event, datetime(2026, 6, 1), datetime(2026, 6, 8))
        assert occ == [datetime(2026, 6, 1, 9, 0), datetime(2026, 6, 2, 9, 0)]


class TestDurations:
    def test_end_preserved_via_series_duration(self) -> None:
        from app.services.event_service import EventService

        event = make_event(recurrence="weekly")
        occ = EventService.expand_occurrences(event, datetime(2026, 6, 1), datetime(2026, 6, 15))
        assert len(occ) == 2
        assert occ[0].occurrence_end == datetime(2026, 6, 1, 9, 30)
        assert occ[1].occurrence_start == datetime(2026, 6, 8, 9, 0)
        assert occ[1].occurrence_end == datetime(2026, 6, 8, 9, 30)

    def test_open_ended_event_has_null_end(self) -> None:
        from app.services.event_service import EventService

        event = make_event(end_at=None)
        occ = EventService.expand_occurrences(event, datetime(2026, 6, 1), datetime(2026, 6, 8))
        assert occ[0].occurrence_end is None
