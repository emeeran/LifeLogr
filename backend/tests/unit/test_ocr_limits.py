"""OCR input limits: a pixel budget before any decode, and a working size."""

import io

import pytest

import pytesseract
from PIL import Image

from app.services import ocr_service
from app.services.ocr_service import OcrImageTooLargeError, ocr_image_bytes


def _png(size: int = 64) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (size, size), (255, 255, 255)).save(buf, format="PNG")
    return buf.getvalue()


def test_over_budget_image_is_refused(monkeypatch):
    """A crafted huge-dimension image must be refused before Pillow decodes it."""
    monkeypatch.setattr(ocr_service, "OCR_MAX_PIXELS", 100)
    with pytest.raises(OcrImageTooLargeError, match="too large for OCR"):
        ocr_image_bytes(_png(), lang="eng")


def test_large_image_is_scaled_to_the_working_size(monkeypatch):
    monkeypatch.setattr(ocr_service, "OCR_MAX_DIMENSION", 16)
    seen: dict[str, tuple[int, int]] = {}

    def fake_image_to_string(img: Image.Image, lang: str, **_kwargs: object) -> str:
        seen["size"] = img.size
        return "text"

    monkeypatch.setattr(pytesseract, "image_to_string", fake_image_to_string)
    assert ocr_image_bytes(_png(), lang="eng") == "text"
    assert seen["size"] == (16, 16)


def test_small_image_reaches_tesseract_untouched(monkeypatch):
    seen: dict[str, tuple[int, int]] = {}

    def fake_image_to_string(img: Image.Image, lang: str, **_kwargs: object) -> str:
        seen["size"] = img.size
        return "text"

    monkeypatch.setattr(pytesseract, "image_to_string", fake_image_to_string)
    assert ocr_image_bytes(_png(48), lang="eng") == "text"
    assert seen["size"] == (48, 48)


def test_tesseract_runs_with_a_timeout(monkeypatch):
    """OCR shares the two-slot image-job limiter, so it must never run unbounded."""
    seen: dict[str, object] = {}

    def fake_image_to_string(img: Image.Image, lang: str, **kwargs: object) -> str:
        seen.update(kwargs)
        return "text"

    monkeypatch.setattr(pytesseract, "image_to_string", fake_image_to_string)
    ocr_image_bytes(_png(), lang="eng")
    assert seen["timeout"] == ocr_service.OCR_TIMEOUT_SECONDS > 0


def test_timeout_is_reported_as_such(monkeypatch):
    def slow(*_a: object, **_k: object) -> str:
        raise RuntimeError("Tesseract process timeout")  # what pytesseract raises

    monkeypatch.setattr(pytesseract, "image_to_string", slow)
    with pytest.raises(ocr_service.OcrTimeoutError, match="longer than"):
        ocr_image_bytes(_png(), lang="eng")


@pytest.mark.parametrize(
    "payload",
    [
        b"definitely not an image",  # UnidentifiedImageError
        _png(256)[:200],  # valid header, truncated pixel data
    ],
    ids=["unidentified", "truncated"],
)
def test_undecodable_image_is_not_blamed_on_tesseract(monkeypatch, payload: bytes):
    """Pillow's decode errors are OSErrors — they must not pass for a missing binary."""
    monkeypatch.setattr(pytesseract, "image_to_string", lambda *_a, **_k: "never reached")
    with pytest.raises(ocr_service.OcrImageUnreadableError) as info:
        ocr_image_bytes(payload, lang="eng")
    assert not isinstance(info.value, OSError)


def test_missing_binary_raises_tesseract_missing(monkeypatch):
    def not_found(*_a: object, **_k: object) -> str:
        raise pytesseract.TesseractNotFoundError()

    monkeypatch.setattr(pytesseract, "image_to_string", not_found)
    with pytest.raises(ocr_service.TesseractMissingError):
        ocr_image_bytes(_png(), lang="eng")


class TestOcrRouteErrors:
    """Both OCR routes map each failure to its own status and message."""

    async def _entry_media(self, client, payload: bytes) -> str:
        r = await client.post("/api/v1/entries", json={"entry_date": "2026-05-01", "body": "x"})
        entry_id = r.json()["id"]
        r = await client.post(
            "/api/v1/media",
            data={"entry_id": str(entry_id)},
            files={"file": ("scan.png", payload, "image/png")},
        )
        assert r.status_code == 201
        return f"/api/v1/media/{r.json()['id']}/ocr"

    async def _note_media(self, client, payload: bytes) -> str:
        r = await client.post("/api/v1/notes", json={"title": "OCR note", "body": "x"})
        note_id = r.json()["id"]
        r = await client.post(
            f"/api/v1/notes/{note_id}/media", files={"file": ("scan.png", payload, "image/png")}
        )
        assert r.status_code == 201
        return f"/api/v1/notes/{note_id}/media/{r.json()['id']}/ocr"

    @pytest.mark.parametrize("kind", ["entry", "note"])
    async def test_corrupt_image_is_a_400_not_an_install_hint(self, client, kind: str):
        make = self._entry_media if kind == "entry" else self._note_media
        url = await make(client, _png(256)[:200])
        r = await client.post(url)
        assert r.status_code == 400
        assert "can't be read" in r.json()["detail"]
        assert "isn't installed" not in r.json()["detail"]

    @pytest.mark.parametrize("kind", ["entry", "note"])
    async def test_missing_binary_keeps_the_install_hint(self, client, monkeypatch, kind: str):
        def not_found(*_a: object, **_k: object) -> str:
            raise pytesseract.TesseractNotFoundError()

        monkeypatch.setattr(pytesseract, "image_to_string", not_found)
        make = self._entry_media if kind == "entry" else self._note_media
        r = await client.post(await make(client, _png()))
        assert r.status_code == 500
        assert "isn't installed" in r.json()["detail"]
