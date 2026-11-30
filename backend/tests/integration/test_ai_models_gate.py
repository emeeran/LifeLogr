"""Remote gate for ``POST /ai/providers/models`` (T17 regression).

That route ships the supplied API key to whatever ``base_url`` the request
names, so it is an exfiltration endpoint exactly like create/update provider —
but it never ran the ``_require_remote_confirmation`` gate. A drive-by request
could use the victim's stored key material flow to probe an arbitrary remote
host. The gate is now enforced before ``list_models``.
"""

import httpx
import respx
from httpx import AsyncClient


class TestProviderModelsRemoteGate:
    async def test_non_loopback_without_confirm_is_rejected(self, client: AsyncClient):
        with respx.mock(assert_all_mocked=False) as _:
            r = await client.post(
                "/api/v1/ai/providers/models",
                json={"base_url": "https://api.example.com/v1", "api_key": "sk-x"},
            )
        assert r.status_code == 400, "must match create_provider's gate response"
        assert "non-loopback" in r.json()["detail"]

    @respx.mock
    async def test_non_loopback_rejection_makes_no_network_call(
        self, client: AsyncClient
    ):
        route = respx.get("https://api.example.com/v1/models").mock(
            return_value=httpx.Response(200, json={"data": [{"id": "m1"}]})
        )
        r = await client.post(
            "/api/v1/ai/providers/models",
            json={"base_url": "https://api.example.com/v1", "api_key": "sk-x"},
        )
        assert r.status_code == 400
        assert route.call_count == 0, "the key must never be sent to the remote host"

    @respx.mock
    async def test_non_loopback_with_confirm_proceeds(self, client: AsyncClient):
        respx.get("https://api.example.com/v1/models").respond(
            200, json={"data": [{"id": "m1"}, {"id": "m0"}]}
        )
        r = await client.post(
            "/api/v1/ai/providers/models",
            json={
                "base_url": "https://api.example.com/v1",
                "api_key": "sk-x",
                "confirm_remote": True,
            },
        )
        assert r.status_code == 200
        assert [m["id"] for m in r.json()["models"]] == ["m0", "m1"]

    @respx.mock
    async def test_loopback_needs_no_confirmation(self, client: AsyncClient):
        respx.get("http://localhost:11434/v1/models").respond(
            200, json={"data": [{"id": "llama3"}]}
        )
        r = await client.post(
            "/api/v1/ai/providers/models",
            json={"base_url": "http://localhost:11434/v1"},
        )
        assert r.status_code == 200
        assert r.json()["models"] == [{"id": "llama3", "owned_by": ""}]

    async def test_base_url_validators_still_apply(self, client: AsyncClient):
        """The extended schema inherits the shared base_url normalization."""
        r = await client.post(
            "/api/v1/ai/providers/models",
            json={"base_url": "not-a-url"},
        )
        assert r.status_code == 422
