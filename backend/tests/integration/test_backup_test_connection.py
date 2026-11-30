"""Backup test-connection error mapping (T16 regression).

``POST /backup/config/{id}/test`` used to let a provider/network failure escape
``BackupService.test_connection`` as a raw httpx error, which the global handler
turned into a 500 — so the route's ``success=False`` branch was dead code and
the UI could only show "Internal server error". The service now classifies the
failure like restore (``BackupProviderError``), and the route reports it as a
structured test result.
"""

import httpx
import respx
from httpx import AsyncClient


async def _create_webdav_config(client: AsyncClient) -> int:
    r = await client.post(
        "/api/v1/backup/config",
        json={
            "provider": "webdav",
            "credentials": {
                "url": "https://dav.example.com",
                "username": "u",
                "password": "p",
            },
        },
    )
    assert r.status_code == 201
    return r.json()["id"]


class TestConnectionErrorMapping:
    @respx.mock
    async def test_network_failure_is_structured_failure_not_500(
        self, client: AsyncClient
    ):
        """A dropped connection reports success=False + the provider reason."""
        config_id = await _create_webdav_config(client)
        respx.request("PROPFIND", "https://dav.example.com/remote.php/dav/files/u/").mock(
            side_effect=httpx.ConnectError("Name or service not known")
        )

        r = await client.post(f"/api/v1/backup/config/{config_id}/test")

        assert r.status_code == 200, "a failed test is a test result, not a server error"
        body = r.json()
        assert body["success"] is False
        assert body["message"], "the generic 'Connection failed' must not mask the cause"
        assert "Cloud provider request failed" in body["message"]

    @respx.mock
    async def test_http_error_from_provider_is_structured_failure(
        self, client: AsyncClient
    ):
        """An HTTP-level failure (e.g. expired auth) is classified the same way."""
        config_id = await _create_webdav_config(client)
        respx.request("PROPFIND", "https://dav.example.com/remote.php/dav/files/u/").mock(
            side_effect=httpx.ReadTimeout("timed out")
        )

        r = await client.post(f"/api/v1/backup/config/{config_id}/test")

        assert r.status_code == 200
        assert r.json()["success"] is False
        assert "Cloud provider request failed" in r.json()["message"]

    @respx.mock
    async def test_successful_probe_reports_ok(self, client: AsyncClient):
        """The happy path is unchanged: a reachable provider says Connection OK."""
        config_id = await _create_webdav_config(client)
        respx.request("PROPFIND", "https://dav.example.com/remote.php/dav/files/u/").respond(
            207, text=""
        )

        r = await client.post(f"/api/v1/backup/config/{config_id}/test")

        assert r.status_code == 200
        assert r.json() == {"success": True, "message": "Connection OK"}
