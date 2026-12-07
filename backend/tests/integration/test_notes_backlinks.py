"""Integration tests for GET /api/v1/notes/{id}/backlinks (wiki-link backlinks)."""

from datetime import datetime

from httpx import AsyncClient
from sqlalchemy import select

from app.models.note import Note


async def _make_note(client: AsyncClient, title: str | None, body: str = "") -> dict:
    r = await client.post("/api/v1/notes", json={"title": title, "body": body})
    assert r.status_code == 201, r.text
    return r.json()


async def _backlink_ids(client: AsyncClient, note_id: int) -> list[int]:
    r = await client.get(f"/api/v1/notes/{note_id}/backlinks")
    assert r.status_code == 200, r.text
    return [item["id"] for item in r.json()]


async def test_plain_link_returns_list_item_shape(client: AsyncClient):
    target = await _make_note(client, "Project Alpha")
    src = await _make_note(client, "Source", "See [[Project Alpha]] for details.")
    await _make_note(client, "Unrelated", "No links here, just Project Alpha text.")

    r = await client.get(f"/api/v1/notes/{target['id']}/backlinks")
    assert r.status_code == 200, r.text
    items = r.json()
    assert [i["id"] for i in items] == [src["id"]]
    item = items[0]
    assert item["body_snippet"].startswith("See [[Project Alpha]]")
    assert "body" not in item and "pages" not in item
    assert {"title", "tags", "is_pinned", "updated_at", "is_encrypted"} <= item.keys()


async def test_alias_link(client: AsyncClient):
    target = await _make_note(client, "Recipes")
    src = await _make_note(client, "Menu", "Cook from [[Recipes|my recipe book]].")
    assert await _backlink_ids(client, target["id"]) == [src["id"]]


async def test_case_insensitive_and_trimmed_title(client: AsyncClient):
    target = await _make_note(client, "  Garden Plan  ")
    src = await _make_note(client, "S", "link: [[garden PLAN]]")
    assert await _backlink_ids(client, target["id"]) == [src["id"]]


async def test_link_inside_page_body(client: AsyncClient):
    target = await _make_note(client, "Budget")
    src = await _make_note(client, "Host", "main body without links")
    r = await client.post(
        f"/api/v1/notes/{src['id']}/pages", json={"title": "Tab", "body": "ref [[Budget]]"}
    )
    assert r.status_code == 201, r.text
    assert await _backlink_ids(client, target["id"]) == [src["id"]]


async def test_partial_title_does_not_match(client: AsyncClient):
    target = await _make_note(client, "Plan")
    await _make_note(client, "S", "[[Plan B]] and [[Planning|x]]")
    assert await _backlink_ids(client, target["id"]) == []


async def test_self_deleted_and_encrypted_sources_excluded(client: AsyncClient, db_session):
    target = await _make_note(client, "Hub", "I mention myself: [[Hub]]")
    live = await _make_note(client, "Live", "[[Hub]]")
    deleted = await _make_note(client, "Gone", "[[Hub]]")
    encrypted = await _make_note(client, "Locked", "[[Hub]]")

    assert (await client.delete(f"/api/v1/notes/{deleted['id']}")).status_code == 204
    enc = (await db_session.execute(select(Note).where(Note.id == encrypted["id"]))).scalar_one()
    enc.is_encrypted = True
    await db_session.commit()

    assert await _backlink_ids(client, target["id"]) == [live["id"]]


async def test_like_wildcards_in_title_are_literal(client: AsyncClient):
    target = await _make_note(client, "50%_off")
    exact = await _make_note(client, "Exact", "Deal: [[50%_off]]")
    # Would match an unescaped `%[[50%_off]]%` pattern (% and _ as wildcards).
    await _make_note(client, "Over", "Deal: [[50 percent Xoff]] and [[50%Xoff]]")
    assert await _backlink_ids(client, target["id"]) == [exact["id"]]


async def test_backslash_in_title_is_literal(client: AsyncClient):
    target = await _make_note(client, "a\\b")
    exact = await _make_note(client, "Exact", "[[a\\b]]")
    await _make_note(client, "Other", "[[ab]]")
    assert await _backlink_ids(client, target["id"]) == [exact["id"]]


async def test_empty_title_returns_empty_list(client: AsyncClient):
    target = await _make_note(client, "   ")
    await _make_note(client, "S", "[[]] and [[   ]]")
    assert await _backlink_ids(client, target["id"]) == []
    untitled = await _make_note(client, None)
    assert await _backlink_ids(client, untitled["id"]) == []


async def test_missing_or_deleted_target_is_404(client: AsyncClient):
    assert (await client.get("/api/v1/notes/999999/backlinks")).status_code == 404
    target = await _make_note(client, "Doomed")
    await _make_note(client, "S", "[[Doomed]]")
    assert (await client.delete(f"/api/v1/notes/{target['id']}")).status_code == 204
    assert (await client.get(f"/api/v1/notes/{target['id']}/backlinks")).status_code == 404


async def test_ordered_by_updated_desc(client: AsyncClient, db_session):
    target = await _make_note(client, "Topic")
    older = await _make_note(client, "Older", "[[Topic]]")
    newer = await _make_note(client, "Newer", "[[Topic|t]]")
    # Pin explicit timestamps: same-request creates can share an updated_at.
    stamps = {older["id"]: datetime(2026, 1, 1), newer["id"]: datetime(2026, 6, 1)}
    rows = (await db_session.execute(select(Note).where(Note.id.in_(stamps)))).scalars()
    for n in rows:
        n.updated_at = stamps[n.id]
    await db_session.commit()
    assert await _backlink_ids(client, target["id"]) == [newer["id"], older["id"]]
