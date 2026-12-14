"""Media attachment route handlers."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
)
from fastapi.responses import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.schemas.media import (
    MediaFromPath,
    MediaResponse,
    MediaTimelineItem,
    MediaTimelineResponse,
)
from app.services.media_service import (
    run_image_job,
    MediaService,
    media_file_response,
    spool_upload,
    thumb_response,
    thumb_size,
)
from app.services.ocr_service import (
    OcrLanguageUnavailable,
    TesseractMissingError,
    ocr_image_bytes,
)

router = APIRouter(prefix="/api/v1/media", tags=["media"])
logger = logging.getLogger(__name__)


@router.post("", response_model=MediaResponse, status_code=201)
async def upload_media(
    entry_id: int = Form(...),
    caption: str | None = Form(None),
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Upload a media file and attach it to an entry."""
    svc = MediaService(db)
    # Spool to disk with incremental size enforcement instead of materialising
    # the whole body in RAM before the 25 MB check runs.
    spool, _size = await spool_upload(file, settings.MAX_MEDIA_SIZE_BYTES)
    try:
        return await svc.upload_file(
            entry_id,
            file.filename or "upload",
            file.content_type or "application/octet-stream",
            spool,
            caption,
        )
    finally:
        spool.unlink(missing_ok=True)


# ── Batch upload & listing ─────────────────────────────────────────────────────


@router.post("/from-path", response_model=MediaResponse, status_code=201)
async def upload_media_from_path(data: MediaFromPath, db: AsyncSession = Depends(get_db)) -> Any:
    """Import a local file by absolute path as entry media.

    Used by the Tauri native drag-drop handler in the journal editor, which
    receives a file path (WebKitGTK doesn't deliver HTML5 file drops).
    Sandboxed by the shared import allowlist (see
    ``media_service.validate_import_path``): user space + temp only, sensitive
    locations denied.
    """
    svc = MediaService(db)
    return await svc.upload_from_path(data.entry_id, data.path, data.caption)


@router.post("/batch", response_model=list[MediaResponse], status_code=201)
async def batch_upload(
    entry_id: int = Form(...),
    # Bounded list: an unbounded ``files`` list would let one request queue an
    # arbitrary number of spool + encode jobs (and hold every spool open).
    files: list[UploadFile] = File(..., max_length=50),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Upload multiple media files and attach them to an entry."""
    svc = MediaService(db)
    results = []
    for f in files:
        spool, _size = await spool_upload(f, settings.MAX_MEDIA_SIZE_BYTES)
        try:
            media = await svc.upload_file(
                entry_id,
                f.filename or "upload",
                f.content_type or "application/octet-stream",
                spool,
            )
        finally:
            spool.unlink(missing_ok=True)
        results.append(media)
    return results


@router.get("/all", response_model=MediaTimelineResponse)
async def list_all_media(
    # Bounds matter: SQLite reads ``LIMIT -1`` as "all rows", so an unbounded
    # limit silently turns the timeline into a full-table dump; media_type is
    # constrained to the categories ``MediaService._classify_media`` emits.
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    media_type: str | None = Query(None, pattern="^(image|video|audio|document)$"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """List all media across entries, grouped-ready with entry context."""
    svc = MediaService(db)
    results, total = await svc.list_all(offset=offset, limit=limit, media_type=media_type)
    timeline_items = [
        MediaTimelineItem(
            id=m.id,
            entry_id=m.entry_id,
            filename=m.filename,
            media_type=m.media_type,
            file_size=m.file_size,
            caption=m.caption,
            created_at=m.created_at,
            entry_date=entry_date,
            entry_title=entry_title,
        )
        for m, entry_date, entry_title in results
    ]
    return MediaTimelineResponse(items=timeline_items, total=total)


@router.get("/entry/{entry_id}", response_model=list[MediaResponse])
async def list_entry_media(entry_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """List all media attachments for an entry."""
    svc = MediaService(db)
    return await svc.list_for_entry(entry_id)


# ── Single media operations (parametrized paths last) ──────────────────────────


@router.get("/{media_id}", response_model=MediaResponse)
async def get_media(media_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """Get media metadata."""
    svc = MediaService(db)
    return await svc.get(media_id)


@router.post("/{media_id}/ocr")
async def ocr_media(
    media_id: int,
    lang: str = "eng",
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Extract text from an image attachment via OCR (tesseract/pytesseract).

    ``lang`` selects the Tesseract language (e.g. ``eng``, ``jpn``); it mirrors
    the Settings → Appearance → "OCR language" picker.
    """
    svc = MediaService(db)
    media = await svc.get(media_id)
    if not (media.media_type == "image" or media.media_type.startswith("image/")):
        raise HTTPException(status_code=400, detail="OCR is only available for images.")

    try:
        file_data, _content_type, _filename = await svc.get_file(media.id)
    except ValueError:
        raise HTTPException(
            status_code=409,
            detail="Attachment cannot be decrypted with this installation's key",
        ) from None
    try:
        # Two OCR jobs at a time at most — each decodes a full bitmap (and
        # tesseract keeps its own copy) before the text comes back.
        text = await run_image_job(ocr_image_bytes, file_data, lang)
    except ValueError as exc:
        # Unsupported language code (not in the whitelist).
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OcrLanguageUnavailable as exc:
        # Tesseract is installed but the language's data pack is not.
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except ImportError as exc:
        raise HTTPException(status_code=501, detail=f"OCR unavailable: {exc}") from exc
    except TesseractMissingError as exc:
        raise HTTPException(
            status_code=500,
            detail="OCR failed — the `tesseract` binary isn't installed. "
            "Run System Setup (Settings → Features) or: sudo apt install tesseract-ocr",
        ) from exc
    except RuntimeError as exc:
        # Tesseract ran but failed for another reason — show its own message.
        logger.error("OCR failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=f"OCR failed: {exc}") from exc
    except Exception as exc:
        # Most common cause: the `tesseract` system binary isn't installed.
        logger.error("OCR failed: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail="OCR failed — is the `tesseract` binary installed? "
            "Run System Setup (Settings → Features) or: sudo apt install tesseract-ocr",
        ) from exc
    return {"text": text.strip()}


async def _media_by_uuid(db: AsyncSession, media_uuid: str) -> tuple[str, int, int | None]:
    """Resolve a sync uuid to ("entry", media_id, None) or ("note", id, note_id)."""
    from sqlalchemy import select

    from app.models.media import Media
    from app.models.note_media import NoteMedia

    key = media_uuid.lower()
    entry_media = (await db.execute(select(Media.id).where(Media.uuid == key))).scalar_one_or_none()
    if entry_media is not None:
        return "entry", int(entry_media), None
    row = (
        await db.execute(select(NoteMedia.id, NoteMedia.note_id).where(NoteMedia.uuid == key))
    ).first()
    if row is not None:
        return "note", int(row[0]), int(row[1])
    raise HTTPException(status_code=404, detail="Media not found")


@router.get("/u/{media_uuid}/file")
async def download_media_by_uuid(
    media_uuid: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Serve entry or note media by its sync uuid.

    Photos taken on the phone are embedded as ``/api/v1/media/u/<uuid>/file``
    because the phone can't know the desktop's integer id when it writes the
    body; the uuid is the identity both devices share.
    """
    kind, media_id, note_id = await _media_by_uuid(db, media_uuid)
    if kind == "entry":
        return await download_media(media_id, request, db)
    from app.services.note_media_service import NoteMediaService

    assert note_id is not None  # "note" rows always carry their note id
    path, content_type, filename = await NoteMediaService(db).get_file_path(media_id, note_id)
    storage_path = path.relative_to(settings.MEDIA_DIR).as_posix()
    return await media_file_response(
        path, storage_path, content_type, filename, request.headers.get("range")
    )


@router.get("/u/{media_uuid}/thumb")
async def media_thumb_by_uuid(
    media_uuid: str,
    request: Request,
    size: int | None = Query(None, alias="max"),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Thumbnail by sync uuid, for entry and note media alike.

    Note media used to be served as the full file here (it had no thumbnail
    cache), so note previews decoded full-size originals.
    """
    kind, media_id, note_id = await _media_by_uuid(db, media_uuid)
    if kind == "entry":
        return await get_media_thumbnail(media_id, size, db)
    from app.services.note_media_service import NoteMediaService

    assert note_id is not None  # "note" rows always carry their note id
    source, content_type = await NoteMediaService(db).get_thumbnail(
        media_id, note_id, size=thumb_size(size)
    )
    return thumb_response(source, content_type)


@router.get("/{media_id}/file")
async def download_media(
    media_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Stream the raw media file with HTTP range support.

    ``FileResponse`` serves from disk and honours ``Range`` requests, which is
    required for <video>/<audio> playback and seeking. Encrypted attachments
    are decrypted through the chunked reader instead (only the requested
    chunks are touched) — see ``services.media_service.media_file_response``.
    """
    svc = MediaService(db)
    path, content_type, filename = await svc.get_file_path(media_id)
    storage_path = path.relative_to(settings.MEDIA_DIR).as_posix()
    return await media_file_response(
        path, storage_path, content_type, filename, request.headers.get("range")
    )


@router.get("/{media_id}/thumb")
async def get_media_thumbnail(
    media_id: int,
    size: int | None = Query(
        None, alias="max", description="Longest side in px: 640 (default) or 320"
    ),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Serve a cached WebP thumbnail, generated on demand.

    For an image this is a ≤640px WebP (or ≤320px with ``?max=320``, for grid
    tiles). For a video it is a poster frame, so a tile shows a still without
    a ``<video>`` element and without downloading the file; 404 when no frame
    can be extracted (no ffmpeg).

    Grids and timelines request this instead of ``/file`` so the renderer
    decodes small bitmaps rather than full originals. Thumbs of encrypted
    attachments are served as decrypted bytes — their cache on disk is an
    encrypted ``.webp.llm1`` sibling.
    """
    svc = MediaService(db)
    source, content_type = await svc.get_thumbnail(media_id, size=thumb_size(size))
    return thumb_response(source, content_type)


@router.delete("/{media_id}", status_code=204)
async def delete_media(media_id: int, db: AsyncSession = Depends(get_db)) -> None:
    """Delete a media attachment and its file."""
    svc = MediaService(db)
    await svc.delete(media_id)
