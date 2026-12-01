"""Import/recording file I/O off the event loop (T18 regression).

Three paths moved from inline blocking calls to ``asyncio.to_thread``:

* ``attach_imported_media``'s per-file ``write_bytes`` (import attachment write),
* ``entry_media_hashes``'s per-file ``read_bytes`` (dedup fingerprint read),
* the recordings upload route's read of the spooled temp file.

Behaviour must be byte-for-byte identical — these tests pin the visible
outcomes (file on disk, row in DB, digest of the stored bytes, recording row).
"""

import hashlib
from datetime import date

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.entry import Entry
from app.models.media import Media
from app.models.recording import VoiceRecording
from app.services.entry_import_service import attach_imported_media, entry_media_hashes

_PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"0" * 64
_OGG_BYTES = b"OggS" + b"\x00" * 64


async def _seed_entry(db_session: AsyncSession) -> Entry:
    entry = Entry(entry_date=date.today(), title="t", body="b")
    db_session.add(entry)
    await db_session.commit()
    await db_session.refresh(entry)
    return entry


class TestImportedMediaWrite:
    async def test_attach_imported_media_writes_file_and_row(
        self, db_session: AsyncSession
    ) -> None:
        entry = await _seed_entry(db_session)

        ref_map = await attach_imported_media(
            db_session,
            entry,
            [{"filename": "pic.png", "media_type": "image", "data": _PNG_BYTES, "ref": 5}],
        )

        assert list(ref_map.keys()) == [5]
        row = (await db_session.execute(select(Media).where(Media.id == ref_map[5]))).scalar_one()
        stored = settings.MEDIA_DIR / row.storage_path
        assert stored.is_file(), "the attachment must land on disk (as before)"
        assert stored.read_bytes() == _PNG_BYTES
        assert row.file_size == len(_PNG_BYTES)


class TestDedupHashRead:
    async def test_entry_media_hashes_reads_the_stored_bytes(
        self, db_session: AsyncSession
    ) -> None:
        entry = await _seed_entry(db_session)
        await attach_imported_media(
            db_session, entry, [{"filename": "pic.png", "media_type": "image", "data": _PNG_BYTES}]
        )

        digests = await entry_media_hashes(db_session, entry.id)

        assert digests == {hashlib.sha256(_PNG_BYTES).hexdigest(): 1}

    async def test_missing_file_is_reported_not_raised(self, db_session: AsyncSession) -> None:
        """A vanished file counts as absent (OSError is logged, not raised)."""
        entry = await _seed_entry(db_session)
        await attach_imported_media(
            db_session, entry, [{"filename": "pic.png", "media_type": "image", "data": _PNG_BYTES}]
        )
        row = (
            (await db_session.execute(select(Media).where(Media.entry_id == entry.id)))
            .scalars()
            .one()
        )
        (settings.MEDIA_DIR / row.storage_path).unlink()

        digests = await entry_media_hashes(db_session, entry.id)

        assert digests == {}


class TestRecordingUploadRoute:
    async def test_upload_of_spooled_file_creates_recording(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        entry = await _seed_entry(db_session)

        r = await client.post(
            "/api/v1/recordings",
            data={"entry_id": str(entry.id)},
            files={"file": ("note.ogg", _OGG_BYTES, "audio/ogg")},
        )

        assert r.status_code == 201, r.text
        recording = (
            (
                await db_session.execute(
                    select(VoiceRecording).where(VoiceRecording.entry_id == entry.id)
                )
            )
            .scalars()
            .one()
        )
        media = (
            (await db_session.execute(select(Media).where(Media.id == recording.media_id)))
            .scalars()
            .one()
        )
        assert (settings.MEDIA_DIR / media.storage_path).read_bytes() == _OGG_BYTES

    async def test_empty_recording_is_rejected(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        entry = await _seed_entry(db_session)

        r = await client.post(
            "/api/v1/recordings",
            data={"entry_id": str(entry.id)},
            files={"file": ("note.ogg", b"", "audio/ogg")},
        )

        assert r.status_code == 400
        assert "empty" in r.json()["detail"].lower()
