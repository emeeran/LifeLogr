"""TTS request bounds and prewarm task lifecycle.

Regression tests for two router-level issues:

* ``SpeakRequest.text`` / ``PrewarmRequest.text`` had no ``max_length``, so a
  client could queue an arbitrarily large synthesis (CPU + cache disk) — the
  AI tool schemas cap their text at 50 000 and TTS now matches.
* ``_prewarm_tasks`` kept a strong reference to every background prewarm task
  but never discarded completed ones, leaking one Task object per journal
  open/save for the life of the process.
"""

import asyncio
import sys
from types import SimpleNamespace

from httpx import AsyncClient

from app.routers import tts


def _install_fake_edge_tts(monkeypatch) -> dict:
    """Install a fake edge_tts module (the router imports it lazily)."""
    calls = {"n": 0}

    class FakeCommunicate:
        def __init__(self, text, voice, **kwargs):
            self.text = text
            self.voice = voice
            calls["n"] += 1

        async def stream(self):
            yield {"type": "audio", "data": b"MP3DATA:" + self.text.encode()[:16]}
            yield {"type": "WordBoundary", "data": None}

    fake = SimpleNamespace(Communicate=FakeCommunicate, list_voices=_noop_list_voices)
    monkeypatch.setitem(sys.modules, "edge_tts", fake)
    calls["communicate_cls"] = FakeCommunicate
    calls["fake"] = fake
    return calls


async def _noop_list_voices():
    return []


async def _await_prewarm_tasks() -> None:
    """Wait for in-flight prewarm tasks, then let done callbacks run."""
    pending = [t for t in tts._prewarm_tasks if not t.done()]
    if pending:
        await asyncio.gather(*pending)
    # The discard callback is scheduled with call_soon — one loop tick runs it.
    await asyncio.sleep(0)


class TestSpeakBounds:
    async def test_oversized_speak_text_is_422(self, client: AsyncClient, monkeypatch):
        _install_fake_edge_tts(monkeypatch)
        r = await client.post("/api/v1/tts/speak", json={"text": "x" * 50_001})
        assert r.status_code == 422
        # And no synthesis was queued for the rejected payload.
        assert not tts._prewarm_tasks

    async def test_empty_speak_text_is_422(self, client: AsyncClient, monkeypatch):
        # min_length=1: a truly empty payload is a client bug (whitespace-only
        # text still cleans to "" and returns {"key": ""} as before).
        _install_fake_edge_tts(monkeypatch)
        r = await client.post("/api/v1/tts/speak", json={"text": ""})
        assert r.status_code == 422

    async def test_at_cap_speak_text_is_accepted(self, client: AsyncClient, monkeypatch):
        _install_fake_edge_tts(monkeypatch)
        r = await client.post("/api/v1/tts/speak", json={"text": "x" * 50_000})
        assert r.status_code == 200
        assert len(r.json()["key"]) == 40


class TestPrewarmBounds:
    async def test_oversized_prewarm_text_is_422(self, client: AsyncClient, monkeypatch):
        _install_fake_edge_tts(monkeypatch)
        r = await client.post("/api/v1/tts/prewarm", json={"text": "x" * 50_001})
        assert r.status_code == 422
        assert not tts._prewarm_tasks, "rejected payload must not queue background work"

    async def test_empty_prewarm_text_is_422(self, client: AsyncClient, monkeypatch):
        _install_fake_edge_tts(monkeypatch)
        r = await client.post("/api/v1/tts/prewarm", json={"text": ""})
        assert r.status_code == 422


class TestPrewarmTaskLifecycle:
    async def test_completed_prewarm_task_is_discarded(
        self, client: AsyncClient, tmp_path, monkeypatch
    ):
        # DETERMINISTIC in-flight window: the fake synthesis blocks on a gate
        # the test controls. The bare race (fast task completes + its discard
        # callback runs before the in-flight assertion) made this test flake
        # under CI load — the strong-reference claim needs the task provably
        # still running at the assertion point.
        gate = asyncio.Event()
        calls = _install_fake_edge_tts(monkeypatch)

        class GatedCommunicate(calls["communicate_cls"]):
            async def stream(self):
                await gate.wait()
                async for chunk in super().stream():
                    yield chunk

        calls["fake"].Communicate = GatedCommunicate
        monkeypatch.setattr(tts.settings, "TTS_CACHE_DIR", tmp_path)
        tts._prewarm_tasks.clear()

        r = await client.post("/api/v1/tts/prewarm", json={"text": "warm me up"})
        assert r.status_code == 200
        assert r.json() == {"cached": False}
        assert tts._prewarm_tasks, "the in-flight task must hold a strong reference"

        gate.set()
        await _await_prewarm_tasks()
        assert not tts._prewarm_tasks, (
            "a completed prewarm task must be discarded, not kept for the process lifetime"
        )
