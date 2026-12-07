"""Tag manager: flat listing, note counts, rename/merge/delete keeping note
#hashtags in step, and the unused-tag cleanup."""

from __future__ import annotations

from httpx import AsyncClient

from app.services.hashtag import is_hashtag_name, replace_hashtag


class TestReplaceHashtag:
    def test_whole_tokens_only(self):
        body = "#trip and #trips, foo#trip, #trip."
        assert replace_hashtag(body, "trip", "travel") == "#travel and #trips, foo#trip, #travel."

    def test_none_drops_the_hash(self):
        assert replace_hashtag("went on a #trip today", "trip", None) == "went on a trip today"

    def test_regex_metacharacters_in_names_are_literal(self):
        assert replace_hashtag("#a-b #aXb", "a-b", "c") == "#c #aXb"

    def test_is_hashtag_name(self):
        assert is_hashtag_name("work-life_2026")
        assert not is_hashtag_name("two words")


async def _tag(client: AsyncClient, name: str, parent_id: int | None = None) -> dict:
    r = await client.post("/api/v1/tags", json={"name": name, "parent_id": parent_id})
    assert r.status_code == 201, r.text
    return r.json()


async def _note(client: AsyncClient, body: str) -> dict:
    r = await client.post("/api/v1/notes", json={"title": "n", "body": body})
    assert r.status_code in (200, 201), r.text
    return r.json()


async def _entry(client: AsyncClient, tag_ids: list[int]) -> dict:
    r = await client.post(
        "/api/v1/entries",
        json={"entry_date": "2026-12-01", "body": "entry", "tag_ids": tag_ids},
    )
    assert r.status_code in (200, 201), r.text
    return r.json()


async def _by_name(client: AsyncClient) -> dict[str, dict]:
    r = await client.get("/api/v1/tags", params={"flat": "true"})
    assert r.status_code == 200
    return {t["name"]: t for t in r.json()}


class TestFlatListAndCounts:
    async def test_flat_includes_nested_tags(self, client: AsyncClient):
        parent = await _tag(client, "places")
        await _tag(client, "europe", parent["id"])
        roots = {t["name"] for t in (await client.get("/api/v1/tags")).json()}
        assert "europe" not in roots
        assert {"places", "europe"} <= set(await _by_name(client))

    async def test_counts_split_entries_and_notes(self, client: AsyncClient):
        tag = await _tag(client, "garden")
        await _entry(client, [tag["id"]])
        await _note(client, "planted tomatoes #garden")
        await _note(client, "more #garden work")
        row = (await _by_name(client))["garden"]
        assert row["entry_count"] == 1
        assert row["note_count"] == 2


class TestRename:
    async def test_rename_rewrites_note_hashtags(self, client: AsyncClient):
        note = await _note(client, "a #trip and a #trips")
        tags = await _by_name(client)
        r = await client.patch(f"/api/v1/tags/{tags['trip']['id']}", json={"name": "travel"})
        assert r.status_code == 200, r.text
        body = (await client.get(f"/api/v1/notes/{note['id']}")).json()["body"]
        assert body == "a #travel and a #trips"
        after = await _by_name(client)
        assert "trip" not in after
        assert after["travel"]["note_count"] == 1

    async def test_rename_to_existing_name_conflicts(self, client: AsyncClient):
        a = await _tag(client, "alpha")
        await _tag(client, "Beta")
        r = await client.patch(f"/api/v1/tags/{a['id']}", json={"name": "beta"})
        assert r.status_code == 409

    async def test_case_only_rename_of_same_tag_is_allowed(self, client: AsyncClient):
        a = await _tag(client, "alpha")
        r = await client.patch(f"/api/v1/tags/{a['id']}", json={"name": "Alpha"})
        assert r.status_code == 200
        assert r.json()["name"] == "Alpha"

    async def test_note_tag_cannot_take_a_spaced_name(self, client: AsyncClient):
        await _note(client, "#solo")
        tags = await _by_name(client)
        r = await client.patch(f"/api/v1/tags/{tags['solo']['id']}", json={"name": "two words"})
        assert r.status_code in (400, 422)

    async def test_entry_only_tag_can_take_a_spaced_name(self, client: AsyncClient):
        tag = await _tag(client, "solo")
        await _entry(client, [tag["id"]])
        r = await client.patch(f"/api/v1/tags/{tag['id']}", json={"name": "two words"})
        assert r.status_code == 200


class TestMerge:
    async def test_merge_moves_links_and_rewrites_notes(self, client: AsyncClient):
        src = await _tag(client, "hike")
        dst = await _tag(client, "hiking")
        await _entry(client, [src["id"]])
        await _entry(client, [src["id"], dst["id"]])  # tagged with both
        note = await _note(client, "#hike up the hill #hiking")
        r = await client.post(f"/api/v1/tags/{src['id']}/merge", json={"target_id": dst["id"]})
        assert r.status_code == 200, r.text
        assert r.json()["entry_count"] == 2
        assert r.json()["note_count"] == 1
        assert (await client.get(f"/api/v1/tags/{src['id']}")).status_code == 404
        body = (await client.get(f"/api/v1/notes/{note['id']}")).json()["body"]
        assert body == "#hiking up the hill #hiking"

    async def test_merge_reparents_children(self, client: AsyncClient):
        src = await _tag(client, "old-parent")
        dst = await _tag(client, "new-parent")
        await _tag(client, "kid", src["id"])
        await client.post(f"/api/v1/tags/{src['id']}/merge", json={"target_id": dst["id"]})
        assert (await _by_name(client))["kid"]["parent_id"] == dst["id"]

    async def test_merge_into_self_rejected(self, client: AsyncClient):
        t = await _tag(client, "same")
        r = await client.post(f"/api/v1/tags/{t['id']}/merge", json={"target_id": t["id"]})
        assert r.status_code in (400, 422)

    async def test_merge_into_missing_target_404(self, client: AsyncClient):
        t = await _tag(client, "lonely")
        r = await client.post(f"/api/v1/tags/{t['id']}/merge", json={"target_id": 9999})
        assert r.status_code == 404


class TestDelete:
    async def test_delete_unhashes_note_text_so_tag_stays_gone(self, client: AsyncClient):
        note = await _note(client, "rainy #weather day")
        tags = await _by_name(client)
        r = await client.delete(f"/api/v1/tags/{tags['weather']['id']}")
        assert r.status_code == 204
        body = (await client.get(f"/api/v1/notes/{note['id']}")).json()["body"]
        assert body == "rainy weather day"
        # Re-saving the note must not resurrect the tag.
        await client.patch(f"/api/v1/notes/{note['id']}", json={"body": body + "!"})
        assert "weather" not in await _by_name(client)

    async def test_delete_unused_keeps_used_and_parent_tags(self, client: AsyncClient):
        used = await _tag(client, "used")
        await _entry(client, [used["id"]])
        await _note(client, "#noted")
        parent = await _tag(client, "parent-only")
        await _tag(client, "child-used", parent["id"])
        await _entry(client, [(await _by_name(client))["child-used"]["id"]])
        await _tag(client, "unused-1")
        await _tag(client, "unused-2")
        r = await client.delete("/api/v1/tags/unused")
        assert r.status_code == 200, r.text
        assert r.json()["deleted"] == 2
        assert set(await _by_name(client)) == {"used", "noted", "parent-only", "child-used"}
