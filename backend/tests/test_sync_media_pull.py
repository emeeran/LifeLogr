"""Router-level regressions for the sync media pull + pairing code.

The media pull resolved ``storage_path`` against ``DATA_DIR`` (every other
reader uses ``MEDIA_DIR``), so it 404'd on every attachment; it also read the
file on the event loop and labelled the response with placeholder MIME types
(``image/*`` is not a valid Content-Type). The pairing code came from
``random.randint`` — the MTR-seeded PRNG the ``secrets`` module exists to
replace for exactly this kind of trust-root value.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import random
import re
import secrets as py_secrets
from datetime import date

from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.main import app
from app.models.entry import Entry
from app.models.media import Media
from app.services import sync_service


async def _pair_and_open(client: AsyncClient) -> tuple[str, bytes]:
    """Pair a device and open a session; returns (session_id, session key)."""
    r = await client.post("/api/v1/sync/pair/init", json={"device_name": "media-pull-test"})
    assert r.status_code == 200, r.text
    pairing = r.json()
    # Loopback test client → the desktop-generated code is in the response;
    # the pairing window is bound to it (self-chosen codes are rejected).
    code = pairing["code"]
    secret = sync_service.derive_pairing_secret(code, pairing["salt"])
    proof = sync_service.proof_of(secret, f"{pairing['pairing_id']}:media-pull-test")
    r = await client.post(
        "/api/v1/sync/pair/confirm",
        json={"pairing_id": pairing["pairing_id"], "code": code, "proof": proof},
    )
    assert r.status_code == 200, r.text
    device_id = r.json()["device_id"]

    client_nonce = base64.b64encode(py_secrets.token_bytes(16)).decode()
    proof = sync_service.proof_of(secret, client_nonce)
    r = await client.post(
        "/api/v1/sync/session/open",
        json={"device_id": device_id, "client_nonce": client_nonce, "proof": proof},
    )
    assert r.status_code == 200, r.text
    session = r.json()
    key = sync_service.hkdf_session_key(
        secret, base64.b64decode(client_nonce), base64.b64decode(session["server_nonce"])
    )
    return session["session_id"], key


def _media_proof(secret: bytes, uuid: str, session_id: str) -> str:
    return hmac.new(secret, f"media:{uuid}:{session_id}".encode(), hashlib.sha256).hexdigest()


async def _store_media_file(db_session: AsyncSession, *, name: str) -> tuple[str, bytes]:
    """Insert a media row + its file under MEDIA_DIR; returns (uuid, bytes)."""
    entry = Entry(entry_date=date(2026, 11, 30), body="media host")
    db_session.add(entry)
    await db_session.flush()
    payload = b"\x89PNG\r\n\x1a\n" + py_secrets.token_bytes(64)
    rel_path = f"images/{name}"
    target = settings.MEDIA_DIR / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(payload)
    media = Media(
        entry_id=entry.id,
        filename=name,
        media_type="image",
        file_size=len(payload),
        storage_path=rel_path,
        is_inline=False,
    )
    db_session.add(media)
    await db_session.commit()
    return media.uuid, payload


async def _device_secret(db_session: AsyncSession) -> bytes:
    """The paired device's verifier (the shared secret the HMAC proof uses)."""
    verifier = (
        await db_session.execute(text("SELECT pairing_verifier FROM sync_devices ORDER BY id"))
    ).scalar()
    assert verifier is not None
    return bytes.fromhex(verifier)


async def test_media_pull_serves_the_file_with_a_real_mime_type(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    session_id, _key = await _pair_and_open(client)
    uuid_, payload = await _store_media_file(db_session, name="sync-photo.png")
    device_secret = await _device_secret(db_session)

    r = await client.get(
        f"/api/v1/sync/media/pull/{uuid_}",
        headers={
            "X-Sync-Session": session_id,
            "X-Sync-Media-Proof": _media_proof(device_secret, uuid_, session_id),
        },
    )
    assert r.status_code == 200, r.text  # was 404: the DATA_DIR join missed every file
    assert r.content == payload
    assert r.headers["content-type"].startswith("image/png")
    assert r.headers["x-sync-media-uuid"] == uuid_


async def test_media_pull_rejects_a_wrong_proof(client: AsyncClient, db_session: AsyncSession) -> None:
    session_id, _key = await _pair_and_open(client)
    uuid_, _payload = await _store_media_file(db_session, name="sync-photo-2.png")
    r = await client.get(
        f"/api/v1/sync/media/pull/{uuid_}",
        headers={
            "X-Sync-Session": session_id,
            "X-Sync-Media-Proof": "0" * 64,
        },
    )
    assert r.status_code == 401


async def test_media_pull_unknown_extension_falls_back_to_octet_stream(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    session_id, _key = await _pair_and_open(client)
    uuid_, _payload = await _store_media_file(db_session, name="raw-blob.llm1")
    device_secret = await _device_secret(db_session)
    r = await client.get(
        f"/api/v1/sync/media/pull/{uuid_}",
        headers={
            "X-Sync-Session": session_id,
            "X-Sync-Media-Proof": _media_proof(device_secret, uuid_, session_id),
        },
    )
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/octet-stream")


# ---------------------------------------------------------------------------
# Pairing code: crypto RNG, six digits, loopback only
# ---------------------------------------------------------------------------


async def test_pairing_code_is_always_six_digits(client: AsyncClient) -> None:
    """Format guard: the code must be zero-padded 6 digits (the phone's
    input UI and the PBKDF2 stretch both assume exactly that shape)."""
    for _ in range(10):
        r = await client.post("/api/v1/sync/pair/init", json={"device_name": "rng-check"})
        assert r.status_code == 200, r.text
        assert re.fullmatch(r"\d{6}", r.json()["code"])


async def test_pairing_code_never_comes_from_the_random_module(
    client: AsyncClient, monkeypatch
) -> None:
    """The code is the root of the sync trust chain — it must come from
    ``secrets`` (CSPRNG), not the MTR-seeded ``random`` module."""

    def _poisoned(*args: object, **kwargs: object) -> int:
        raise AssertionError("random.randint must not generate the pairing code")

    monkeypatch.setattr(random, "randint", _poisoned)
    r = await client.post("/api/v1/sync/pair/init", json={"device_name": "rng-guard"})
    assert r.status_code == 200, r.text
    assert re.fullmatch(r"\d{6}", r.json()["code"])


async def test_pairing_code_hidden_from_lan_callers(client: AsyncClient) -> None:
    """A non-loopback caller gets the pairing window but never the code —
    the old loopback check must survive the RNG change."""
    # A second transport presenting as a LAN address (dependency overrides
    # from the `client` fixture still apply — they live on the app object).
    lan_client = AsyncClient(
        transport=ASGITransport(app=app, client=("192.168.1.42", 54321)),
        base_url="http://test",
    )
    async with lan_client:
        r = await lan_client.post("/api/v1/sync/pair/init", json={"device_name": "lan-phone"})
        assert r.status_code == 200, r.text
        assert "code" not in r.json()
