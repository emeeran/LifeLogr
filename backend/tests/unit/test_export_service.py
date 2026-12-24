"""Integration tests for export — HTML and Markdown export."""

from httpx import AsyncClient


class TestExportHTML:
    async def test_export_html(self, client: AsyncClient):
        await client.post(
            "/api/v1/entries", json={"entry_date": "2026-05-01", "body": "**Bold** text"}
        )
        r = await client.get("/api/v1/export/html")
        assert r.status_code == 200
        assert "Bold" in r.text


NOTE_TEXT = "Attachments of this encrypted entry are omitted from exports."


async def _encrypted_entry(client: AsyncClient) -> dict:
    r = await client.post(
        "/api/v1/entries", json={"entry_date": "2026-06-01", "body": "Secret diary"}
    )
    assert r.status_code == 201
    entry = r.json()
    r = await client.post(
        f"/api/v1/entries/{entry['id']}/encryption/encrypt",
        json={"passphrase": "mypass"},
    )
    assert r.status_code == 200
    assert r.json()["is_encrypted"] is True
    return entry


def _pdf_text_content(raw: bytes) -> str:
    """Concatenate all FlateDecode content streams so text is greppable."""
    import re as _re
    import zlib

    chunks: list[str] = []
    for m in _re.finditer(rb"stream\r?\n(.*?)endstream", raw, _re.DOTALL):
        data = m.group(1)
        try:
            data = zlib.decompress(data)
        except zlib.error:
            pass  # already uncompressed
        chunks.append(data.decode("latin-1", "replace"))
    return "\n".join(chunks)


class TestExportEncryptedEntryNote:
    """SEC-MEDIA-7 follow-up: HTML/PDF exports surface the omission note inline,
    mirroring the Markdown frontmatter ``attachments_note``."""

    async def test_html_export_note(self, client: AsyncClient):
        await _encrypted_entry(client)
        await client.post(
            "/api/v1/entries", json={"entry_date": "2026-06-03", "body": "Open diary"}
        )
        r = await client.get("/api/v1/export/html")
        assert r.status_code == 200
        # Note present on the encrypted entry (marked-up class), absent on the plain one
        assert r.text.count(NOTE_TEXT) == 1
        assert 'class="encrypted-note"' in r.text

    async def test_html_zip_export_note(self, client: AsyncClient):
        import io
        import zipfile

        await _encrypted_entry(client)
        r = await client.get("/api/v1/entries/export/html-zip")
        assert r.status_code == 200
        zip_file = zipfile.ZipFile(io.BytesIO(r.content))
        page = zip_file.read("website/index.html").decode("utf-8")
        assert NOTE_TEXT in page
        assert 'class="encrypted-note"' in page

    async def test_pdf_export_note(self, client: AsyncClient):
        await _encrypted_entry(client)
        await client.post(
            "/api/v1/entries", json={"entry_date": "2026-06-04", "body": "Open diary"}
        )
        r = await client.get("/api/v1/export/pdf")
        assert r.status_code == 200
        text = _pdf_text_content(r.content)
        assert text.count(NOTE_TEXT) == 1
