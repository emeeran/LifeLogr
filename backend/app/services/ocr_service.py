"""Tesseract OCR helper shared by the entry-media and note-media routers.

Centralising the pytesseract/PIL call means both OCR endpoints behave
identically and share the same friendly error story: callers translate a
missing optional dependency into HTTP 501 and a missing ``tesseract`` system
binary into HTTP 500 with an install hint.
"""

from __future__ import annotations

import io

# Language codes offered in the frontend Settings → Appearance → "OCR language"
# picker. Only English and Tamil are shipped — both have Tesseract data packs
# installed on the target device. The value arrives over the wire and is passed
# to the tesseract CLI, so we whitelist it: an unknown/garbage code is rejected
# with ValueError rather than handed to the binary.
SUPPORTED_OCR_LANGS: frozenset[str] = frozenset(
    {
        "eng",
        "tam",
    }
)


class OcrLanguageUnavailable(RuntimeError):
    """The requested OCR language's trained data isn't installed for tesseract.

    Distinct from a missing ``tesseract`` binary (:class:`TesseractMissingError`): here
    tesseract runs but can't load the language. Routers map this to HTTP 500
    with a message naming the language and an install hint.
    """


class OcrImageTooLargeError(ValueError):
    """The image has more pixels than OCR will process (``OCR_MAX_PIXELS``).

    A ``ValueError`` like an unsupported language, so every OCR route's
    existing mapping answers with HTTP 400 and this message.
    """


class OcrImageUnreadableError(ValueError):
    """Pillow cannot decode the image (corrupt, truncated or unknown format).

    A ``ValueError`` so routes answer HTTP 400 — the file is the problem, not
    the tesseract install.
    """


class TesseractMissingError(OSError):
    """The ``tesseract`` system binary isn't installed (or not on ``PATH``).

    The only ``OSError`` routes translate into the "install tesseract" hint;
    any other OS-level failure is logged and reported as itself.
    """


class OcrTimeoutError(RuntimeError):
    """Tesseract ran past :data:`OCR_TIMEOUT_SECONDS` and was killed."""


# Tesseract's memory and time grow with pixel count, and a crafted
# huge-dimension image could otherwise consume unbounded memory/CPU. The
# phone-push path applies the same budget (``sync_service._OCR_MAX_PIXELS``).
OCR_MAX_PIXELS = 30_000_000
# Text is legible long before a photo's full resolution: 3000 px keeps a whole
# document page sharp while cutting tesseract's working set for a 12 MP photo.
OCR_MAX_DIMENSION = 3000
# OCR runs inside the shared two-slot image-job limiter
# (``media_service.run_image_job``), so a pathological page must not hold a
# slot — and stall every thumbnail and upload behind it — indefinitely.
# pytesseract kills the child process when this expires. Same budget as the
# phone-push path (``sync_service._OCR_TIMEOUT_SECONDS``).
OCR_TIMEOUT_SECONDS = 60


def ocr_image_bytes(file_data: bytes, lang: str = "eng") -> str:
    """Run Tesseract OCR on raw image bytes and return the recognized text.

    ``lang`` is a tesseract language code (e.g. ``"eng"``, ``"jpn"``); it must
    appear in :data:`SUPPORTED_OCR_LANGS` or a ``ValueError`` is raised.

    Imports are lazy so a missing optional dependency surfaces as
    ``ImportError`` (routers map this to HTTP 501) rather than failing at
    module import time. A missing ``tesseract`` system binary raises
    :class:`TesseractMissingError`, which routers map to a friendly HTTP 500;
    an undecodable image raises :class:`OcrImageUnreadableError` (HTTP 400);
    a run past :data:`OCR_TIMEOUT_SECONDS` raises :class:`OcrTimeoutError`. A present binary but missing language data raises
    :class:`OcrLanguageUnavailable` (also HTTP 500, with a language-specific
    hint).
    """
    if lang not in SUPPORTED_OCR_LANGS:
        raise ValueError(f"Unsupported OCR language: {lang!r}")

    import pytesseract  # type: ignore[import-untyped]
    from PIL import Image

    # Dimension guard before any decode: PIL reads only the header. A JPEG may
    # come in at a reduced scale (draft), so an over-budget photo is still
    # readable rather than refused outright.
    try:
        img = Image.open(io.BytesIO(file_data))
        if img.format in ("JPEG", "MPO"):
            img.draft(
                "RGB",
                (OCR_MAX_DIMENSION, 1) if img.width >= img.height else (1, OCR_MAX_DIMENSION),
            )
        if img.width * img.height > OCR_MAX_PIXELS:
            raise OcrImageTooLargeError(
                f"Image is too large for OCR ({img.width}×{img.height} px; the limit is "
                f"{OCR_MAX_PIXELS // 1_000_000} megapixels)"
            )
        if max(img.size) > OCR_MAX_DIMENSION:
            resampling = getattr(Image, "Resampling", Image)
            img.thumbnail((OCR_MAX_DIMENSION, OCR_MAX_DIMENSION), resampling.LANCZOS)
        # Decode now, inside this guard: otherwise a truncated file fails
        # later in pytesseract's temp-file save with a bare OSError.
        img.load()
    except (OSError, Image.DecompressionBombError) as exc:
        # UnidentifiedImageError and "image file is truncated" are OSErrors —
        # never let them pass for a missing tesseract binary.
        raise OcrImageUnreadableError(f"This image can't be read for OCR: {exc}") from exc

    try:
        return str(pytesseract.image_to_string(img, lang=lang, timeout=OCR_TIMEOUT_SECONDS))
    except pytesseract.TesseractNotFoundError as exc:
        raise TesseractMissingError(str(exc)) from exc
    except pytesseract.TesseractError as exc:
        # Only blame the language pack when tesseract says so; any other
        # failure (crash, bad image, broken libs) surfaces its real message.
        if _is_missing_language(str(exc)):
            raise OcrLanguageUnavailable(
                f"OCR language {lang!r} isn't available. Install its Tesseract "
                f"language data (e.g. tesseract-ocr-{lang.replace('_', '-')}) "
                "and retry."
            ) from exc
        raise RuntimeError(f"Tesseract failed: {_tesseract_detail(exc)}") from exc
    except RuntimeError as exc:
        if "timeout" not in str(exc).lower():
            raise
        raise OcrTimeoutError(
            f"OCR took longer than {OCR_TIMEOUT_SECONDS} seconds and was stopped. "
            "Try cropping the image to the text you need."
        ) from exc


# Tesseract's stderr when a language's traineddata can't be loaded.
_MISSING_LANG_MARKERS = ("Failed loading language", "Error opening data file")


def _is_missing_language(message: str) -> bool:
    return any(m in message for m in _MISSING_LANG_MARKERS)


def _tesseract_detail(exc: Exception) -> str:
    """The useful part of a TesseractError: its stderr text, trimmed."""
    msg = getattr(exc, "message", None) or str(exc)
    msg = " ".join(str(msg).split())
    return msg[:300] or "unknown error"
