"""Mobile-sync router — /api/v1/sync/*.

Session-scoped routes take `X-Sync-Session` + an enveloped body and return an
enveloped body; every route here MUST go through the envelope check — the LAN
listener serves only this router, so nothing leaks unencrypted (FR-24).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import hmac as hmac_mod
import mimetypes
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db

from app.services import sync_service
from app.models.sync import SyncDevice
from app.services.sync_service import SyncError

router = APIRouter(prefix="/api/v1/sync", tags=["sync"])


def _sync_error(e: SyncError) -> HTTPException:
    return HTTPException(status_code=e.status, detail=e.detail)


# ── Pairing (unencrypted: only code-derived proofs cross the wire) ─────────


@router.post("/pair/init")
async def pair_init(
    payload: dict[str, Any], request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Open a pairing window bound to a desktop-generated code.

    Only the loopback caller (the desktop's own settings UI) ever receives
    the code; a LAN caller gets the pairing id + salt and must read the code
    off the desktop screen. The window's server-side state stores the
    expected code-derived secret, so a LAN caller cannot self-pair with a
    code of its choosing.
    """
    host = (request.client.host if request.client else "") or ""
    from app.core.config import is_loopback_host

    return await sync_service.pair_init(
        db,
        str(payload.get("device_name", "phone")),
        loopback=is_loopback_host(host),
    )


@router.post("/pair/confirm")
async def pair_confirm(
    payload: dict[str, Any], db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    try:
        return await sync_service.pair_confirm(
            db,
            str(payload.get("pairing_id", "")),
            str(payload.get("code", "")),
            str(payload.get("proof", "")),
        )
    except SyncError as e:
        raise _sync_error(e) from e


@router.get("/pair/pending")
async def pair_pending() -> dict[str, Any]:
    """The desktop's current pairing window, minus the 6-digit code.

    A phone that only received the code uses this to learn pairing_id/salt
    before calling ``pair/confirm``. Safe on the LAN listener: both values are
    already visible to ``pair/init`` callers; the code never appears here.
    """
    info = sync_service.active_pairing()
    if info is None:
        raise HTTPException(status_code=404, detail="no active pairing window")
    return info


@router.post("/session/open")
async def session_open(
    payload: dict[str, Any], db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    try:
        return await sync_service.session_open(
            db,
            int(payload.get("device_id", 0)),
            str(payload.get("client_nonce", "")),
            str(payload.get("proof", "")),
        )
    except SyncError as e:
        raise _sync_error(e) from e


# ── Session-scoped (enveloped) ──────────────────────────────────────────────


async def _open_session_payload(
    request: Request,
    x_sync_session: str,
    db: AsyncSession,
) -> tuple[str, dict[str, Any]]:
    body = await request.json()
    try:
        payload, _device, _aad = await sync_service.open_session_envelope(db, x_sync_session, body)
    except SyncError as e:
        raise _sync_error(e) from e
    return x_sync_session, payload


@router.post("/secret/media")
async def secret_media(
    request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    session_id, _payload = await _open_session_payload(request, x_sync_session, db)
    return sync_service.seal_response(session_id, {"secret_key": sync_service.media_secret_key()})


@router.post("/changes")
async def changes(
    request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    session_id, payload = await _open_session_payload(request, x_sync_session, db)
    try:
        result = await sync_service.changes(
            db,
            str(payload.get("cursor", "")),
            str(payload.get("entity", "")),
            str(payload.get("tombstone_cursor", "")),
        )
    except SyncError as e:
        raise _sync_error(e) from e
    return sync_service.seal_response(session_id, result)


@router.post("/push")
async def push(
    request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    session_id, payload = await _open_session_payload(request, x_sync_session, db)
    results = await sync_service.push(db, payload.get("changes", []))
    return sync_service.seal_response(session_id, {"results": results})


@router.post("/media/manifest")
async def media_manifest(
    request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    session_id, payload = await _open_session_payload(request, x_sync_session, db)
    after_id = payload.get("after_id")
    page = await sync_service.media_manifest(
        db,
        after_id=int(after_id) if after_id is not None else None,
        limit=max(1, min(int(payload.get("limit", 500)), 500)),
    )
    return sync_service.seal_response(session_id, page)


@router.post("/media/push")
async def media_push(
    request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Phone → desktop chunked media upload (protocol §media transfer).

    Enveloped JSON (base64 chunks) rather than the raw-byte media-pull
    deviation: pushes are 1 MiB chunks, small enough that the envelope's
    ~33% base64 overhead beats a second HMAC-authenticated binary route.
    Finalize responses may carry ``ocr_text`` — the desktop OCRs the image
    on arrival so the phone can embed it in its entry body.

    The session is validated BEFORE the request body is read (an
    unauthenticated LAN caller cannot make this route buffer anything), and
    the buffered body is capped at the push limit.
    """
    try:
        await sync_service.validate_session(db, x_sync_session)
    except SyncError as e:
        raise _sync_error(e) from e
    raw = await request.body()
    if len(raw) > sync_service._PUSH_BODY_CAP_BYTES:
        raise HTTPException(status_code=413, detail="push request body exceeds the cap")
    try:
        envelope = json.loads(raw)
    except ValueError as e:
        raise HTTPException(status_code=400, detail="request body is not JSON") from e
    try:
        payload, _device, _aad = await sync_service.open_session_envelope(
            db, x_sync_session, envelope
        )
    except SyncError as e:
        raise _sync_error(e) from e
    try:
        result = await sync_service.media_push(db, payload)
    except SyncError as e:
        raise _sync_error(e) from e
    return sync_service.seal_response(x_sync_session, result)


@router.post("/bootstrap/manifest")
async def bootstrap_manifest(
    request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    session_id, _payload = await _open_session_payload(request, x_sync_session, db)
    return sync_service.seal_response(session_id, await sync_service.bootstrap_manifest(db))


@router.post("/bootstrap/{entity}")
async def bootstrap_entity(
    entity: str,
    request: Request,
    x_sync_session: str = Header(default=""),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    session_id, payload = await _open_session_payload(request, x_sync_session, db)
    try:
        result = await sync_service.bootstrap_entity(
            db,
            entity,
            int(payload.get("offset", 0)),
            int(payload.get("limit", 200)),
            after_id=payload.get("after_id"),
        )
    except SyncError as e:
        raise _sync_error(e) from e
    return sync_service.seal_response(session_id, result)


@router.get("/devices")
async def devices(db: AsyncSession = Depends(get_db)) -> list[dict[str, Any]]:
    # Desktop-local management UI (Settings → Devices) — loopback use.
    return await sync_service.list_devices(db)


@router.post("/devices/{device_id}/revoke")
async def revoke(device_id: int, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    try:
        await sync_service.revoke_device(db, device_id)
    except SyncError as e:
        raise _sync_error(e) from e
    return {"status": "revoked"}


@router.get("/media/pull/{uuid}")
async def media_pull(
    uuid: str,
    x_sync_session: str = Header(default=""),
    x_sync_media_proof: str = Header(default=""),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Raw media bytes over the sync listener.

    Enveloped JSON can't carry megabytes efficiently, so media pulls
    authenticate with HMAC(P, "media:{uuid}:{session_id}") headers instead —
    same secret, binary-safe transport (documented deviation,
    docs/design/sync-protocol.md §media).
    """
    from app.models.media import Media as MediaModel

    sess = sync_service._sessions.get(x_sync_session)
    if sess is None:
        raise HTTPException(status_code=401, detail="session expired")
    device = (
        await db.execute(select(SyncDevice).where(SyncDevice.id == sess["device_id"]))
    ).scalar_one_or_none()
    if device is None or device.revoked_at is not None:
        raise HTTPException(status_code=401, detail="device revoked")
    secret = bytes.fromhex(device.pairing_verifier)
    expected = hmac_mod.new(
        secret, f"media:{uuid}:{x_sync_session}".encode(), hashlib.sha256
    ).hexdigest()
    if not hmac_mod.compare_digest(x_sync_media_proof, expected):
        raise HTTPException(status_code=401, detail="media proof failed")

    row = (await db.execute(select(MediaModel).where(MediaModel.uuid == uuid))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="media not found")
    # Every other media reader resolves against MEDIA_DIR (DATA_DIR/media) —
    # storage_path is relative to it; joining DATA_DIR made every pull 404.
    path = settings.MEDIA_DIR / row.storage_path
    if not path.is_file():
        raise HTTPException(status_code=404, detail="media file missing")
    # Attachments run to tens of MB — read off the event loop so one pull
    # can't stall every other sync client this listener serves.
    data = await asyncio.to_thread(path.read_bytes)
    # Real MIME from the filename (same helper video_notes uses); "image/*"
    # and friends are not valid Content-Type values and phones key off the
    # exact type when storing/decrypting the blob.
    media_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return Response(
        content=data,
        media_type=media_type,
        headers={
            "X-Sync-Media-Uuid": uuid,
            "Accept-Ranges": "none",
            # The blob's digest: the phone verifies every pull (protocol §media:
            # "chunk + sha256"). The raw-byte deviation dropped the sha256 —
            # without it a corrupted transfer is stored as a good file.
            "X-Sync-Media-Sha256": hashlib.sha256(data).hexdigest(),
        },
    )
