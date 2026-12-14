"""Business logic for note-scoped media attachments.

Reuses the entry ``MediaService`` validation policy (allowed MIME prefixes,
blocked magic-number signatures) and its image-compression/content-type
helpers so the security and WebP behaviour is identical to entry media.
Files are stored under ``MEDIA_DIR/notes/``.
"""

import asyncio
import logging
import shutil
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import MediaSizeError, NotFoundError
from app.models.note import Note
from app.models.note_media import NoteMedia
from app.services import media_crypto
from app.services.note_service import get_note_or_raise
from app.services.media_service import (
    unlink_media_file,
    _ALLOWED_MIME_PREFIXES,
    _CONVERTIBLE_IMAGE_TYPES,
    _DISALLOWED_EXTENSIONS,
    _DISALLOWED_MIME_TYPES,
    _THUMB_MAX_DIMENSION,
    MediaService,
    check_signature,
    ensure_within_media_cap,
    read_head,
    run_image_job,
    validate_import_path,
)

logger = logging.getLogger(__name__)


# Extension → MIME mapping for path-based imports (Tauri native drag-drop gives
# a path, not a browser MIME type). Unknown extensions are rejected by upload().
_EXT_TO_MIME = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
    "webp": "image/webp",
    "bmp": "image/bmp",
    "tiff": "image/tiff",
    "tif": "image/tiff",
    "csv": "text/csv",
    "pdf": "application/pdf",
    "mp4": "video/mp4",
    "webm": "video/webm",
    "mov": "video/quicktime",
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "ogg": "audio/ogg",
    "txt": "text/plain",
}


class NoteMediaService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    @staticmethod
    def _require_allowed_type(content_type: str) -> None:
        normalised = content_type.lower().split(";", 1)[0].strip()
        if normalised in _DISALLOWED_MIME_TYPES:
            raise MediaSizeError(f"File type '{content_type}' not allowed")
        if not any(normalised.startswith(prefix) for prefix in _ALLOWED_MIME_PREFIXES):
            raise MediaSizeError(f"File type '{content_type}' not allowed")

    @staticmethod
    def _safe_filename(filename: str) -> str:
        safe_name = Path(filename).name
        if safe_name != filename or ".." in filename or "/" in filename:
            raise MediaSizeError("Invalid filename")
        if Path(safe_name).suffix.lower() in _DISALLOWED_EXTENSIONS:
            raise MediaSizeError(f"File type '{Path(safe_name).suffix}' not allowed")
        return safe_name

    async def _create_media(
        self,
        note_id: int,
        safe_name: str,
        media_type: str,
        file_size: int,
        rel_path: str,
        caption: str | None,
        sync_uuid: str | None = None,
    ) -> NoteMedia:
        media = NoteMedia(
            note_id=note_id,
            filename=safe_name,
            media_type=media_type,
            file_size=file_size,
            storage_path=rel_path,
            caption=caption,
        )
        # A phone push pins the row's sync identity, so the photo embedded on
        # the phone as /api/v1/media/u/<uuid>/file resolves here too.
        if sync_uuid:
            media.uuid = sync_uuid
        self.db.add(media)
        await self.db.commit()
        await self.db.refresh(media)
        return media

    async def upload(
        self,
        note_id: int,
        filename: str,
        content_type: str,
        file_data: bytes,
        caption: str | None = None,
        sync_uuid: str | None = None,
    ) -> NoteMedia:
        """Store file on disk under MEDIA_DIR/notes/ and create a NoteMedia record."""
        ensure_within_media_cap(len(file_data))
        self._require_allowed_type(content_type)
        safe_name = self._safe_filename(filename)
        check_signature(file_data, filename)

        note = await self._require_note(note_id)

        media_type = MediaService._classify_media(content_type)

        final_data = file_data
        final_ext = Path(safe_name).suffix or ".bin"
        if content_type in _CONVERTIBLE_IMAGE_TYPES:
            # PIL decode/resize/WebP-encode is CPU-bound — off the event loop.
            final_data, converted = await run_image_job(MediaService._compress_to_webp, file_data)
            if converted:
                final_ext = ".webp"

        stored_name = f"{uuid.uuid4()}{final_ext}"
        rel_path = f"notes/{stored_name}"
        full_path = settings.MEDIA_DIR / "notes" / stored_name
        await asyncio.to_thread(full_path.parent.mkdir, parents=True, exist_ok=True)
        file_size = len(final_data)
        if note.is_encrypted and settings.ENCRYPT_MEDIA:
            final_data = await asyncio.to_thread(media_crypto.encrypt_media, final_data, rel_path)
            file_size = len(final_data)
        await asyncio.to_thread(full_path.write_bytes, final_data)

        return await self._create_media(
            note_id, safe_name, media_type, file_size, rel_path, caption, sync_uuid
        )

    async def upload_file(
        self,
        note_id: int,
        filename: str,
        content_type: str,
        src: Path,
        caption: str | None = None,
        size: int | None = None,
    ) -> NoteMedia:
        """Store an already-spooled upload under MEDIA_DIR/notes/.

        Streaming counterpart of :meth:`upload`: the router hands over the temp
        file it spooled with :func:`media_service.spool_upload`, so an oversized
        payload is rejected without ever being held in memory.
        """
        if size is None:
            size = (await asyncio.to_thread(src.stat)).st_size
        ensure_within_media_cap(size)
        self._require_allowed_type(content_type)
        safe_name = self._safe_filename(filename)
        check_signature(await asyncio.to_thread(read_head, src), filename)

        note = await self._require_note(note_id)

        media_type = MediaService._classify_media(content_type)
        final_ext = Path(safe_name).suffix or ".bin"

        final_data: bytes | None = None
        if content_type in _CONVERTIBLE_IMAGE_TYPES:
            data = await asyncio.to_thread(src.read_bytes)
            final_data, converted = await run_image_job(MediaService._compress_to_webp, data)
            if converted:
                final_ext = ".webp"

        stored_name = f"{uuid.uuid4()}{final_ext}"
        rel_path = f"notes/{stored_name}"
        full_path = settings.MEDIA_DIR / "notes" / stored_name
        await asyncio.to_thread(full_path.parent.mkdir, parents=True, exist_ok=True)
        encrypt = note.is_encrypted and settings.ENCRYPT_MEDIA
        if encrypt:
            if final_data is None:
                final_data = await asyncio.to_thread(src.read_bytes)
            final_data = await asyncio.to_thread(media_crypto.encrypt_media, final_data, rel_path)
            file_size = len(final_data)
            await asyncio.to_thread(full_path.write_bytes, final_data)
        elif final_data is not None:
            file_size = len(final_data)
            await asyncio.to_thread(full_path.write_bytes, final_data)
        else:
            file_size = size
            await asyncio.to_thread(shutil.move, str(src), str(full_path))

        return await self._create_media(
            note_id, safe_name, media_type, file_size, rel_path, caption
        )

    async def _require_note(self, note_id: int) -> Note:
        return await get_note_or_raise(self.db, note_id)

    async def upload_from_path(
        self, note_id: int, path: str, caption: str | None = None
    ) -> NoteMedia:
        """Read a local file by absolute path and import it as note media.

        Used by the Tauri native drag-drop handler (WebKitGTK doesn't deliver
        HTML5 file drops, so the frontend receives a path, not a File object).

        Sandboxed by the shared :func:`media_service.validate_import_path`
        allowlist — user space (standard folders + visible home folders) and the
        system temp dir, with sensitive locations (the app's own data dir,
        ~/.ssh, ~/.gnupg, ~/.config, any hidden folder under home) denied, so the
        unauthenticated endpoint can't be used to read arbitrary files.
        """
        p = validate_import_path(path)
        ext = p.suffix.lower().lstrip(".")
        content_type = _EXT_TO_MIME.get(ext, "application/octet-stream")
        data = await asyncio.to_thread(p.read_bytes)
        return await self.upload(note_id, p.name, content_type, data, caption)

    async def list_for_note(self, note_id: int) -> list[NoteMedia]:
        result = await self.db.execute(
            select(NoteMedia).where(NoteMedia.note_id == note_id).order_by(NoteMedia.created_at)
        )
        return list(result.scalars().all())

    async def _get_owned(self, media_id: int, note_id: int) -> NoteMedia:
        result = await self.db.execute(
            select(NoteMedia).where(NoteMedia.id == media_id, NoteMedia.note_id == note_id)
        )
        media = result.scalar_one_or_none()
        if not media:
            raise NotFoundError(f"Note media {media_id} not found")
        return media

    async def get_file_path(self, media_id: int, note_id: int) -> tuple[Path, str, str]:
        """Return (disk_path, content_type, filename) for streaming."""
        media = await self._get_owned(media_id, note_id)
        full_path = settings.MEDIA_DIR / media.storage_path
        if not full_path.is_file():
            raise NotFoundError(f"Media file for {media_id} missing on disk")
        content_type = MediaService._content_type_from_ext(media.storage_path, media.media_type)
        if media.storage_path.endswith(".webp"):
            content_type = "image/webp"
        return full_path, content_type, media.filename

    async def read_file_bytes(self, media_id: int, note_id: int) -> bytes:
        """Return the plaintext bytes of an attachment (decrypting when stored encrypted).

        In-memory only — never writes a plaintext temp file (OCR path).
        """
        media = await self._get_owned(media_id, note_id)
        full_path = settings.MEDIA_DIR / media.storage_path
        return await asyncio.to_thread(
            MediaService._read_stored_bytes, full_path, media.storage_path
        )

    async def get_thumbnail(
        self, media_id: int, note_id: int, *, size: int = _THUMB_MAX_DIMENSION
    ) -> tuple[Path | bytes, str]:
        """Cached WebP thumbnail of a note attachment (same cache as entry media).

        Note previews used to embed the full file, so a 2048px photo decoded at
        ~12 MiB in the renderer for a ~300px preview.
        """
        return await MediaService._thumbnail(await self._get_owned(media_id, note_id), size)

    async def delete(self, media_id: int, note_id: int) -> None:
        """Delete a note-media record, then remove its file from disk."""
        media = await self._get_owned(media_id, note_id)
        full_path = settings.MEDIA_DIR / media.storage_path
        thumb_paths = MediaService.all_thumb_paths(media)
        await self.db.delete(media)
        await self.db.commit()
        # Unlink only after the commit (same ordering rule as
        # EntryService.purge).
        unlink_media_file(full_path, context="note media")
        for thumb_path in thumb_paths:
            unlink_media_file(thumb_path, context="note media thumbnail")
