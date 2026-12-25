"""``thumb_media_id`` on entry list items.

The timeline used to call ``GET /media/entry/{id}`` once per row and pick the
first image client-side. The list now names that media id itself; these tests
pin it to the same pick (oldest image; non-image attachments skipped).
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.entry import Entry
from app.models.media import Media

_T0 = datetime(2026, 5, 1, 12, 0, tzinfo=timezone.utc)


async def _entry(db_session: AsyncSession, **kwargs: object) -> Entry:
    entry = Entry(entry_date=date(2026, 5, 1), title="t", body="findme body", **kwargs)
    db_session.add(entry)
    await db_session.flush()
    return entry


def _media(entry: Entry, media_type: str, minutes: int) -> Media:
    return Media(
        entry_id=entry.id,
        filename=f"{media_type.replace('/', '-')}-{minutes}.bin",
        media_type=media_type,
        file_size=1,
        storage_path=f"x/{entry.id}-{minutes}.bin",
        created_at=_T0 + timedelta(minutes=minutes),
    )


async def _client_pick(client: AsyncClient, entry_id: int) -> int | None:
    """What the timeline computed before: first image of /media/entry/{id}."""
    rows = (await client.get(f"/api/v1/media/entry/{entry_id}")).json()
    for m in rows:
        if m["media_type"] == "image" or m["media_type"].startswith("image/"):
            return int(m["id"])
    return None


class TestThumbMediaId:
    async def test_first_image_by_creation_time(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        entry = await _entry(db_session)
        # Inserted newest-first so id order and created_at order disagree.
        newer = _media(entry, "image", 30)
        audio = _media(entry, "audio", 0)
        older = _media(entry, "image/png", 10)
        db_session.add_all([newer, audio, older])
        await db_session.commit()

        item = (await client.get("/api/v1/entries")).json()["items"][0]
        assert item["media_count"] == 3
        assert item["thumb_media_id"] == older.id
        assert item["thumb_media_id"] == await _client_pick(client, entry.id)

    async def test_null_without_images(self, client: AsyncClient, db_session: AsyncSession) -> None:
        bare = await _entry(db_session)
        docs = await _entry(db_session)
        db_session.add(_media(docs, "document", 0))
        await db_session.commit()

        items = {i["id"]: i for i in (await client.get("/api/v1/entries")).json()["items"]}
        assert items[bare.id]["thumb_media_id"] is None
        assert items[docs.id]["thumb_media_id"] is None
        assert items[docs.id]["media_count"] == 1

    async def test_encrypted_entry_matches_media_listing(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Encryption does not change the pick: the media listing the timeline
        read before was never gated on it either."""
        entry = await _entry(db_session, is_encrypted=True)
        image = _media(entry, "image", 0)
        db_session.add(image)
        await db_session.commit()

        item = (await client.get("/api/v1/entries")).json()["items"][0]
        assert item["is_encrypted"] is True
        assert item["thumb_media_id"] == image.id == await _client_pick(client, entry.id)

    async def test_search_results_carry_it(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        entry = await _entry(db_session)
        image = _media(entry, "image", 0)
        db_session.add(image)
        await db_session.commit()

        r = await client.get("/api/v1/entries/search", params={"q": "findme"})
        assert r.status_code == 200
        assert r.json()["items"][0]["thumb_media_id"] == image.id
