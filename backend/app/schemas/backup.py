"""Pydantic schemas for backup config and snapshots."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# The provider ids ``BackupService._cloud_provider_for`` knows how to build;
# anything else is rejected at validation instead of being stored verbatim and
# failing later on first use.
BackupProvider = Literal["google_drive", "onedrive", "dropbox", "box", "webdav"]


class BackupConfigCreate(BaseModel):
    provider: BackupProvider = Field(
        description="One of: google_drive, onedrive, dropbox, box, webdav "
        "(Synology/NAS presets use webdav)"
    )
    label: str | None = Field(default=None, description="Optional display name for this config")
    credentials: dict[str, str] = Field(description="Provider-specific credential map")
    schedule_cron: str | None = Field(default=None, description="Cron expression for auto-backup")

    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "provider": "webdav",
                "credentials": {
                    "url": "https://dav.example.com",
                    "username": "user",
                    "password": "***",
                },
                "schedule_cron": "0 3 * * *",
            }
        }
    )


class BackupConfigResponse(BaseModel):
    id: int
    provider: str
    label: str | None
    schedule_cron: str | None
    last_sync_at: datetime | None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class BackupSnapshotResponse(BaseModel):
    id: int
    config_id: int
    status: str
    entries_synced: int
    media_synced: int
    started_at: datetime
    completed_at: datetime | None
    error_message: str | None
    backup_filename: str | None

    model_config = ConfigDict(from_attributes=True)


class RestoreRequest(BaseModel):
    config_id: int
