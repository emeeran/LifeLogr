"""Mobile-sync router — /api/v1/sync/*.

Session-scoped routes take `X-Sync-Session` + an enveloped body and return an
enveloped body; every route here MUST go through the envelope check — the LAN
listener serves only this router, so nothing leaks unencrypted (FR-24).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.services import sync_service
from app.services.sync_service import SyncError

router = APIRouter(prefix="/api/v1/sync", tags=["sync"])


def _sync_error(e: SyncError) -> HTTPException:
    return HTTPException(status_code=e.status, detail=e.detail)


# ── Pairing (unencrypted: only code-derived proofs cross the wire) ─────────


@router.post("/pair/init")
async def pair_init(payload: dict, db: AsyncSession = Depends(get_db)) -> dict:
    try:
        return await sync_service.pair_init(db, str(payload.get("device_name", "phone")))
    except SyncError as e:
        raise _sync_error(e) from e


@router.post("/pair/confirm")
async def pair_confirm(payload: dict, db: AsyncSession = Depends(get_db)) -> dict:
    try:
        return await sync_service.pair_confirm(
            db,
            str(payload.get("pairing_id", "")),
            str(payload.get("code", "")),
            str(payload.get("proof", "")),
        )
    except SyncError as e:
        raise _sync_error(e) from e


@router.post("/session/open")
async def session_open(payload: dict, db: AsyncSession = Depends(get_db)) -> dict:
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
) -> tuple[str, dict]:
    body = await request.json()
    try:
        payload, _device, _aad = await sync_service._session(
            db, x_sync_session, body
        )
    except SyncError as e:
        raise _sync_error(e) from e
    return x_sync_session, payload


@router.post("/secret/media")
async def secret_media(request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)) -> dict:
    session_id, _payload = await _open_session_payload(request, x_sync_session, db)
    return sync_service.seal_response(session_id, {"secret_key": sync_service.media_secret_key()})


@router.post("/changes")
async def changes(request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)) -> dict:
    session_id, payload = await _open_session_payload(request, x_sync_session, db)
    try:
        result = await sync_service.changes(db, str(payload.get("cursor", "")), str(payload.get("entity", "")))
    except SyncError as e:
        raise _sync_error(e) from e
    return sync_service.seal_response(session_id, result)


@router.post("/push")
async def push(request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)) -> dict:
    session_id, payload = await _open_session_payload(request, x_sync_session, db)
    results = await sync_service.push(db, payload.get("changes", []))
    return sync_service.seal_response(session_id, {"results": results})


@router.post("/media/manifest")
async def media_manifest(request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)) -> dict:
    session_id, _payload = await _open_session_payload(request, x_sync_session, db)
    return sync_service.seal_response(session_id, {"items": await sync_service.media_manifest(db)})


@router.post("/bootstrap/manifest")
async def bootstrap_manifest(request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)) -> dict:
    session_id, _payload = await _open_session_payload(request, x_sync_session, db)
    return sync_service.seal_response(session_id, await sync_service.bootstrap_manifest(db))


@router.post("/bootstrap/{entity}")
async def bootstrap_entity(entity: str, request: Request, x_sync_session: str = Header(default=""), db: AsyncSession = Depends(get_db)) -> dict:
    session_id, payload = await _open_session_payload(request, x_sync_session, db)
    try:
        result = await sync_service.bootstrap_entity(
            db, entity, int(payload.get("offset", 0)), int(payload.get("limit", 200))
        )
    except SyncError as e:
        raise _sync_error(e) from e
    return sync_service.seal_response(session_id, result)


@router.get("/devices")
async def devices(db: AsyncSession = Depends(get_db)) -> list[dict]:
    # Desktop-local management UI (Settings → Devices) — loopback use.
    return await sync_service.list_devices(db)


@router.post("/devices/{device_id}/revoke")
async def revoke(device_id: int, db: AsyncSession = Depends(get_db)) -> dict:
    try:
        await sync_service.revoke_device(db, device_id)
    except SyncError as e:
        raise _sync_error(e) from e
    return {"status": "revoked"}
