"""``GET /api/v1/media/all`` bounds.

The list endpoint took bare ``offset``/``limit`` params (``?limit=-1`` made
SQLite read ``LIMIT -1`` as *all rows*) and an unvalidated ``media_type``.
Both are now declared with ``Query`` constraints so FastAPI rejects bad input
with 422 before the handler runs.
"""

from __future__ import annotations

from datetime import date

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.entry import Entry
from app.models.media import Media

_ALL = "/api/v1/media/all"


async def _seed_media(db_session: AsyncSession, media_type: str = "image") -> Media:
    """One media row attached to a live entry (list_all joins entries)."""
    entry = Entry(entry_date=date(2026, 5, 1), title="t", body="b")
    db_session.add(entry)
    await db_session.flush()
    media = Media(
        entry_id=entry.id,
        filename=f"{media_type}.bin",
        media_type=media_type,
        file_size=16,
        storage_path=f"{media_type}s/seed.bin",
    )
    db_session.add(media)
    await db_session.commit()
    return media


class TestListAllBounds:
    async def test_negative_limit_rejected(self, client: AsyncClient):
        # SQLite reads LIMIT -1 as "all rows" — must never reach the query.
        r = await client.get(f"{_ALL}?limit=-1")
        assert r.status_code == 422

    async def test_zero_limit_rejected(self, client: AsyncClient):
        r = await client.get(f"{_ALL}?limit=0")
        assert r.status_code == 422

    async def test_limit_above_max_rejected(self, client: AsyncClient):
        r = await client.get(f"{_ALL}?limit=201")
        assert r.status_code == 422

    async def test_negative_offset_rejected(self, client: AsyncClient):
        r = await client.get(f"{_ALL}?offset=-5")
        assert r.status_code == 422

    async def test_bogus_media_type_rejected(self, client: AsyncClient):
        r = await client.get(f"{_ALL}?media_type=bogus")
        assert r.status_code == 422

    async def test_valid_media_type_still_works(self, client: AsyncClient, db_session):
        await _seed_media(db_session, media_type="image")
        r = await client.get(f"{_ALL}?media_type=image&limit=10")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["total"] == 1
        assert [i["media_type"] for i in body["items"]] == ["image"]

    async def test_all_valid_media_types_accepted(self, client: AsyncClient, db_session):
        """Every category ``_classify_media`` can emit must stay queryable."""
        for kind in ("image", "video", "audio", "document"):
            await _seed_media(db_session, media_type=kind)
            r = await client.get(f"{_ALL}?media_type={kind}")
            assert r.status_code == 200, (kind, r.text)
