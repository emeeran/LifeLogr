"""Child-process environment fix for the PyInstaller (frozen) backend.

The PyInstaller bootloader prepends its extraction dir (``/tmp/_MEI…``) to
``LD_LIBRARY_PATH`` so the bundled Python finds its shared libraries. Every
subprocess the backend spawns (``tesseract``, ``ffmpeg``, …) inherits that
path and then loads the *bundled* ``libssl``/``libcurl``/… instead of the
system ones, which breaks system binaries, e.g.::

    tesseract: /tmp/_MEI…/libssl.so.3: version `OPENSSL_3.2.0' not found

The bootloader keeps the user's original value in ``LD_LIBRARY_PATH_ORIG``.
Restoring it in ``os.environ`` is safe for the running process: the dynamic
linker reads ``LD_LIBRARY_PATH`` once at start-up, so only children see it.
"""

from __future__ import annotations

import logging
import os
import sys
from collections.abc import MutableMapping

logger = logging.getLogger(__name__)

_VARS = ("LD_LIBRARY_PATH",)


def restore_system_library_path(
    env: MutableMapping[str, str] | None = None,
    *,
    frozen: bool | None = None,
) -> bool:
    """Undo the bootloader's library-path override for child processes.

    Returns True when ``env`` was changed. No-op outside a frozen build.
    """
    if frozen is None:
        frozen = bool(getattr(sys, "frozen", False))
    if not frozen:
        return False
    env = os.environ if env is None else env
    changed = False
    for var in _VARS:
        orig = env.get(f"{var}_ORIG")
        if orig is not None:
            if env.get(var) != orig:
                env[var] = orig
                changed = True
        elif var in env:
            # The user had no value of their own: drop the bundle's.
            del env[var]
            changed = True
    if changed:
        logger.debug("Restored system %s for child processes", ", ".join(_VARS))
    return changed
