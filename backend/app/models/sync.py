"""Mobile-sync models: paired devices + hard-delete tombstones.

`SyncDevice` stores the PAKE-derived verifier (never the pairing code —
docs/plans/sync-protocol.md §1). `SyncTombstone` is populated by SQL triggers
on the hard-delete paths (media, voice_recordings, tags, entry_tags,
note_tags, note_media — the tables with no soft delete) plus explicit writes
in purge endpoints, so phone-side deletions propagate (FR-21).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Index, Integer, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class SyncDevice(Base):
    """A phone paired to this desktop (one phone per desktop, PRD N5)."""

    __tablename__ = "sync_devices"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # PBKDF2-HMAC-SHA256 (600k) of the pairing code, hex — the code itself is
    # never stored (the approved PAKE-fallback pairing model). 32-byte output.
    pairing_verifier: Mapped[str] = mapped_column(String(128), nullable=False)
    pairing_salt: Mapped[str] = mapped_column(String(64), nullable=False)
    paired_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), nullable=False
    )
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Strictly-increasing envelope counter (replay protection, §1).
    last_counter: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    __table_args__ = (Index("ix_sync_devices_revoked", "revoked_at"),)


class SyncTombstone(Base):
    """One hard-delete event, surfaced to the phone's pull cursor."""

    __tablename__ = "sync_tombstones"

    id: Mapped[int] = mapped_column(primary_key=True)
    entity: Mapped[str] = mapped_column(String(50), nullable=False)
    entity_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    uuid: Mapped[str] = mapped_column(String(36), nullable=False)
    deleted_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), nullable=False
    )

    __table_args__ = (
        Index("ix_sync_tombstones_deleted", "deleted_at"),
        UniqueConstraint("entity", "uuid", name="uq_sync_tombstones_entity_uuid"),
    )
