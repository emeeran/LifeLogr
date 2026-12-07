"""Desktop webcam: backend-side capture for the editors' "Take photo".

See ``services/camera_service.py`` for why capture runs here rather than in
the webview. POSTs take FormData (CORS "simple" requests), matching the
recordings routes: WebKitGTK mishandles the loopback preflight a JSON POST
would trigger.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Form, HTTPException, Query
from fastapi.responses import Response, StreamingResponse

from app.services.camera_service import CameraError, camera, list_devices

router = APIRouter(prefix="/api/v1/camera", tags=["camera"])

_NO_STORE = {"Cache-Control": "no-store"}


def _unavailable(e: CameraError) -> HTTPException:
    return HTTPException(status_code=503, detail=str(e))


@router.get("/devices")
async def devices() -> list[dict[str, str]]:
    """Webcams this computer exposes (V4L2 capture nodes)."""
    return [{"id": d.id, "name": d.name} for d in list_devices()]


@router.post("/start")
async def start(device: str | None = Form(None)) -> dict[str, Any]:
    """Open a webcam (the first one unless ``device`` is given).

    Returns the session token the stream/snapshot URLs need.
    """
    try:
        session = await camera.start(device)
    except CameraError as e:
        raise _unavailable(e) from e
    return {
        "token": session.token,
        "device": {"id": session.device.id, "name": session.device.name},
        "devices": [{"id": d.id, "name": d.name} for d in list_devices()],
    }


@router.get("/stream")
async def stream(token: str = Query(...)) -> StreamingResponse:
    """Live MJPEG preview (``<img src>`` renders multipart/x-mixed-replace)."""
    try:
        session = camera.require(token)
    except CameraError as e:
        raise _unavailable(e) from e
    return StreamingResponse(
        camera.stream(session),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers=_NO_STORE,
    )


@router.get("/snapshot")
async def snapshot(token: str = Query(...)) -> Response:
    """The newest frame as a JPEG: the photo the user takes."""
    try:
        session = camera.require(token)
        frame = await session.wait_frame(after=session.frame_seq - 1, timeout=3)
    except CameraError as e:
        raise _unavailable(e) from e
    return Response(content=frame, media_type="image/jpeg", headers=_NO_STORE)


@router.post("/stop")
async def stop() -> dict[str, bool]:
    """Release the webcam (the light goes off)."""
    await camera.stop()
    return {"ok": True}
