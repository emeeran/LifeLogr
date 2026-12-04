"""Mobile-sync suite: envelope codec vectors, pairing/session handshake,
replay rejection, changes/push, bootstrap (PRD M2 test matrix subset).
The full adversarial matrix (per-entity conflicts, media resume) extends
this file as the mobile engine lands."""

from __future__ import annotations

import base64
import hashlib
import secrets

import pytest
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives import hashes
from httpx import AsyncClient
from sqlalchemy import text

from app.core.config import settings
from app.services import sync_service


# ---------------------------------------------------------------------------
# Codec vectors — the Rust engine must reproduce these byte-for-byte
# ---------------------------------------------------------------------------


def test_pairing_secret_vector() -> None:
    secret = sync_service.derive_pairing_secret("123456", "aabb")
    assert hashlib.pbkdf2_hmac("sha256", b"123456", bytes.fromhex("aabb"), 600_000) == secret


def test_session_key_vector() -> None:
    client = bytes(range(16))
    server = bytes(range(16, 32))
    key = sync_service.hkdf_session_key(b"p" * 32, client, server)
    hk = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=client + server,
        info=b"lifelogr-sync-session-v1",
    )
    assert hk.derive(b"p" * 32) == key


def test_envelope_roundtrip() -> None:
    key = secrets.token_bytes(32)
    payload = {"hello": ["world", 1]}
    env = sync_service.seal(key, "dev:1", payload)
    assert env["v"] == 1
    assert sync_service.open_envelope(key, "dev:1", env) == payload


def test_envelope_rejects_wrong_aad() -> None:
    key = secrets.token_bytes(32)
    env = sync_service.seal(key, "dev:1", {"x": 1})
    with pytest.raises(sync_service.SyncError) as exc:
        sync_service.open_envelope(key, "dev:2", env)
    assert exc.value.status == 401


def test_envelope_rejects_tampered_ct() -> None:
    key = secrets.token_bytes(32)
    env = sync_service.seal(key, "dev:1", {"x": 1})
    ct = bytearray(base64.b64decode(env["ct"]))
    ct[0] ^= 0xFF
    env["ct"] = base64.b64encode(bytes(ct)).decode()
    with pytest.raises(sync_service.SyncError):
        sync_service.open_envelope(key, "dev:1", env)


# ---------------------------------------------------------------------------
# Handshake + session flow over the ASGI app
# ---------------------------------------------------------------------------


async def test_pairing_rejects_a_self_chosen_code(client: AsyncClient) -> None:
    """The security property the whole pairing flow rests on (PR #28 review):

    a LAN caller can reach pair/init and pair_confirm, but the window is
    bound to the code the DESKTOP generated. A caller that picks its own
    code and computes a perfectly valid proof for it must be rejected —
    otherwise the displayed code is decoration and any LAN peer can pair.
    """
    r = await client.post("/api/v1/sync/pair/init", json={"device_name": "rogue-phone"})
    assert r.status_code == 200
    pairing = r.json()
    rogue_code = "000000"
    secret = sync_service.derive_pairing_secret(rogue_code, pairing["salt"])
    proof = sync_service.proof_of(secret, f"{pairing['pairing_id']}:rogue-phone")
    r = await client.post(
        "/api/v1/sync/pair/confirm",
        json={"pairing_id": pairing["pairing_id"], "code": rogue_code, "proof": proof},
    )
    assert r.status_code == 401, "a self-chosen code must never pair"


async def test_pairing_code_only_returned_to_loopback() -> None:
    """A non-loopback pair/init gets the window, never the code."""
    import httpx

    from app.main import app

    # Non-loopback CLIENT but a trusted Host header (loopback origin), so
    # the request clears the Host/CSRF guard and reaches the route — which
    # must still refuse to hand the code to a non-loopback caller.
    app_transport = httpx.ASGITransport(app=app, client=("192.168.1.50", 51000))
    async with AsyncClient(transport=app_transport, base_url="http://localhost:9999") as c:
        r = await c.post("/api/v1/sync/pair/init", json={"device_name": "lan-phone"})
    assert r.status_code == 200
    body = r.json()
    assert "code" not in body
    assert body["pairing_id"] and body["salt"]


# NOTE: intentionally NO local `client` fixture — the root conftest's
# `client` overrides get_db onto the throwaway test engine. A local fixture
# here would point the app at the real data dir (learned the hard way: it
# wrote test device rows into the production journal DB).


async def _pair_and_open(client: AsyncClient) -> tuple[int, str, bytes]:
    r = await client.post("/api/v1/sync/pair/init", json={"device_name": "test-phone"})
    assert r.status_code == 200
    pairing = r.json()
    # The test client connects from loopback (ASGITransport default), so the
    # desktop-generated code is in the response — the pairing window is
    # bound to THIS code (see test_pairing_rejects_a_self_chosen_code).
    code = pairing["code"]
    secret = sync_service.derive_pairing_secret(code, pairing["salt"])
    proof = sync_service.proof_of(secret, f"{pairing['pairing_id']}:test-phone")
    r = await client.post(
        "/api/v1/sync/pair/confirm",
        json={"pairing_id": pairing["pairing_id"], "code": code, "proof": proof},
    )
    assert r.status_code == 200, r.text
    device = r.json()

    client_nonce = base64.b64encode(secrets.token_bytes(16)).decode()
    proof = sync_service.proof_of(secret, client_nonce)
    r = await client.post(
        "/api/v1/sync/session/open",
        json={"device_id": device["device_id"], "client_nonce": client_nonce, "proof": proof},
    )
    assert r.status_code == 200, r.text
    session = r.json()
    key = sync_service.hkdf_session_key(
        secret,
        base64.b64decode(client_nonce),
        base64.b64decode(session["server_nonce"]),
    )
    return device["device_id"], session["session_id"], key


def _seal_with_counter(key: bytes, device_id: int, counter: int, payload: dict) -> dict:
    env = sync_service.seal(key, f"{device_id}:{counter}", payload)
    env["counter"] = counter
    return env


async def test_session_flow_and_changes(client: AsyncClient, db_session) -> None:
    device_id, session_id, key = await _pair_and_open(client)
    assert device_id > 0

    # Enveloped changes call — cursor far in the past returns whatever exists.
    env = _seal_with_counter(key, device_id, 1, {"cursor": "2000-01-01 00:00:00", "entity": "entries"})
    r = await client.post(
        "/api/v1/sync/changes",
        json=env,
        headers={"X-Sync-Session": session_id},
    )
    assert r.status_code == 200, r.text
    opened = sync_service.open_envelope(key, f"resp:{session_id}:1", r.json())
    assert {"cursor", "items", "tombstones"} <= opened.keys()


async def test_replay_rejected(client: AsyncClient) -> None:
    device_id, session_id, key = await _pair_and_open(client)
    env = _seal_with_counter(key, device_id, 1, {"cursor": "2000-01-01 00:00:00", "entity": "entries"})
    headers = {"X-Sync-Session": session_id}
    r1 = await client.post("/api/v1/sync/changes", json=env, headers=headers)
    assert r1.status_code == 200
    # Same counter again → replay → 409.
    r2 = await client.post("/api/v1/sync/changes", json=env, headers=headers)
    assert r2.status_code == 409


async def test_non_enveloped_body_rejected(client: AsyncClient) -> None:
    _device_id, session_id, _key = await _pair_and_open(client)
    r = await client.post(
        "/api/v1/sync/changes",
        json={"cursor": "", "entity": "entries"},
        headers={"X-Sync-Session": session_id},
    )
    assert r.status_code in (400, 401, 409, 422), "bare traffic must never pass (FR-24)"


async def test_revocation_invalidates_session(client: AsyncClient, db_session) -> None:
    device_id, session_id, key = await _pair_and_open(client)
    r = await client.post(f"/api/v1/sync/devices/{device_id}/revoke")
    assert r.status_code == 200
    env = _seal_with_counter(key, device_id, 100, {"cursor": "", "entity": "entries"})
    r = await client.post(
        "/api/v1/sync/changes", json=env, headers={"X-Sync-Session": session_id}
    )
    assert r.status_code in (401, 404), "revocation must invalidate immediately (FR-28)"


async def test_push_create_and_conflict(client: AsyncClient, db_session) -> None:
    device_id, session_id, key = await _pair_and_open(client)
    uuid_ = secrets.token_hex(16)
    env = _seal_with_counter(
        key,
        device_id,
        1,
        {
            "changes": [
                {
                    "entity": "entries",
                    "op": "create",
                    "uuid": uuid_,
                    "field_group": "content",
                    "base_updated_at": None,
                    "data": {"body": "phone entry", "entry_date": "2026-11-21"},
                }
            ]
        },
    )
    r = await client.post("/api/v1/sync/push", json=env, headers={"X-Sync-Session": session_id})
    assert r.status_code == 200, r.text
    opened = sync_service.open_envelope(key, f"resp:{session_id}:1", r.json())
    assert opened["results"][0]["status"] == "applied"
    # Row exists desktop-side with the pushed uuid.
    row = (
        await db_session.execute(text("SELECT id, body, uuid FROM entries WHERE uuid = :u"), {"u": uuid_})
    ).first()
    assert row is not None and row.body == "phone entry"


async def test_bootstrap_manifest(client: AsyncClient) -> None:
    _device_id, session_id, key = await _pair_and_open(client)
    env = _seal_with_counter(key, _device_id, 1, {})
    r = await client.post(
        "/api/v1/sync/bootstrap/manifest", json=env, headers={"X-Sync-Session": session_id}
    )
    assert r.status_code == 200
    opened = sync_service.open_envelope(key, f"resp:{session_id}:1", r.json())
    assert "entities" in opened and "entries" in opened["entities"]


async def test_secret_media_requires_session(client: AsyncClient) -> None:
    r = await client.post("/api/v1/sync/secret/media", json={})
    assert r.status_code in (400, 401, 422)
    # And when properly enveloped it returns the real SECRET_KEY (D2).
    device_id, session_id, key = await _pair_and_open(client)
    env = _seal_with_counter(key, device_id, 1, {})
    r = await client.post(
        "/api/v1/sync/secret/media", json=env, headers={"X-Sync-Session": session_id}
    )
    assert r.status_code == 200
    opened = sync_service.open_envelope(key, f"resp:{session_id}:1", r.json())
    assert opened["secret_key"] == settings.SECRET_KEY
