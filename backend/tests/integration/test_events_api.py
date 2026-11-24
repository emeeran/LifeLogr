"""Integration tests for the events API — CRUD, range fetch, restore."""

from datetime import date

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_create_and_get_event(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events",
        json={"title": "Dentist", "start_at": "2026-06-01T10:00:00", "end_at": "2026-06-01T11:00:00"},
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["title"] == "Dentist"
    assert body["uuid"]  # sync identity set on insert (plan D4)
    assert body["is_deleted"] is False

    got = await client.get(f"/api/v1/events/{body['id']}")
    assert got.status_code == 200
    assert got.json()["title"] == "Dentist"


@pytest.mark.asyncio
async def test_create_rejects_end_before_start(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events",
        json={"title": "Backwards", "start_at": "2026-06-01T11:00:00", "end_at": "2026-06-01T10:00:00"},
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_create_rejects_weekdays_without_weekly(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events",
        json={
            "title": "Bad",
            "start_at": "2026-06-01T10:00:00",
            "recurrence": "daily",
            "weekdays": "0,2",
        },
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_patch_updates_fields(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events", json={"title": "Draft", "start_at": "2026-06-01T10:00:00"}
    )
    event_id = resp.json()["id"]
    patched = await client.patch(
        f"/api/v1/events/{event_id}",
        json={"title": "Renamed", "color": "#ff0000"},
    )
    assert patched.status_code == 200
    assert patched.json()["title"] == "Renamed"
    assert patched.json()["color"] == "#ff0000"


@pytest.mark.asyncio
async def test_range_fetch_materialises_recurrence(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events",
        json={
            "title": "Weekly sync",
            "start_at": "2026-06-01T09:00:00",
            "end_at": "2026-06-01T09:30:00",
            "recurrence": "weekly",
            "weekdays": "0",
        },
    )
    assert resp.status_code == 201

    rng = await client.get(
        "/api/v1/events",
        params={"from": "2026-06-01T00:00:00", "to": "2026-06-22T00:00:00"},
    )
    assert rng.status_code == 200
    occ = rng.json()
    assert len(occ) == 3  # Jun 1, 8, 15
    assert [o["occurrence_start"][:10] for o in occ] == [
        "2026-06-01",
        "2026-06-08",
        "2026-06-15",
    ]
    assert occ[0]["occurrence_end"][:16] == "2026-06-01T09:30"


@pytest.mark.asyncio
async def test_delete_is_soft_and_restorable(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events", json={"title": "Temp", "start_at": "2026-06-01T10:00:00"}
    )
    event_id = resp.json()["id"]

    deleted = await client.delete(f"/api/v1/events/{event_id}")
    assert deleted.status_code == 204

    # Row survives (restorable trash), flagged, and vanishes from range fetch.
    row = await client.get(f"/api/v1/events/{event_id}")
    assert row.status_code == 200
    assert row.json()["is_deleted"] is True
    rng = await client.get(
        "/api/v1/events", params={"from": "2026-06-01T00:00:00", "to": "2026-06-02T00:00:00"}
    )
    assert all(o["event_id"] != event_id for o in rng.json())

    restored = await client.post(f"/api/v1/events/{event_id}/restore")
    assert restored.status_code == 200
    assert restored.json()["is_deleted"] is False


@pytest.mark.asyncio
async def test_range_requires_from_and_to(client: AsyncClient) -> None:
    resp = await client.get("/api/v1/events")
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_missing_event_404s(client: AsyncClient) -> None:
    resp = await client.get("/api/v1/events/99999")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_until_stops_series(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events",
        json={
            "title": "Bounded",
            "start_at": "2026-06-01T09:00:00",
            "recurrence": "daily",
            "until": date(2026, 6, 2).isoformat(),
        },
    )
    assert resp.status_code == 201
    rng = await client.get(
        "/api/v1/events", params={"from": "2026-06-01T00:00:00", "to": "2026-06-08T00:00:00"}
    )
    assert len([o for o in rng.json() if o["title"] == "Bounded"]) == 2
