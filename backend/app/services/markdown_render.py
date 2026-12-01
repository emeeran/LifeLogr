"""Shared Markdown→HTML renderer for the export services.

Built on first use (``markdown_it`` stays out of the boot import graph; only
export paths need it) and shared afterwards — a ``MarkdownIt`` instance holds
only its rule configuration, so one instance serves every render.
"""

from __future__ import annotations

from functools import cache
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from markdown_it import MarkdownIt


@cache
def safe_markdown() -> MarkdownIt:
    """Return the shared renderer with raw HTML disabled.

    Raw HTML in entry/note bodies must NEVER pass through into an export
    document: MarkdownIt's default preset renders ``<script>`` verbatim, which
    turns a stored XSS payload into an executable script in every exported HTML
    file. ``html: False`` escapes it.
    """
    from markdown_it import MarkdownIt

    return MarkdownIt("default", {"html": False})
