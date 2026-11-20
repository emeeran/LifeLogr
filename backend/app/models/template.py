
"""ORM model for entry templates."""

from __future__ import annotations

from uuid import uuid4

from sqlalchemy import Boolean, DateTime, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class Template(Base):
    __tablename__ = "templates"

    id: Mapped[int] = mapped_column(primary_key=True)
    # Mobile-sync identity (docs/plans/sync-protocol.md §2): 32-hex, set on
    # insert; NULL allowed on legacy rows until the migration backfills.
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: __import__("uuid").uuid4().hex, unique=True, nullable=True
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    body: Mapped[str] = mapped_column(String, nullable=False)
    is_builtin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[str] = mapped_column(DateTime, server_default=func.now(), nullable=False)
    updated_at: Mapped[str] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now(), nullable=False
    )
