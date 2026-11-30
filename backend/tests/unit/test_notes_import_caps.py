"""Notes import size caps — spooled uploads + per-member zip guard.

``POST /api/v1/notes/import/file`` and ``/import/markdown`` used to
``await file.read()`` the whole upload into RAM before any size check ran;
the zip path also expanded members with no per-member bound. These tests pin
the entries-import contract: spool behind ``MAX_IMPORT_SIZE_BYTES`` (413 on
overflow) and refuse decompression-bomb members (413).
"""

from __future__ import annotations

import io
import json
import zipfile

import pytest
from httpx import AsyncClient

from app.core.config import settings
from app.services import notes_export_service
from app.core.exceptions import MediaSizeError


def _notes_json(payload_size: int) -> bytes:
    return json.dumps(
        {"app": "lifelogr", "kind": "notes", "notes": [{"title": "t", "body": "x" * payload_size}]}
    ).encode()


class TestTotalSizeCap:
    async def test_oversize_json_import_rejected_with_413(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch
    ):
        monkeypatch.setattr(settings, "MAX_IMPORT_SIZE_BYTES", 1024)
        r = await client.post(
            "/api/v1/notes/import/file",
            files={"file": ("notes.json", _notes_json(4096), "application/json")},
        )
        assert r.status_code == 413
        assert "limit" in r.json()["detail"]

    async def test_oversize_single_markdown_rejected_with_413(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch
    ):
        monkeypatch.setattr(settings, "MAX_IMPORT_SIZE_BYTES", 1024)
        r = await client.post(
            "/api/v1/notes/import/markdown",
            files={"file": ("note.md", b"---\ntitle: T\n---\n\n" + b"x" * 4096, "text/markdown")},
        )
        assert r.status_code == 413
        assert "limit" in r.json()["detail"]

    async def test_oversize_zip_upload_rejected_with_413(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch
    ):
        monkeypatch.setattr(settings, "MAX_IMPORT_SIZE_BYTES", 1024)
        buf = io.BytesIO()
        # STORED (not deflated) so the archive really is bigger than the cap —
        # a deflated run of "x" would shrink below it.
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as zf:
            zf.writestr("notes/big.md", "x" * 4096)
        r = await client.post(
            "/api/v1/notes/import/file",
            files={"file": ("notes.zip", buf.getvalue(), "application/zip")},
        )
        assert r.status_code == 413
        assert "limit" in r.json()["detail"]

    async def test_small_import_still_works(self, client: AsyncClient):
        """Control: the spooled path must not break the ordinary import."""
        r = await client.post(
            "/api/v1/notes/import/markdown",
            files={"file": ("note.md", b"---\ntitle: Kept\n---\n\nhello note", "text/markdown")},
        )
        assert r.status_code == 200, r.text
        assert r.json()["imported"] == 1
        assert r.json()["note_id"] is not None


class TestZipMemberCap:
    async def test_oversize_zip_member_rejected_with_413(self, client: AsyncClient):
        """A member whose declared uncompressed size is over the cap → 413.

        Mirrors the entries importer's ``_read_member`` test: the cap is
        monkeypatched down so a ~200 KB member counts as a bomb.
        """
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("notes/ok.md", "---\ntitle: Fine\n---\n\nbody")
            zf.writestr("notes/huge.md", "x" * (200 * 1024))

        monkey_target = notes_export_service
        original = monkey_target._MAX_IMPORT_MEMBER_BYTES
        monkey_target._MAX_IMPORT_MEMBER_BYTES = 1024
        try:
            r = await client.post(
                "/api/v1/notes/import/file",
                files={"file": ("vault.zip", buf.getvalue(), "application/zip")},
            )
        finally:
            monkey_target._MAX_IMPORT_MEMBER_BYTES = original
        assert r.status_code == 413
        assert "Archive member" in r.json()["detail"]

    async def test_parse_markdown_zip_raises_domain_error(self):
        """Service level: the guard raises MediaSizeError (not an HTTP error)."""
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("notes/huge.md", "x" * (200 * 1024))

        original = notes_export_service._MAX_IMPORT_MEMBER_BYTES
        notes_export_service._MAX_IMPORT_MEMBER_BYTES = 1024
        try:
            with pytest.raises(MediaSizeError, match="Archive member"):
                notes_export_service.NotesExportService(db=None).parse_markdown_zip(  # type: ignore[arg-type]
                    buf.getvalue()
                )
        finally:
            notes_export_service._MAX_IMPORT_MEMBER_BYTES = original
