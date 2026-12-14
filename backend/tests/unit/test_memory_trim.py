"""Heavy image jobs are bounded and give their memory back afterwards."""

import asyncio
import threading
import time

from app.core import memory
from app.services import media_service


async def test_image_jobs_run_two_at_a_time_and_trim(monkeypatch):
    active = 0
    peak = 0
    lock = threading.Lock()
    trims: list[int] = []
    monkeypatch.setattr(media_service, "trim_heap", lambda: trims.append(1))

    def job(_value: int) -> int:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1
        return _value

    results = await asyncio.gather(*(media_service.run_image_job(job, i) for i in range(6)))
    assert results == list(range(6))
    assert peak == 2, "a folder of photos must not decode all at once"
    assert len(trims) == 6, "every finished job hands its freed pages back"


async def test_image_job_trims_even_when_the_job_fails(monkeypatch):
    trims: list[int] = []
    monkeypatch.setattr(media_service, "trim_heap", lambda: trims.append(1))

    def boom() -> None:
        raise RuntimeError("decode failed")

    try:
        await media_service.run_image_job(boom)
    except RuntimeError:
        pass
    assert trims == [1]
    # The slot is free again for the next job.
    assert await media_service.run_image_job(lambda: "ok") == "ok"


def test_trim_heap_never_raises(monkeypatch):
    class NoLibc:
        def __init__(self, *args: object) -> None:
            raise OSError("no libc here")

    monkeypatch.setattr(memory.ctypes, "CDLL", NoLibc)
    assert memory.trim_heap() is None
