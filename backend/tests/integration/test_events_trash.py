"""Trash listing for events (deletion order newest-first)."""

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_trash_lists_deleted_newest_first(client: AsyncClient) -> None:
    for i in range(3):
        r = await client.post(
            "/api/v1/events", json={"title": f"ev{i}", "start_at": "2026-06-01T10:00:00"}
        )
        await client.delete(f"/api/v1/events/{r.json()['id']}")

    trash = await client.get("/api/v1/events/trash")
    assert trash.status_code == 200
    titles = [e["title"] for e in trash.json()]
    assert titles == ["ev2", "ev1", "ev0"]  # newest deletion first
    assert all(e["is_deleted"] for e in trash.json())
