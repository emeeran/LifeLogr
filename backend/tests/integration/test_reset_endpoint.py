"""Integration tests for the destructive database-reset endpoint."""

from datetime import date

from sqlalchemy import text

from app.models.entry import Entry


class TestResetEndpoint:
    async def _seed_entry(self, db_session):
        entry = Entry(entry_date=date(2026, 1, 1), title="t", body="b")
        db_session.add(entry)
        await db_session.commit()
        return entry

    async def test_reset_without_confirm_rejected(self, client, db_session):
        await self._seed_entry(db_session)
        resp = await client.post("/api/v1/entries/reset")
        assert resp.status_code == 422  # missing body

    async def test_reset_wrong_confirm_rejected(self, client, db_session):
        await self._seed_entry(db_session)
        for bad in ("reset", "DELETE ALL", "yes", ""):
            resp = await client.post("/api/v1/entries/reset", json={"confirm": bad})
            assert resp.status_code == 400, bad
        remaining = (await db_session.execute(text("SELECT COUNT(*) FROM entries"))).scalar()
        assert remaining == 1  # nothing was wiped by rejected attempts

    async def test_reset_with_confirm_wipes(self, client, db_session):
        await self._seed_entry(db_session)
        resp = await client.post("/api/v1/entries/reset", json={"confirm": "RESET"})
        assert resp.status_code == 200
        await db_session.commit()
        remaining = (await db_session.execute(text("SELECT COUNT(*) FROM entries"))).scalar()
        assert remaining == 0

    async def test_reset_unlinks_attachment_files(self, client, db_session):
        from app.core.config import settings
        from app.models.media import Media

        entry = await self._seed_entry(db_session)
        storage_path = "images/reset-secret.png"
        file_path = settings.MEDIA_DIR / storage_path
        file_path.parent.mkdir(parents=True, exist_ok=True)
        file_path.write_bytes(b"private")
        db_session.add(
            Media(
                entry_id=entry.id,
                filename="reset-secret.png",
                media_type="image",
                file_size=7,
                storage_path=storage_path,
            )
        )
        await db_session.commit()

        resp = await client.post("/api/v1/entries/reset", json={"confirm": "RESET"})
        assert resp.status_code == 200
        assert not file_path.exists()
