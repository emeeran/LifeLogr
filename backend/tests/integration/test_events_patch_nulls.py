"""PATCH semantics: explicit null clears nullable event fields (regression).

The single-point event editor PATCHes ``end_at: null`` — before the fix, the
service's `is not None` gate silently kept the stale end, which then tripped
"end_at must not be before start_at" against the new start.
"""

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_patch_null_clears_end_and_description(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events",
        json={
            "title": "With end",
            "description": "old text",
            "color": "#22c55e",
            "start_at": "2026-06-01T10:00:00",
            "end_at": "2026-06-01T11:00:00",
        },
    )
    event_id = resp.json()["id"]

    # The single-point editor payload: start moved later, end explicitly null.
    patched = await client.patch(
        f"/api/v1/events/{event_id}",
        json={"start_at": "2026-06-02T19:35:00", "end_at": None, "description": None},
    )
    assert patched.status_code == 200, patched.text
    body = patched.json()
    assert body["start_at"][:16] == "2026-06-02T19:35"
    assert body["end_at"] is None
    assert body["description"] is None
    # Absent fields survive: colour untouched.
    assert body["color"] == "#22c55e"


@pytest.mark.asyncio
async def test_patch_absent_fields_left_alone(client: AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/events",
        json={"title": "Keep", "description": "kept", "start_at": "2026-06-01T10:00:00"},
    )
    event_id = resp.json()["id"]
    patched = await client.patch(
        f"/api/v1/events/{event_id}", json={"title": "Renamed"}
    )
    assert patched.json()["description"] == "kept"
    assert patched.json()["end_at"] is None  # never had one, still none
