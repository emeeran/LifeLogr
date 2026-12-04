"""Phone → desktop media push (Android plan Phase A, A5).

`POST /api/v1/sync/media/push` assembles chunked, sha256-verified uploads in
`DATA_DIR/tmp` staging and routes the finished file through the ordinary
`MediaService.upload` pipeline, so a phone photo lands exactly like a desktop
one — and gets OCR'd on arrival when the phone asks, so its text can be
embedded in the phone's entry body and searched on both devices.
"""

from __future__ import annotations

import base64
import hashlib
import io
import secrets
from datetime import UTC, date, datetime

import pytest
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.entry import Entry
from app.models.media import Media
from app.services import sync_service
from tests.test_sync_service import _pair_and_open

_BASE = datetime(2026, 12, 2, 10, 0, 0, tzinfo=UTC).replace(tzinfo=None)


def _png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (180, 40, 40)).save(buf, format="PNG")
    return buf.getvalue()


async def _seed_entry(db_session: AsyncSession, entry_uuid: str) -> int:
    entry = Entry(
        entry_date=date(2026, 12, 2),
        body="phone capture",
        uuid=entry_uuid,
        created_at=_BASE,
        updated_at=_BASE,
    )
    db_session.add(entry)
    await db_session.flush()
    return entry.id


def _chunk_payload(
    media_uuid: str, offset: int, chunk: bytes, meta: dict | None = None
) -> dict:
    payload = {
        "uuid": media_uuid,
        "offset": offset,
        "chunk_b64": base64.b64encode(chunk).decode(),
        "chunk_sha256": hashlib.sha256(chunk).hexdigest(),
    }
    if meta is not None:
        payload["meta"] = meta
    return payload


def _meta(entry_uuid: str, data: bytes, **extra: object) -> dict:
    return {
        "entry_uuid": entry_uuid,
        "filename": "photo.png",
        "mime": "image/png",
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        **extra,
    }


async def test_chunked_push_stores_media_and_ocrs(
    db_session: AsyncSession, monkeypatch
) -> None:
    """Two chunks → partial, then stored; the row carries the phone's uuid,
    the file lives under MEDIA_DIR, and the arrival OCR text rides the
    finalize response for the phone to embed."""
    entry_uuid = secrets.token_hex(16)
    media_uuid = secrets.token_hex(16)
    entry_id = await _seed_entry(db_session, entry_uuid)
    data = _png_bytes()

    monkeypatch.setattr(
        "app.services.ocr_service.ocr_image_bytes",
        lambda file_data, lang="eng": "recognized text",
    )

    first = await sync_service.media_push(
        db_session, _chunk_payload(media_uuid, 0, data[:5], _meta(entry_uuid, data, ocr_lang="eng", caption="cap"))
    )
    assert first == {"status": "partial", "received": 5}

    final = await sync_service.media_push(db_session, _chunk_payload(media_uuid, 5, data[5:]))
    assert final["status"] == "stored"
    assert final["media_type"] == "image"
    assert final["ocr_text"] == "recognized text"

    row = (
        await db_session.execute(select(Media).where(Media.uuid == media_uuid))
    ).scalar_one()
    assert row.entry_id == entry_id
    assert row.filename == "photo.png"
    assert row.caption == "cap"
    assert (settings.MEDIA_DIR / row.storage_path).is_file()

    # The response carries the desktop id so the phone records remote_id.
    assert final["id"] == row.id


async def test_push_is_idempotent(db_session: AsyncSession) -> None:
    """A finished push answers duplicate — a phone retrying after a lost
    response must never store the photo twice."""
    entry_uuid = secrets.token_hex(16)
    media_uuid = secrets.token_hex(16)
    await _seed_entry(db_session, entry_uuid)
    data = _png_bytes()

    await sync_service.media_push(
        db_session, _chunk_payload(media_uuid, 0, data, _meta(entry_uuid, data))
    )
    again = await sync_service.media_push(
        db_session, _chunk_payload(media_uuid, 0, data, _meta(entry_uuid, data))
    )
    assert again["status"] == "duplicate"

    count = (
        await db_session.execute(select(Media).where(Media.uuid == media_uuid))
    ).scalars()
    assert len(list(count)) == 1


async def test_push_rejects_corrupt_chunk_and_offset_mismatch(
    db_session: AsyncSession,
) -> None:
    entry_uuid = secrets.token_hex(16)
    media_uuid = secrets.token_hex(16)
    await _seed_entry(db_session, entry_uuid)
    data = _png_bytes()

    # Corrupt chunk sha → 409, phone resends the chunk.
    bad = _chunk_payload(media_uuid, 0, data, _meta(entry_uuid, data))
    bad["chunk_sha256"] = "0" * 64
    with pytest.raises(sync_service.SyncError) as exc:
        await sync_service.media_push(db_session, bad)
    assert exc.value.status == 409

    # Start a real push, then send the wrong offset → 409 carrying the
    # expected resume point.
    await sync_service.media_push(
        db_session, _chunk_payload(media_uuid, 0, data[:4], _meta(entry_uuid, data))
    )
    with pytest.raises(sync_service.SyncError) as exc:
        await sync_service.media_push(db_session, _chunk_payload(media_uuid, 99, data[4:8]))
    assert exc.value.status == 409
    assert "next expected chunk at 4" in exc.value.detail

    # A restart at offset 0 overwrites the earlier attempt wholesale.
    final = await sync_service.media_push(
        db_session, _chunk_payload(media_uuid, 0, data, _meta(entry_uuid, data))
    )
    assert final["status"] == "stored"


async def test_push_requires_a_synced_entry(db_session: AsyncSession) -> None:
    """Pushing media for an entry the desktop has never seen is an explicit
    409 (ordering contract: push the entry first) — and the staging is
    cleared so the phone doesn't retry into the same wall forever."""
    missing_entry = secrets.token_hex(16)
    media_uuid = secrets.token_hex(16)
    data = _png_bytes()

    with pytest.raises(sync_service.SyncError) as exc:
        await sync_service.media_push(
            db_session, _chunk_payload(media_uuid, 0, data, _meta(missing_entry, data))
        )
    assert exc.value.status == 409
    assert "push the entry first" in exc.value.detail

    part, meta_json = sync_service._push_staging_paths(media_uuid)
    assert not part.exists() and not meta_json.exists()


async def test_push_route_requires_session(client: AsyncClient) -> None:
    """The route is session-scoped like every other enveloped endpoint —
    a bare body never reaches the service."""
    r = await client.post("/api/v1/sync/media/push", json={"uuid": "0" * 32, "offset": 0})
    assert r.status_code == 401


async def test_push_round_trips_through_the_envelope(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """End-to-end: pair, open a session, push a photo in two enveloped
    chunks, read the sealed finalize response."""
    entry_uuid = secrets.token_hex(16)
    media_uuid = secrets.token_hex(16)
    await _seed_entry(db_session, entry_uuid)
    data = _png_bytes()

    device_id, session_id, key = await _pair_and_open(client)

    def _sealed(counter: int, payload: dict) -> dict:
        return sync_service.seal(key, f"{device_id}:{counter}", payload) | {"counter": counter}

    r = await client.post(
        "/api/v1/sync/media/push",
        json=_sealed(1, _chunk_payload(media_uuid, 0, data[:6], _meta(entry_uuid, data))),
        headers={"X-Sync-Session": session_id},
    )
    assert r.status_code == 200, r.text
    opened = sync_service.open_envelope(key, f"resp:{session_id}:1", r.json())
    assert opened == {"status": "partial", "received": 6}

    r = await client.post(
        "/api/v1/sync/media/push",
        json=_sealed(2, _chunk_payload(media_uuid, 6, data[6:])),
        headers={"X-Sync-Session": session_id},
    )
    assert r.status_code == 200, r.text
    opened = sync_service.open_envelope(key, f"resp:{session_id}:2", r.json())
    assert opened["status"] == "stored"
    assert opened["id"] > 0
