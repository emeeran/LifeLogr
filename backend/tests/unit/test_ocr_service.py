"""Unit tests for the shared OCR helper (real tesseract, when available)."""

import shutil

import pytest


def _has_tesseract() -> bool:
    return shutil.which("tesseract") is not None


@pytest.mark.skipif(not _has_tesseract(), reason="tesseract binary not installed")
def test_ocr_image_bytes_reads_rendered_text():
    import io

    from PIL import Image, ImageDraw, ImageFont

    from app.services.ocr_service import ocr_image_bytes

    font = ImageFont.load_default(size=48)
    img = Image.new("RGB", (300, 80), "white")
    ImageDraw.Draw(img).text((12, 14), "CLIP42", fill="black", font=font)
    buf = io.BytesIO()
    img.save(buf, format="PNG")

    text = ocr_image_bytes(buf.getvalue())
    assert "CLIP42" in text.upper()


def test_ocr_image_bytes_rejects_unsupported_language():
    """The whitelist check runs before any tesseract call, so it needs no binary."""
    from app.services.ocr_service import ocr_image_bytes

    with pytest.raises(ValueError):
        ocr_image_bytes(b"\x00", lang="not-a-real-language")


def test_supported_ocr_langs_match_ui_picker():
    """The whitelist must stay in sync with the Settings → Appearance picker's
    language codes; drift here means a UI-selectable language silently 400s."""
    from app.services.ocr_service import SUPPORTED_OCR_LANGS

    assert SUPPORTED_OCR_LANGS == frozenset({"eng", "tam"})


def _png() -> bytes:
    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (10, 10), "white").save(buf, format="PNG")
    return buf.getvalue()


def test_missing_language_pack_is_reported_as_such(monkeypatch):
    import pytesseract

    from app.services.ocr_service import OcrLanguageUnavailable, ocr_image_bytes

    def boom(*_a, **_k):
        raise pytesseract.TesseractError(
            1,
            "Error opening data file /usr/share/tessdata/tam.traineddata\n"
            "Failed loading language 'tam'",
        )

    monkeypatch.setattr(pytesseract, "image_to_string", boom)
    with pytest.raises(OcrLanguageUnavailable, match="'tam' isn't available"):
        ocr_image_bytes(_png(), lang="tam")


def test_other_tesseract_failures_keep_their_real_message(monkeypatch):
    """A crash (e.g. bundled libs breaking the binary in the frozen build) must
    not be misreported as a missing language pack."""
    import pytesseract

    from app.services.ocr_service import OcrLanguageUnavailable, ocr_image_bytes

    def boom(*_a, **_k):
        raise pytesseract.TesseractError(
            127, "tesseract: /tmp/_MEIx/libssl.so.3: version `OPENSSL_3.2.0' not found"
        )

    monkeypatch.setattr(pytesseract, "image_to_string", boom)
    with pytest.raises(RuntimeError, match="OPENSSL_3.2.0") as info:
        ocr_image_bytes(_png(), lang="eng")
    assert not isinstance(info.value, OcrLanguageUnavailable)
