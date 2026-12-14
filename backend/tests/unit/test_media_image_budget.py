"""Big images are decoded at the scale they will be rendered at.

A 24 MP photo used to decode in full (≈ 90 MiB of RGB) for a 640 px thumbnail.
``_open_bounded`` asks Pillow's JPEG decoder for a reduced-scale decode, so the
bitmap is a fraction of that before it is ever resized.
"""

import io

import pytest
from PIL import Image

from app.services.media_service import MediaService, _open_bounded


def _jpeg(size: tuple[int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, (200, 30, 30)).save(buf, format="JPEG", quality=60)
    return buf.getvalue()


@pytest.mark.parametrize(
    ("source", "decoded"),
    [
        ((2048, 1536), (1024, 768)),  # landscape: halved, long side stays ≥ 640
        ((1536, 2048), (768, 1024)),  # portrait: the long side still decides
        ((1024, 768), (1024, 768)),  # already within 2× of the target: untouched
    ],
)
def test_jpeg_decodes_at_reduced_scale(source: tuple[int, int], decoded: tuple[int, int]):
    img = _open_bounded(io.BytesIO(_jpeg(source)), 640)
    img.load()
    assert img.size == decoded


def test_thumbnail_of_a_large_jpeg_keeps_its_size():
    """The reduced decode must not change what the thumbnail looks like in size."""
    import io

    with Image.open(io.BytesIO(MediaService._render_thumbnail_bytes(_jpeg((2048, 1536))))) as thumb:
        assert thumb.format == "WEBP"
        assert thumb.size == (640, 480)


def test_non_jpeg_sources_are_not_scaled_on_open():
    import io

    buf = io.BytesIO()
    Image.new("RGB", (300, 200), (10, 20, 30)).save(buf, format="PNG")
    img = _open_bounded(io.BytesIO(buf.getvalue()), 64)
    assert img.size == (300, 200)  # header only: nothing decoded yet
