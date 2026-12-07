"""The phone's media download, end to end against real uploads.

The phone lists files via the enveloped ``media/manifest`` and pulls each one,
refusing any whose size differs from the manifest or whose sha256 header
doesn't match. These tests drive real uploads (WebP re-encode, at-rest
encryption) through that exact path, and pin what the manifest leaves out:
files missing on disk (a pull would 404 forever) and files encrypted at rest
(the phone has no key — it would store ciphertext it can't display).
"""

from __future__ import annotations

import hashlib
import io
from datetime import date
from typing import Any

from httpx import AsyncClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.entry import Entry
from app.models.media import Media
from app.services import sync_service
from app.services.media_migration import encrypt_pending_attachments
from tests.test_sync_media_pull import _device_secret, _media_proof, _pair_and_open


def _png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), (200, 30, 30)).save(buf, "PNG")
    return buf.getvalue()


async def _manifest(client: AsyncClient) -> tuple[str, list[dict[str, Any]]]:
    session_id, key = await _pair_and_open(client)
    sess = sync_service._sessions[session_id]
    env = sync_service.seal(key, f"{sess['device_id']}:1", {}) | {"counter": 1}
    r = await client.post(
        "/api/v1/sync/media/manifest", json=env, headers={"X-Sync-Session": session_id}
    )
    assert r.status_code == 200, r.text
    page = sync_service.open_envelope(key, f"resp:{session_id}:{sess['resp_counter']}", r.json())
    return session_id, page["items"]


async def _entry(db_session: AsyncSession, *, encrypted: bool = False) -> Entry:
    entry = Entry(entry_date=date(2026, 12, 1), body="host", is_encrypted=encrypted)
    db_session.add(entry)
    await db_session.commit()
    return entry


async def _upload(
    client: AsyncClient, db_session: AsyncSession, entry_id: int, name: str, ctype: str, data: bytes
) -> Media:
    r = await client.post(
        "/api/v1/media", data={"entry_id": str(entry_id)}, files={"file": (name, data, ctype)}
    )
    assert r.status_code == 201, r.text
    return (await db_session.execute(select(Media).where(Media.id == r.json()["id"]))).scalar_one()


async def test_real_uploads_pull_with_the_phones_size_and_digest_checks(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    entry = await _entry(db_session)
    await _upload(
        client, db_session, entry.id, "photo.png", "image/png", _png()
    )  # re-encoded to WebP
    await _upload(
        client, db_session, entry.id, "doc.pdf", "application/pdf", b"%PDF-1.4\n" + b"x" * 5000
    )

    session_id, items = await _manifest(client)
    assert len(items) == 2
    secret = await _device_secret(db_session)
    for item in items:
        r = await client.get(
            f"/api/v1/sync/media/pull/{item['uuid']}",
            headers={
                "X-Sync-Session": session_id,
                "X-Sync-Media-Proof": _media_proof(secret, item["uuid"], session_id),
            },
        )
        assert r.status_code == 200, r.text
        assert len(r.content) == item["size"], item["storage_path"]
        assert hashlib.sha256(r.content).hexdigest() == r.headers["x-sync-media-sha256"]


async def test_media_encrypted_at_rest_is_not_offered_to_the_phone(
    client: AsyncClient, db_session: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(settings, "ENCRYPT_MEDIA", True)
    plain = await _entry(db_session)
    secret_entry = await _entry(db_session, encrypted=True)
    kept = await _upload(client, db_session, plain.id, "open.png", "image/png", _png())
    await _upload(client, db_session, secret_entry.id, "locked.png", "image/png", _png())

    _session, items = await _manifest(client)
    assert [i["uuid"] for i in items] == [kept.uuid]


async def test_a_file_missing_on_disk_is_not_offered_to_the_phone(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    entry = await _entry(db_session)
    kept = await _upload(client, db_session, entry.id, "a.png", "image/png", _png())
    lost = await _upload(client, db_session, entry.id, "b.png", "image/png", _png())
    (settings.MEDIA_DIR / lost.storage_path).unlink()

    _session, items = await _manifest(client)
    assert [i["uuid"] for i in items] == [kept.uuid]


async def test_encryption_migration_records_the_size_on_disk(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    entry = await _entry(db_session, encrypted=True)  # ENCRYPT_MEDIA off: stored plain
    up = await _upload(
        client, db_session, entry.id, "later.pdf", "application/pdf", b"%PDF-1.4\n" + b"y" * 3000
    )

    report = await encrypt_pending_attachments(db_session, dry_run=False)
    assert report["updated"] == 1
    row = up
    await db_session.refresh(row)
    assert row.file_size == (settings.MEDIA_DIR / row.storage_path).stat().st_size
    assert row.file_size > 3009  # the ciphertext, not the plaintext
