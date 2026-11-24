"""Unit tests for the reminders→events boot data migration (plan D7).

Builds a throwaway DB containing the *legacy* reminders table with fixture
rows, runs `_migrate_reminders_to_events` (the same function `_migrate_schema`
calls at boot), and asserts the resulting event rows — plus idempotence after
the table drops.
"""

from datetime import date, datetime

import pytest
from sqlalchemy import text

from app.core.database import _migrate_reminders_to_events


@pytest.mark.asyncio
async def test_migrates_one_shot_and_recurring(db_engine) -> None:
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                """
                CREATE TABLE reminders (
                    id INTEGER PRIMARY KEY,
                    title VARCHAR(255) NOT NULL,
                    message VARCHAR(500),
                    reminder_time TIME NOT NULL,
                    days_of_week VARCHAR(20) NOT NULL DEFAULT '1,2,3,4,5',
                    event_date DATE,
                    is_active BOOLEAN NOT NULL DEFAULT 1,
                    last_fired_at DATETIME,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL
                )
                """
            )
        )
        await conn.execute(
            text(
                "INSERT INTO reminders (title, message, reminder_time, days_of_week,"
                " event_date, is_active, created_at, updated_at)"
                " VALUES (:title, :message, :reminder_time, :days_of_week,"
                " :event_date, :is_active, :now, :now)"
            ),
            [
                {  # one-shot event reminder → one-time event with notify_at
                    "title": "Dentist",
                    "message": "Bring the x-rays",
                    "reminder_time": "09:30:00",
                    "days_of_week": "1,2,3,4,5",
                    "event_date": date(2026, 7, 1).isoformat(),
                    "is_active": True,
                    "now": "2026-06-01 00:00:00",
                },
                {  # weekly recurring → recurring event anchored on next weekday
                    "title": "Evening journal",
                    "message": None,
                    "reminder_time": "21:00:00",
                    "days_of_week": "0,4",
                    "event_date": None,
                    "is_active": True,
                    "now": "2026-06-01 00:00:00",
                },
                {  # deactivated → dropped (plan D7)
                    "title": "Old paused thing",
                    "message": None,
                    "reminder_time": "08:00:00",
                    "days_of_week": "1",
                    "event_date": None,
                    "is_active": False,
                    "now": "2026-06-01 00:00:00",
                },
            ],
        )

        await _migrate_reminders_to_events(conn)

        rows = (
            await conn.execute(
                text(
                    "SELECT title, description, start_at, recurrence, weekdays,"
                    " notify_at FROM events ORDER BY title"
                )
            )
        ).fetchall()

    by_title = {r.title: r for r in rows}
    assert set(by_title) == {"Dentist", "Evening journal"}

    dentist = by_title["Dentist"]
    assert dentist.description == "Bring the x-rays"
    assert dentist.start_at.startswith("2026-07-01 09:30")
    assert dentist.recurrence is None
    assert dentist.notify_at is not None  # notification re-armed

    journal = by_title["Evening journal"]
    assert journal.recurrence == "weekly"
    assert journal.weekdays == "0,4"
    # Anchor lands on a listed weekday at the reminder time.
    anchor_date = datetime.strptime(journal.start_at[:10], "%Y-%m-%d").date()
    assert anchor_date.weekday() in {0, 4}
    assert journal.start_at[11:16] == "21:00"
    assert journal.notify_at is None

    # The reminders table is gone — a later migration run is a no-op.
    async with db_engine.begin() as conn:
        await _migrate_reminders_to_events(conn)  # must not raise
        tables = {
            r[0]
            for r in (
                await conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))
            ).fetchall()
        }
        assert "reminders" not in tables
        assert len((await conn.execute(text("SELECT id FROM events"))).fetchall()) == 2
