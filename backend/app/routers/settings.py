"""Application settings route handlers."""

from __future__ import annotations

import asyncio
import logging
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import is_loopback_host, settings
from app.core.database import get_db, sync_autocommit_connection
from app.services.settings_service import (
    db_file_size,
    dir_size,
    persist_runtime_settings,
    storage_info,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/settings", tags=["settings"])

# Runtime-settings persistence + storage reporting live in
# ``app.services.settings_service`` (keeps file/DB side effects out of the
# router). Startup loads via ``load_runtime_settings`` (see app.main).


# ── Schemas ──────────────────────────────────────────────────────────────


class AISettings(BaseModel):
    ollama_model: str
    ollama_base_url: str
    ollama_embed_model: str
    enable_embeddings: bool
    enable_tag_suggestions: bool
    enable_sentiment: bool
    enable_summarization: bool
    enable_reflection_prompts: bool
    enable_writer_block_helper: bool


class StorageInfo(BaseModel):
    db_size_bytes: int
    media_count: int
    media_size_bytes: int
    entry_count: int


class WeatherSettings(BaseModel):
    enabled: bool


class WeatherSettingsUpdate(BaseModel):
    enabled: bool | None = None


class MapSettings(BaseModel):
    online_tiles: bool


class MapSettingsUpdate(BaseModel):
    online_tiles: bool | None = None


class SecuritySettings(BaseModel):
    """Security-relevant feature state for the settings UI (read-only)."""

    media_encryption_enabled: bool
    recovery_kit_exported_at: str


class DeviceSyncSettings(BaseModel):
    """State of the LAN device-sync listener (desktop Settings → Sync)."""

    enabled: bool
    running: bool
    starting: bool = False
    host: str
    port: int


class AppSettingsResponse(BaseModel):
    ai: AISettings
    weather: WeatherSettings
    map: MapSettings
    security: SecuritySettings
    device_sync: DeviceSyncSettings
    storage: StorageInfo
    version: str
    app_name: str


class AISettingsUpdate(BaseModel):
    ollama_model: str | None = None
    ollama_base_url: str | None = None
    ollama_embed_model: str | None = None
    enable_embeddings: bool | None = None
    enable_tag_suggestions: bool | None = None
    enable_sentiment: bool | None = None
    enable_summarization: bool | None = None
    enable_reflection_prompts: bool | None = None
    enable_writer_block_helper: bool | None = None


class SettingsUpdateRequest(BaseModel):
    ai: AISettingsUpdate | None = None
    weather: WeatherSettingsUpdate | None = None
    map: MapSettingsUpdate | None = None
    # Explicit consent for pointing Ollama at a non-loopback host. The Ollama
    # URL receives journal entry/note text, so a remote host must be a decision,
    # never a side effect of pasting a URL.
    confirm_remote: bool = False


class StoragePathResponse(BaseModel):
    data_dir: str
    db_path: str
    db_size_bytes: int
    media_size_bytes: int


class StoragePathUpdate(BaseModel):
    data_dir: str


def _get_ai_settings() -> AISettings:
    return AISettings(
        ollama_model=settings.OLLAMA_MODEL,
        ollama_base_url=settings.OLLAMA_BASE_URL,
        ollama_embed_model=settings.OLLAMA_EMBED_MODEL,
        enable_embeddings=settings.AI_ENABLE_EMBEDDINGS,
        enable_tag_suggestions=settings.AI_ENABLE_TAG_SUGGESTIONS,
        enable_sentiment=settings.AI_ENABLE_SENTIMENT,
        enable_summarization=settings.AI_ENABLE_SUMMARIZATION,
        enable_reflection_prompts=settings.AI_ENABLE_REFLECTION_PROMPTS,
        enable_writer_block_helper=settings.AI_ENABLE_WRITER_BLOCK_HELPER,
    )


# ── Endpoints ────────────────────────────────────────────────────────────


@router.get("", response_model=AppSettingsResponse)
async def get_app_settings(db: AsyncSession = Depends(get_db)) -> Any:
    """Return current application settings and storage info."""
    from app.services.sync_listener import sync_status

    info = await storage_info(db)
    return AppSettingsResponse(
        ai=_get_ai_settings(),
        weather=WeatherSettings(enabled=settings.WEATHER_ENABLED),
        map=MapSettings(online_tiles=settings.MAP_ONLINE_TILES),
        security=SecuritySettings(
            media_encryption_enabled=settings.ENCRYPT_MEDIA,
            recovery_kit_exported_at=settings.RECOVERY_KIT_EXPORTED_AT,
        ),
        device_sync=DeviceSyncSettings(**sync_status()),
        storage=StorageInfo(**info),
        version=settings.APP_VERSION,
        app_name=settings.APP_NAME,
    )


@router.put("")
async def update_app_settings(data: SettingsUpdateRequest) -> dict[str, str]:
    """Update mutable runtime settings (AI feature flags, model)."""
    if data.ai:
        # The Ollama URL is user-settable and proxies journal content to an
        # arbitrary host — restrict it to http(s) to block obvious SSRF, and to
        # loopback unless the caller explicitly confirmed a remote host.
        if data.ai.ollama_base_url is not None:
            url = data.ai.ollama_base_url.strip()
            if urlparse(url).scheme.lower() not in ("http", "https"):
                raise HTTPException(status_code=400, detail="Ollama URL must use http or https")
            host = (urlparse(url).hostname or "").lower()
            if not host:
                raise HTTPException(status_code=400, detail="Ollama URL has no host")
            if not is_loopback_host(host) and not data.confirm_remote:
                raise HTTPException(
                    status_code=400,
                    detail="Ollama URL points at a non-loopback host. Every entry and note "
                    "sent to it leaves your machine — pass confirm_remote: true to allow it.",
                )
            data.ai.ollama_base_url = url
        mapping = {
            "ollama_model": "OLLAMA_MODEL",
            "ollama_base_url": "OLLAMA_BASE_URL",
            "ollama_embed_model": "OLLAMA_EMBED_MODEL",
            "enable_embeddings": "AI_ENABLE_EMBEDDINGS",
            "enable_tag_suggestions": "AI_ENABLE_TAG_SUGGESTIONS",
            "enable_sentiment": "AI_ENABLE_SENTIMENT",
            "enable_summarization": "AI_ENABLE_SUMMARIZATION",
            "enable_reflection_prompts": "AI_ENABLE_REFLECTION_PROMPTS",
            "enable_writer_block_helper": "AI_ENABLE_WRITER_BLOCK_HELPER",
        }
        for field, attr in mapping.items():
            val = getattr(data.ai, field, None)
            if val is not None:
                setattr(settings, attr, val)
        persist_runtime_settings()
    if data.weather and data.weather.enabled is not None:
        settings.WEATHER_ENABLED = data.weather.enabled
        persist_runtime_settings()
    if data.map and data.map.online_tiles is not None:
        settings.MAP_ONLINE_TILES = data.map.online_tiles
        persist_runtime_settings()
    return {"status": "ok"}


@router.get("/models")
async def list_ollama_models() -> list[dict[str, Any]]:
    """List installed Ollama models."""
    import httpx

    models: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(f"{settings.OLLAMA_BASE_URL}/api/tags")
            if r.status_code == 200:
                for m in r.json().get("models", []):
                    models.append(
                        {
                            "name": m.get("name", ""),
                            "size": m.get("size", 0),
                        }
                    )
    except Exception:
        logger.warning("Failed to fetch Ollama models", exc_info=True)
    return models


def _vacuum_sync(sync_url: str) -> None:
    """Run ``VACUUM`` on a throwaway AUTOCOMMIT sync connection."""
    with sync_autocommit_connection(sync_url) as conn:
        conn.execute(text("VACUUM"))


@router.post("/vacuum")
async def vacuum_database(db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Run VACUUM to compact the SQLite database and reclaim disk space.

    Runs on its own AUTOCOMMIT connection (see :func:`_vacuum_sync`), executed
    in a worker thread so the multi-hundred-millisecond rewrite doesn't stall
    the event loop.
    """
    before = db_file_size()
    # Same database file the request session serves (the test suite overrides
    # the engine, so deriving from the session — not settings — is what makes
    # this correct everywhere).
    bind = db.get_bind()
    sync_engine: Engine = bind if isinstance(bind, Engine) else bind.engine
    sync_url = str(sync_engine.url.render_as_string(hide_password=False)).replace("+aiosqlite", "")
    await asyncio.to_thread(_vacuum_sync, sync_url)
    after = db_file_size()
    return {"status": "ok", "reclaimed_bytes": max(0, before - after)}


@router.post("/encrypt-media")
async def encrypt_media_migration(
    dry_run: bool = Query(True, description="Report what would change without writing (default)."),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Encrypt existing attachments of encrypted entries/notes (SEC-MEDIA-5).

    Dry run by default — counts and bytes only. Apply is resumable (already
    encrypted files are skipped), atomic per file, and never deletes the only
    copy: a failed file stays on disk and is named in ``errors``. Also purges
    plaintext thumbnails that predate the encrypted thumb cache — the UI asks
    for a second click before anything is written.
    """
    from app.core.exceptions import ValidationError
    from app.services.media_migration import encrypt_pending_attachments

    if not settings.ENCRYPT_MEDIA:
        raise ValidationError("Media encryption is disabled — set ENCRYPT_MEDIA to enable it")
    report = await encrypt_pending_attachments(db, dry_run=dry_run)
    return report


# ── Recovery kit (SEC-KEYS) ──────────────────────────────────────────────


class RecoveryKitExportRequest(BaseModel):
    # Optional: a user-chosen passphrase wraps the key; without one, a 24-char
    # recovery code is generated and returned in the response for printing.
    passphrase: str | None = Field(default=None, max_length=256)


class RecoveryKitImportRequest(BaseModel):
    kit: dict[str, Any]
    passphrase: str = Field(max_length=256)
    # Required when a *different* non-default key is already active.
    confirm_replace: bool = False


@router.post("/recovery-kit/export")
async def export_recovery_kit(
    data: RecoveryKitExportRequest,
) -> dict[str, Any]:
    """Wrap the current SECRET_KEY into a downloadable recovery kit.

    The response carries the kit document (save it as
    ``lifelogr-recovery.json``) and, when no passphrase was given, the
    one-time recovery code that opens it. The key itself is never returned.
    """
    from app.core.exceptions import ValidationError
    from app.services.recovery_kit import RecoveryKitError, export_kit

    try:
        return export_kit(data.passphrase)
    except RecoveryKitError as exc:
        raise ValidationError(str(exc)) from None


@router.post("/recovery-kit/import")
async def import_recovery_kit(
    data: RecoveryKitImportRequest,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Restore a SECRET_KEY from a recovery kit.

    Unwraps with the passphrase (or recovery code — same KDF), verifies the
    key against this installation's stored credential and media before
    persisting, then installs it live. ``confirm_replace`` must be set when a
    different non-default key is already active.
    """
    from app.core.exceptions import ValidationError
    from app.services.recovery_kit import RecoveryKitError, import_kit

    try:
        return await import_kit(db, data.kit, data.passphrase, confirm_replace=data.confirm_replace)
    except RecoveryKitError as exc:
        raise ValidationError(str(exc)) from None


@router.get("/storage-path", response_model=StoragePathResponse)
async def get_storage_path() -> Any:
    """Return the active data directory and disk usage."""
    return StoragePathResponse(
        data_dir=str(settings.DATA_DIR),
        db_path=str(settings.db_path),
        db_size_bytes=db_file_size(),
        media_size_bytes=dir_size(settings.MEDIA_DIR),
    )


@router.post("/storage-path")
async def update_storage_path(
    data: StoragePathUpdate, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Relocate the data directory to *data_dir* (hot-move, no restart).

    Copies DB + media + secrets, swaps the live engine, and persists the choice
    so it survives restart. Raises 400 on an invalid target or insufficient
    space. The old directory is left intact.
    """
    from app.services.storage_service import relocate_storage

    try:
        result = await relocate_storage(data.data_dir, session=db)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"status": "ok", **result}


@router.get("/device-sync")
async def get_device_sync() -> dict[str, Any]:
    """Report the device-sync LAN listener state (Settings → Devices).

    ``listener_running`` reports what actually happened: a bind failure
    (port taken, no LAN address) leaves the flag on but the listener dead —
    the panel surfaces that instead of pretending sync is reachable.
    """
    from app.services.sync_listener import listener_running, listener_starting

    # starting before running — see SyncListener.status.
    starting = listener_starting()
    running = listener_running()
    return {
        "enabled": settings.ALLOW_DEVICE_SYNC,
        "listener_running": running,
        "starting": starting,
        "detail": _device_sync_detail(settings.ALLOW_DEVICE_SYNC, running, starting=starting),
    }


def _device_sync_detail(enabled: bool, running: bool, *, starting: bool = False) -> str:
    if running:
        return "Sync listener is running."
    if enabled and starting:
        return "Sync listener is still starting."
    if enabled:
        return "The listener is ENABLED but not running — check the logs (LAN address/port bind failure)."
    return "Sync listener is off."


@router.put("/device-sync")
async def set_device_sync(data: dict[str, Any]) -> dict[str, Any]:
    """Toggle the device-sync LAN listener (D4, default off).

    The change applies immediately and is persisted to the runtime settings
    file, so the listener comes back up on the next launch.
    """
    from app.services.sync_listener import (
        ensure_sync_listener,
        sync_status,
        wait_listener_settled,
    )

    settings.ALLOW_DEVICE_SYNC = bool(data.get("enabled"))
    ensure_sync_listener()
    persisted = persist_runtime_settings()
    # start() only launches the server thread; report the bind outcome, not
    # the instant before it. A start slower than the wait reads as
    # "still starting", never as a bind failure.
    await wait_listener_settled()
    status = sync_status()
    starting = status.get("starting", False)
    # One response serves both settings surfaces: the newer Sync tab reads
    # running/host/port, the older Devices panel reads listener_running/detail.
    return {
        **status,
        "persisted": persisted,
        "starting": starting,
        "listener_running": status["running"],
        "detail": _device_sync_detail(status["enabled"], status["running"], starting=starting),
    }
