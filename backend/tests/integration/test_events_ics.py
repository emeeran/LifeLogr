"""Integration tests for ICS import/export (T1.7) — round-trip and RRULE map."""

import pytest
from httpx import AsyncClient

from app.services.ics_service import parse_ics


SAMPLE = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:abc-123@example.com
SUMMARY:Quarterly Review\\, Q3
DTSTART:20260601T100000
DTEND:20260601T113000
DESCRIPTION:Bring charts;\\nbe brief
END:VEVENT
BEGIN:VEVENT
UID:def-456@example.com
SUMMARY:Gym
DTSTART;VALUE=DATE:20260701
RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20260901
END:VEVENT
END:VCALENDAR
"""


@pytest.mark.asyncio
async def test_import_maps_rrule_and_fields(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events/import.ics", content=SAMPLE, headers={"Content-Type": "text/plain"}
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["imported"] == 2

    rng = await client.get(
        "/api/v1/events", params={"from": "2026-06-01T00:00:00", "to": "2026-06-30T00:00:00"}
    )
    occ = rng.json()
    review = [o for o in occ if o["title"] == "Quarterly Review, Q3"]
    assert len(review) == 1
    assert review[0]["occurrence_start"][:16] == "2026-06-01T10:00"

    # The bi-weekly Gym series (BYDAY MO,WE until Sep) must materialise in July.
    gym = [o for o in occ if o["title"] == "Gym"]
    assert gym == []  # starts 2026-07-01, outside the June window

    rng2 = await client.get(
        "/api/v1/events", params={"from": "2026-07-01T00:00:00", "to": "2026-07-31T00:00:00"}
    )
    gym_days = {o["occurrence_start"][:10] for o in rng2.json() if o["title"] == "Gym"}
    # Bi-weekly from the DTSTART week (Mon Jun 29): Jul 1, then weeks Jul 13
    # and Jul 27 — Mondays + Wednesdays only.
    assert gym_days == {"2026-07-01", "2026-07-13", "2026-07-15", "2026-07-27", "2026-07-29"}
    # Sundays never appear (BYDAY respected).
    for day in gym_days:
        from datetime import date

        assert date.fromisoformat(day).weekday() in {0, 2}


@pytest.mark.asyncio
async def test_export_round_trip(client: AsyncClient) -> None:
    await client.post(
        "/api/v1/events/import.ics", content=SAMPLE, headers={"Content-Type": "text/plain"}
    )
    resp = await client.get("/api/v1/events/export.ics")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/calendar")
    assert "\r\n" in resp.text  # RFC 5545 line endings

    # Our own export must re-parse into the same two events.
    reparsed = parse_ics(resp.text, include_rrule=True)
    summaries = {e["summary"] for e in reparsed["events"]}
    assert summaries == {"Quarterly Review, Q3", "Gym"}

    # And the exported RRULE must round-trip to the same recurrence shape.
    gym = next(e for e in reparsed["events"] if e["summary"] == "Gym")
    assert gym["rrule"] == {
        "freq": "weekly",
        "interval": 2,
        "weekdays": "0,2",
        "until": "2026-09-01",
    }


@pytest.mark.asyncio
async def test_export_excludes_deleted(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events", json={"title": "Doomed", "start_at": "2026-06-01T10:00:00"}
    )
    await client.delete(f"/api/v1/events/{resp.json()['id']}")
    out = await client.get("/api/v1/events/export.ics")
    assert "Doomed" not in out.text
