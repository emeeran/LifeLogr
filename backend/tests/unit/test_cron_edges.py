"""Small edge cases: cron forms the catch-up math must refuse to guess at."""

from __future__ import annotations

from datetime import datetime

from app.core.cron import last_scheduled_occurrence


class TestCronUnsupportedForms:
    """Step/range cron fields must not be read as "matches every day".

    The backup catch-up uses this to decide whether a scheduled run was missed;
    treating ``*/2`` or ``1-5`` as always-matching made it fire on days the job
    never runs.
    """

    NOW = datetime(2026, 7, 7, 10, 0)  # a Tuesday

    def test_step_in_hour_returns_none(self) -> None:
        assert last_scheduled_occurrence("0 */6 * * *", self.NOW) is None

    def test_range_in_day_of_week_returns_none(self) -> None:
        assert last_scheduled_occurrence("0 2 * * 1-5", self.NOW) is None

    def test_step_in_day_of_month_returns_none(self) -> None:
        assert last_scheduled_occurrence("0 2 */2 * *", self.NOW) is None

    def test_step_in_month_returns_none(self) -> None:
        assert last_scheduled_occurrence("0 2 * */3 *", self.NOW) is None

    def test_named_and_numeric_lists_still_work(self) -> None:
        # Tuesday (numeric 1 and name "tue" both supported).
        assert last_scheduled_occurrence("0 2 * * 1", self.NOW) == datetime(2026, 7, 7, 2, 0)
        assert last_scheduled_occurrence("0 2 * * tue", self.NOW) == datetime(2026, 7, 7, 2, 0)
        assert last_scheduled_occurrence("0 2 * * mon,fri", self.NOW) == datetime(2026, 7, 6, 2, 0)

    def test_monthly_day_and_month_still_work(self) -> None:
        assert last_scheduled_occurrence("0 2 1 7 *", self.NOW) == datetime(2026, 7, 1, 2, 0)

    def test_garbage_still_returns_none(self) -> None:
        assert last_scheduled_occurrence("not a cron", self.NOW) is None
        assert last_scheduled_occurrence("0 2 * *", self.NOW) is None
