"""Cached WebP thumbnails for the media timeline.

The timeline grid loads ~50 images per page; serving full originals there
decoded gigabytes in WebKit and OOM-killed the machine (2026-10-27). ``/thumb``
must return a small WebP, cache it under ``thumbs/``, reuse the cache, and 404
for anything that is neither an image nor a video. ``?max=320`` is the small
variant grids ask for, and a video's thumbnail is a poster frame (ffmpeg).
"""

import shutil
from pathlib import Path

import pytest
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import select

from app.core.config import settings
from app.models.note_media import NoteMedia


def _png_bytes(size: int = 64) -> bytes:
    """A real PNG — the hand-made 1×1 stub trips exif_transpose in Pillow."""
    import io

    buf = io.BytesIO()
    Image.new("RGB", (size, size), (30, 120, 200)).save(buf, format="PNG")
    return buf.getvalue()


async def _upload(client: AsyncClient, payload: bytes, filename: str, content_type: str) -> dict:
    r = await client.post("/api/v1/entries", json={"entry_date": "2026-05-01", "body": "x"})
    assert r.status_code == 201
    entry_id = r.json()["id"]
    r = await client.post(
        "/api/v1/media",
        data={"entry_id": str(entry_id)},
        files={"file": (filename, payload, content_type)},
    )
    assert r.status_code == 201
    return r.json()


class TestThumbnails:
    async def test_thumb_served_and_cached(self, client: AsyncClient):
        # MEDIA_DIR persists across tests in this process — compare, don't count.
        before = set(Path(settings.MEDIA_DIR, "thumbs").glob("*.webp"))
        media = await _upload(client, _png_bytes(), "pic.png", "image/png")
        r = await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("image/webp")
        assert len(set(Path(settings.MEDIA_DIR, "thumbs").glob("*.webp")) - before) == 1
        # Second request serves the cached file, not a fresh render.
        assert (await client.get(f"/api/v1/media/{media['id']}/thumb")).status_code == 200
        assert len(set(Path(settings.MEDIA_DIR, "thumbs").glob("*.webp")) - before) == 1

    async def test_corrupt_image_falls_back_to_original(self, client: AsyncClient):
        """A bad file must degrade to the original, never 500 the grid."""
        # MEDIA_DIR persists across tests in this process — compare, don't count.
        before = set(Path(settings.MEDIA_DIR, "thumbs").glob("*.webp"))
        media = await _upload(client, b"\x89PNG\r\n\x1a\nnot-really", "broken.png", "image/png")
        r = await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("image/")
        assert set(Path(settings.MEDIA_DIR, "thumbs").glob("*.webp")) == before

    async def test_non_image_404s(self, client: AsyncClient):
        media = await _upload(client, b"hello", "note.txt", "text/plain")
        r = await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert r.status_code == 404

    async def test_delete_removes_cached_thumb(self, client: AsyncClient):
        # MEDIA_DIR persists across tests in this process — compare, don't count.
        before = set(Path(settings.MEDIA_DIR, "thumbs").glob("*.webp"))
        media = await _upload(client, _png_bytes(), "pic.png", "image/png")
        await client.get(f"/api/v1/media/{media['id']}/thumb")
        await client.delete(f"/api/v1/media/{media['id']}")
        assert set(Path(settings.MEDIA_DIR, "thumbs").glob("*.webp")) == before


def _thumb_files() -> set[Path]:
    """Every cached thumbnail, all sizes and both cache flavours."""
    return set(Path(settings.MEDIA_DIR, "thumbs").glob("*"))


def _max_side(webp: bytes) -> int:
    import io

    with Image.open(io.BytesIO(webp)) as im:
        return max(im.size)


def _mp4_bytes() -> bytes:
    """A one-second red clip: the smallest real video ffmpeg can make."""
    import subprocess
    import tempfile

    with tempfile.NamedTemporaryFile(suffix=".mp4") as clip:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=64x48:d=1",
                "-pix_fmt",
                "yuv420p",
                "-y",
                clip.name,
            ],
            check=True,
            timeout=60,
            capture_output=True,
        )
        return Path(clip.name).read_bytes()


class TestThumbVariantsAndPosters:
    async def test_small_variant_is_cached_and_sized(self, client: AsyncClient):
        before = _thumb_files()
        media = await _upload(client, _png_bytes(512), "big.png", "image/png")
        small = await client.get(f"/api/v1/media/{media['id']}/thumb?max=320")
        assert small.status_code == 200
        assert small.headers["content-type"].startswith("image/webp")
        assert _max_side(small.content) == 320
        default = await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert _max_side(default.content) == 512
        assert len(_thumb_files() - before) == 2
        # Both sizes are served from the cache on later requests.
        await client.get(f"/api/v1/media/{media['id']}/thumb?max=320")
        await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert len(_thumb_files() - before) == 2

    async def test_unknown_size_is_rejected(self, client: AsyncClient):
        media = await _upload(client, _png_bytes(), "pic.png", "image/png")
        r = await client.get(f"/api/v1/media/{media['id']}/thumb?max=123")
        assert r.status_code == 400
        assert "123" in r.json()["detail"]

    async def test_delete_removes_small_variant(self, client: AsyncClient):
        before = _thumb_files()
        media = await _upload(client, _png_bytes(512), "big.png", "image/png")
        await client.get(f"/api/v1/media/{media['id']}/thumb?max=320")
        await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert len(_thumb_files() - before) == 2
        await client.delete(f"/api/v1/media/{media['id']}")
        assert _thumb_files() == before

    @pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")
    async def test_video_poster_is_served_and_cached(self, client: AsyncClient):
        before = _thumb_files()
        media = await _upload(client, _mp4_bytes(), "clip.mp4", "video/mp4")
        poster = await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert poster.status_code == 200
        assert poster.headers["content-type"].startswith("image/webp")
        assert _max_side(poster.content) <= 640
        small = await client.get(f"/api/v1/media/{media['id']}/thumb?max=320")
        assert small.status_code == 200
        assert _max_side(small.content) <= 320
        assert len(_thumb_files() - before) == 2
        await client.delete(f"/api/v1/media/{media['id']}")
        assert _thumb_files() == before

    async def test_video_without_ffmpeg_is_404(self, client: AsyncClient, monkeypatch):
        """No poster (ffmpeg missing) must 404, not stream the video to an <img>."""
        import app.services.media_service as media_service

        monkeypatch.setattr(media_service.shutil, "which", lambda _name: None)
        media = await _upload(client, b"not a real video", "clip.mp4", "video/mp4")
        r = await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert r.status_code == 404


class TestNoteMediaThumbnails:
    """Note previews used to load ``/file``: note media now has the same cache."""

    async def _note_with_image(self, client: AsyncClient) -> tuple[int, dict]:
        r = await client.post("/api/v1/notes", json={"title": "Thumb note", "body": "![pic](x)"})
        assert r.status_code == 201
        note_id = r.json()["id"]
        r = await client.post(
            f"/api/v1/notes/{note_id}/media",
            files={"file": ("pic.png", _png_bytes(512), "image/png")},
        )
        assert r.status_code == 201
        return note_id, r.json()

    async def test_note_image_thumbnail_by_route_and_uuid(self, client: AsyncClient, db_session):
        before = _thumb_files()
        note_id, media = await self._note_with_image(client)
        route = f"/api/v1/notes/{note_id}/media/{media['id']}/thumb"
        r = await client.get(route)
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("image/webp")
        assert _max_side(r.content) == 512
        small = await client.get(f"{route}?max=320")
        assert _max_side(small.content) == 320

        # The uuid form bodies embed on the phone resolves to the same cache.
        import secrets

        media_uuid = secrets.token_hex(16)
        row = (
            await db_session.execute(select(NoteMedia).where(NoteMedia.id == media["id"]))
        ).scalar_one()
        row.uuid = media_uuid
        await db_session.commit()
        by_uuid = await client.get(f"/api/v1/media/u/{media_uuid}/thumb")
        assert by_uuid.status_code == 200
        assert _max_side(by_uuid.content) == 512
        assert len(_thumb_files() - before) == 2

        await client.delete(f"/api/v1/notes/{note_id}/media/{media['id']}")
        assert _thumb_files() == before

    async def test_note_document_thumbnail_is_404(self, client: AsyncClient):
        r = await client.post("/api/v1/notes", json={"title": "Doc note", "body": "x"})
        note_id = r.json()["id"]
        r = await client.post(
            f"/api/v1/notes/{note_id}/media", files={"file": ("note.txt", b"hello", "text/plain")}
        )
        assert r.status_code == 201
        media_id = r.json()["id"]
        r = await client.get(f"/api/v1/notes/{note_id}/media/{media_id}/thumb")
        assert r.status_code == 404


def _animated_gif() -> bytes:
    import io

    buf = io.BytesIO()
    frames = [Image.new("RGB", (64, 64), c) for c in ((255, 0, 0), (0, 0, 255))]
    frames[0].save(buf, format="GIF", save_all=True, append_images=frames[1:], duration=100, loop=0)
    return buf.getvalue()


class TestAnimatedImages:
    """A WebP thumbnail keeps one frame: animated images are served as-is."""

    async def test_entry_gif_thumb_is_the_original(self, client: AsyncClient):
        before = _thumb_files()
        gif = _animated_gif()
        media = await _upload(client, gif, "anim.gif", "image/gif")
        r = await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("image/gif")
        with Image.open(__import__("io").BytesIO(r.content)) as im:
            assert getattr(im, "is_animated", False)
        assert _thumb_files() == before, "no frozen WebP may be cached"

    async def test_note_gif_thumb_is_the_original(self, client: AsyncClient):
        r = await client.post("/api/v1/notes", json={"title": "Gif note", "body": "x"})
        note_id = r.json()["id"]
        r = await client.post(
            f"/api/v1/notes/{note_id}/media",
            files={"file": ("anim.gif", _animated_gif(), "image/gif")},
        )
        assert r.status_code == 201
        r = await client.get(f"/api/v1/notes/{note_id}/media/{r.json()['id']}/thumb")
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("image/gif")

    async def test_still_gif_is_still_thumbnailed(self, client: AsyncClient):
        import io

        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (0, 200, 0)).save(buf, format="GIF")
        media = await _upload(client, buf.getvalue(), "still.gif", "image/gif")
        r = await client.get(f"/api/v1/media/{media['id']}/thumb")
        assert r.headers["content-type"].startswith("image/webp")


class TestThumbSecurityHeaders:
    async def test_note_thumb_route_carries_media_security_headers(self, client: AsyncClient):
        r = await client.post("/api/v1/notes", json={"title": "Hdr note", "body": "x"})
        note_id = r.json()["id"]
        r = await client.post(
            f"/api/v1/notes/{note_id}/media",
            files={"file": ("pic.png", _png_bytes(), "image/png")},
        )
        r = await client.get(f"/api/v1/notes/{note_id}/media/{r.json()['id']}/thumb")
        assert r.status_code == 200
        assert r.headers["x-content-type-options"] == "nosniff"
        assert r.headers["content-security-policy"] == "sandbox"
