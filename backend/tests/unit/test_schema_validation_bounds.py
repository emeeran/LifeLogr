"""Schema validation bounds: ResetRequest.confirm and BackupConfigCreate.provider.

Both fields used to be free-form ``str``:

* ``ResetRequest.confirm`` reached ``secrets.compare_digest`` in the reset
  route, which raises ``TypeError`` (→ 500) on non-ASCII input; the pattern
  makes the value structurally ASCII-safe before the handler runs.
* ``BackupConfigCreate.provider`` was stored verbatim, so nonsense providers
  were accepted with 201 and only blew up on first use; the Literal matches
  exactly the ids ``BackupService._cloud_provider_for`` can build (and the
  ids the settings UI sends — Synology is normalised to ``webdav`` there).
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient
from pydantic import ValidationError

from app.schemas.backup import BackupConfigCreate
from app.schemas.entry import ResetRequest


class TestResetRequestBounds:
    def test_exact_reset_accepted(self):
        assert ResetRequest(confirm="RESET").confirm == "RESET"

    def test_wrong_ascii_value_passes_schema(self):
        """Wrong-but-ASCII values stay the router's business (constant-time 400),
        exactly as the pinned route contract tests expect."""
        assert ResetRequest(confirm="reset").confirm == "reset"

    @pytest.mark.parametrize("bad", ["RÉSET", "перезагрузка", "重置"])
    def test_non_ascii_confirm_rejected_at_schema(self, bad: str):
        # compare_digest raises TypeError on non-ASCII — it must never see it.
        with pytest.raises(ValidationError):
            ResetRequest(confirm=bad)

    async def test_non_ascii_confirm_is_422_not_500(self, client: AsyncClient):
        """The endpoint must never hand non-ASCII to compare_digest."""
        r = await client.post("/api/v1/entries/reset", json={"confirm": "RÉSET"})
        assert r.status_code == 422
        # Validation rejected it before the destructive handler ran.

    async def test_wrong_ascii_confirm_still_400_with_detail(self, client: AsyncClient):
        """The existing wrong-confirm contract is unchanged (400, not 422)."""
        r = await client.post("/api/v1/entries/reset", json={"confirm": "reset"})
        assert r.status_code == 400
        assert "Confirmation required" in r.json()["detail"]


class TestBackupProviderLiteral:
    @pytest.mark.parametrize("provider", ["google_drive", "onedrive", "dropbox", "box", "webdav"])
    def test_supported_providers_accepted(self, provider: str):
        cfg = BackupConfigCreate(provider=provider, credentials={})
        assert cfg.provider == provider

    @pytest.mark.parametrize("bad", ["ftp", "s3", "google-drive", "", "webdav "])
    def test_unsupported_providers_rejected(self, bad: str):
        with pytest.raises(ValidationError):
            BackupConfigCreate(provider=bad, credentials={})
