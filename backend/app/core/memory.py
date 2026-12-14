"""Hand freed heap memory back to the operating system.

glibc's allocator keeps freed memory in its arenas for reuse. After a batch of
image conversions, thumbnails or OCR jobs the decoded bitmaps are gone but the
pages stay resident (14–50 MiB after a few large uploads), so the backend's
footprint only ever grows. ``malloc_trim(0)`` releases every free page it can.
"""

from __future__ import annotations

import ctypes
import logging

logger = logging.getLogger(__name__)


def trim_heap() -> None:
    """Release free heap pages to the OS. Best effort: never raises.

    A no-op outside glibc (the call is missing); the cost is well under a few
    milliseconds for a process this size.
    """
    try:
        # None = the running process's own symbols; malloc_trim lives in libc,
        # which is always loaded.
        freed = ctypes.CDLL(None).malloc_trim(0)
    except (AttributeError, OSError, ValueError) as exc:
        logger.debug("malloc_trim unavailable: %s", exc)
        return
    if not freed:
        # Nothing was free at the top of the heap, or the pages are still in
        # use — not an error, so not logged above debug.
        logger.debug("malloc_trim released nothing")
