"""PATCH absent-vs-null semantics for entries and notes (regression).

``mood`` always honoured explicit null (``model_fields_set``), but the
``is not None`` gates on title/location made those fields impossible to
clear: a client sending ``{"title": null}`` was silently treated as "didn't
send it". Same split existed in the note service's title. An ABSENT field
must stay untouched; an explicitly-null field must clear.
"""

from __future__ import annotations

from httpx import AsyncClient


async def _create_entry(client: AsyncClient, **extra: object) -> dict:
    payload: dict = {"entry_date": "2026-09-01", "body": "body", "title": "Titled"}
    payload.update(extra)
    r = await client.post("/api/v1/entries", json=payload)
    assert r.status_code in (200, 201), r.text
    return r.json()


async def test_patch_null_clears_entry_title(client: AsyncClient) -> None:
    entry = await _create_entry(client)
    r = await client.patch(f"/api/v1/entries/{entry['id']}", json={"title": None})
    assert r.status_code == 200, r.text
    assert r.json()["title"] is None


async def test_patch_null_clears_entry_location(client: AsyncClient) -> None:
    entry = await _create_entry(client, latitude=45.5, longitude=-122.6)
    r = await client.patch(
        f"/api/v1/entries/{entry['id']}", json={"latitude": None, "longitude": None}
    )
    assert r.status_code == 200, r.text
    assert r.json()["latitude"] is None
    assert r.json()["longitude"] is None


async def test_patch_absent_fields_leave_entry_untouched(client: AsyncClient) -> None:
    entry = await _create_entry(client, mood="calm", latitude=45.5, longitude=-122.6)
    r = await client.patch(f"/api/v1/entries/{entry['id']}", json={"body": "new body only"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["title"] == "Titled"
    assert body["mood"] == "calm"
    assert body["latitude"] == 45.5
    assert body["longitude"] == -122.6


async def test_patch_can_set_title_back_after_clearing(client: AsyncClient) -> None:
    entry = await _create_entry(client)
    await client.patch(f"/api/v1/entries/{entry['id']}", json={"title": None})
    r = await client.patch(f"/api/v1/entries/{entry['id']}", json={"title": "Renamed"})
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Renamed"


async def _create_note(client: AsyncClient, title: str = "Note title") -> dict:
    r = await client.post("/api/v1/notes", json={"title": title, "body": "note body"})
    assert r.status_code in (200, 201), r.text
    return r.json()


async def test_patch_null_clears_note_title(client: AsyncClient) -> None:
    note = await _create_note(client)
    r = await client.patch(f"/api/v1/notes/{note['id']}", json={"title": None})
    assert r.status_code == 200, r.text
    assert r.json()["title"] is None


async def test_patch_absent_title_leaves_note_untouched(client: AsyncClient) -> None:
    note = await _create_note(client)
    r = await client.patch(f"/api/v1/notes/{note['id']}", json={"body": "edited body"})
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Note title"


async def test_patch_can_set_note_title_back_after_clearing(client: AsyncClient) -> None:
    note = await _create_note(client)
    await client.patch(f"/api/v1/notes/{note['id']}", json={"title": None})
    r = await client.patch(f"/api/v1/notes/{note['id']}", json={"title": "Back"})
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Back"
