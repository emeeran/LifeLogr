"""Encryption router guards: double-encrypt → 400, decrypt-text failures logged.

``POST /entries/{id}/encryption/encrypt`` used to let ``EncryptionService``'s
``ValueError("Entry is already encrypted")`` escape as a 500 (every sibling
route already mapped it to 400), and ``/encryption/decrypt-text`` swallowed
its exception with a flat 400 and no log — a non-passphrase failure (KDF
change, corrupt envelope) was undiagnosable.
"""

from __future__ import annotations

import logging

import pytest
from httpx import AsyncClient


async def _entry(client: AsyncClient) -> dict[str, object]:
    r = await client.post(
        "/api/v1/entries", json={"entry_date": "2026-05-01", "body": "Secret diary"}
    )
    assert r.status_code == 201, r.text
    return r.json()


class TestEncryptDoubleClick:
    async def test_encrypting_already_encrypted_entry_returns_400(self, client: AsyncClient):
        entry = await _entry(client)
        first = await client.post(
            f"/api/v1/entries/{entry['id']}/encryption/encrypt", json={"passphrase": "mypass"}
        )
        assert first.status_code == 200

        # Double-click / retry: same 400-with-JSON-detail contract as the
        # decrypt and note-encrypt routes, not a 500.
        second = await client.post(
            f"/api/v1/entries/{entry['id']}/encryption/encrypt", json={"passphrase": "mypass"}
        )
        assert second.status_code == 400
        assert "already encrypted" in second.json()["detail"]


class TestDecryptTextLogging:
    async def test_failed_decrypt_text_returns_400_and_logs(
        self, client: AsyncClient, caplog: pytest.LogCaptureFixture
    ):
        with caplog.at_level(logging.WARNING, logger="app.routers.encryption"):
            r = await client.post(
                "/api/v1/encryption/decrypt-text",
                json={"encrypted_text": "not-a-valid-envelope", "passphrase": "pw"},
            )

        assert r.status_code == 400
        assert "Decryption failed" in r.json()["detail"]
        # The flat 400 must not be silent — the underlying error is logged so a
        # non-passphrase failure is diagnosable.
        warnings = [rec for rec in caplog.records if rec.levelno == logging.WARNING]
        assert any("decryption failed" in rec.message.lower() for rec in warnings)
        assert any(rec.exc_info for rec in warnings)
