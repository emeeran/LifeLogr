"""Global httpx error mapping (T26 regression).

Only restore and the AI provider routes classified provider failures, so an
httpx error escaping any other path surfaced as a bare 500. ``app.main`` now
registers one global ``httpx.HTTPError`` → 502 handler; per-route mappings
with richer provider detail still win because they convert the error before
it can propagate. These tests drive the shared handler through a minimal
FastAPI app (the production app has no route that lets a raw httpx error
escape on purpose — that is the point).
"""

import httpx
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.main import app as production_app
from app.main import httpx_error_handler


def _mini_app() -> FastAPI:
    mini = FastAPI()
    mini.add_exception_handler(httpx.HTTPError, httpx_error_handler)

    @mini.get("/boom-connect")
    async def boom_connect() -> dict[str, str]:
        raise httpx.ConnectError("Name or service not known")

    @mini.get("/boom-status")
    async def boom_status() -> dict[str, str]:
        request = httpx.Request("GET", "https://provider.test/v1/models")
        response = httpx.Response(503, request=request)
        raise httpx.HTTPStatusError("Service Unavailable", request=request, response=response)

    @mini.get("/boom-empty-reason")
    async def boom_empty_reason() -> dict[str, str]:
        raise httpx.ConnectError("")

    return mini


async def _get(path: str) -> httpx.Response:
    app = _mini_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        return await c.get(path)


class TestGlobalHttpxHandler:
    async def test_connect_error_maps_to_502_with_reason(self):
        r = await _get("/boom-connect")
        assert r.status_code == 502
        assert r.json()["detail"].startswith("Upstream provider unreachable")
        assert "Name or service not known" in r.json()["detail"]

    async def test_http_status_error_maps_to_502_with_status_code(self):
        r = await _get("/boom-status")
        assert r.status_code == 502
        assert r.json()["detail"] == "Upstream provider returned HTTP 503"

    async def test_blank_reason_stays_human(self):
        r = await _get("/boom-empty-reason")
        assert r.status_code == 502
        assert r.json()["detail"] == "Upstream provider unreachable"

    def test_handler_is_registered_on_the_production_app(self):
        """The net must actually be installed, not just defined."""
        assert httpx.HTTPError in production_app.exception_handlers
        assert production_app.exception_handlers[httpx.HTTPError] is httpx_error_handler
