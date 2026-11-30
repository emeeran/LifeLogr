"""Recovery-kit async/threading behaviour (T18 regression).

* ``_unwrap`` is now a coroutine: the scrypt KDF (N=2^15) runs via
  ``asyncio.to_thread`` so a kit import can't pin the event loop.
* ``_probe_media`` bounds how many media rows it stats/probes and warns when
  the cap truncates the scan, instead of walking every row synchronously.
"""

import logging

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.note import Note
from app.models.note_media import NoteMedia
from app.services import recovery_kit


class TestUnwrapOffEventLoop:
    async def test_roundtrip_returns_the_wrapped_key(self):
        from app.core.config import settings

        out = recovery_kit.export_kit("correct horse battery staple")
        assert await recovery_kit._unwrap(out["kit"], "correct horse battery staple") == (
            settings.SECRET_KEY
        )

    async def test_wrong_passphrase_raises_recovery_kit_error(self):
        out = recovery_kit.export_kit("correct horse battery staple")
        with pytest.raises(recovery_kit.RecoveryKitError):
            await recovery_kit._unwrap(out["kit"], "not the passphrase")

    async def test_damaged_kit_raises_recovery_kit_error(self):
        out = recovery_kit.export_kit("correct horse battery staple")
        kit = dict(out["kit"])
        kit["ciphertext"] = "!!!not-base64!!!"
        with pytest.raises(recovery_kit.RecoveryKitError):
            await recovery_kit._unwrap(kit, "correct horse battery staple")


class TestProbeMediaRowCap:
    async def test_scan_is_capped_with_a_warning(self, db_session: AsyncSession, monkeypatch, caplog):
        monkeypatch.setattr(recovery_kit, "_PROBE_MEDIA_ROW_CAP", 2)
        note = Note(title="probed", body="b")
        db_session.add(note)
        await db_session.commit()
        db_session.add_all(
            NoteMedia(
                note_id=note.id,
                filename=f"missing-{i}.png",
                media_type="image",
                file_size=1,
                storage_path=f"notes/missing-{i}.png",  # deliberately absent on disk
            )
            for i in range(5)
        )
        await db_session.commit()

        with caplog.at_level(logging.WARNING):
            verdict = await recovery_kit._probe_media(db_session, "some-candidate-key")

        # No encrypted blob among the probed rows → skipped, never a failure.
        assert verdict == "skipped"
        assert any("capped at 2 of 5" in rec.message for rec in caplog.records)

    async def test_probe_media_row_treats_plain_and_missing_files_as_none(
        self, tmp_path
    ):
        plain = tmp_path / "plain.png"
        plain.write_bytes(b"plainbytes")
        assert recovery_kit._probe_media_row(plain, "notes/plain.png", "k") is None
        assert (
            recovery_kit._probe_media_row(tmp_path / "absent.png", "notes/absent.png", "k")
            is None
        )

    async def test_probe_media_short_circuits_on_verdict(
        self, db_session: AsyncSession, monkeypatch
    ):
        """The scan stops at the first row that yields a verdict (bounded work)."""
        import app.services.recovery_kit as rk

        probed: list[str] = []

        def fake_row(path, storage_path, candidate):
            probed.append(storage_path)
            return "failed"

        monkeypatch.setattr(rk, "_probe_media_row", fake_row)

        note = Note(title="n", body="b")
        db_session.add(note)
        await db_session.commit()
        db_session.add_all(
            NoteMedia(
                note_id=note.id,
                filename=f"f{i}.png",
                media_type="image",
                file_size=1,
                storage_path=f"notes/f{i}.png",
            )
            for i in range(3)
        )
        await db_session.commit()

        verdict = await recovery_kit._probe_media(db_session, "k")

        assert verdict == "failed"
        assert len(probed) == 1, "the first verdict ends the scan"
