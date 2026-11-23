"""Best-effort desktop notification delivery (shared by event scheduling).

Extracted from the removed ReminderService — event notifications (T1.6) use
the same platforms and the same fire-and-forget contract: a missing backend
or exotic platform logs one structured warning per platform and returns.
"""

from __future__ import annotations

import json
import logging
import subprocess
import sys

logger = logging.getLogger(__name__)

# Platforms we already warned about, so an unsupported box (or a Linux box
# without notify-send) logs one structured line instead of one per event.
_WARNED_PLATFORMS: set[str] = set()


def notification_argv(title: str, message: str) -> list[str] | None:
    """Best-effort desktop-notification command for this platform.

    Linux → ``notify-send``; macOS → ``osascript``; anything else has no
    bundled backend, so we return ``None``. ``--`` ends option parsing on
    notify-send, so a title/message starting with ``-`` (e.g. "- 09:00
    standup") is treated as text rather than a flag.
    """
    if sys.platform.startswith("linux"):
        return ["notify-send", "-a", "LifeLogr", "--", title, message]
    if sys.platform == "darwin":
        # osascript takes a script string, so quote the text for AppleScript.
        script = f"display notification {json.dumps(message)} with title {json.dumps(title)}"
        return ["osascript", "-e", script]
    return None


def send_notification(title: str, message: str) -> None:
    """Spawn a desktop notification (fire-and-forget, never raises).

    Off the event loop callers should wrap in ``asyncio.to_thread`` — spawning
    the subprocess blocks, and this is the only blocking call on the path.
    """
    argv = notification_argv(title, message)
    if argv is None:
        platform = sys.platform
        if platform not in _WARNED_PLATFORMS:
            _WARNED_PLATFORMS.add(platform)
            logger.warning(
                "No desktop notification backend for platform=%s; "
                "event notifications will not be shown",
                platform,
            )
        return
    try:
        subprocess.Popen(
            argv,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except (FileNotFoundError, OSError):
        platform = f"{sys.platform}:{argv[0]}"
        if platform not in _WARNED_PLATFORMS:
            _WARNED_PLATFORMS.add(platform)
            logger.warning(
                "Desktop notification command %s not available on platform=%s; "
                "event notification skipped",
                argv[0],
                sys.platform,
            )
