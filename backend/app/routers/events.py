"""Event route handlers — CRUD, range fetch with recurrence expansion, restore."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Body, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.schemas.event import EventCreate, EventOccurrence, EventResponse, EventUpdate
from app.services.event_service import EventService

router = APIRouter(prefix="/api/v1/events", tags=["events"])


@router.post("", response_model=EventResponse, status_code=status.HTTP_201_CREATED)
async def create_event(data: EventCreate, db: AsyncSession = Depends(get_db)) -> Any:
    """Create a calendar event (one-shot or recurring)."""
    return await EventService(db).create(data)


@router.get("", response_model=list[EventOccurrence])
async def list_event_occurrences(
    frm: datetime = Query(alias="from"),
    to: datetime = Query(),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """All occurrences starting within [from, to) — recurring events materialised."""
    return await EventService(db).list_occurrences(frm, to)


@router.get("/trash", response_model=list[EventResponse])
async def list_deleted_events(db: AsyncSession = Depends(get_db)) -> Any:
    """Soft-deleted events (restorable trash), newest deletion first."""
    return await EventService(db).list_deleted()


@router.post("/import.ics", response_model=dict)
async def import_ics(
    content: str = Body(..., media_type="text/plain"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Import events from ICS (iCalendar) text; returns counts + warnings."""
    return await EventService(db).import_ics(content)


@router.get("/export.ics", response_class=Response)
async def export_ics(db: AsyncSession = Depends(get_db)) -> Response:
    """Download every non-deleted event as an ICS calendar file."""
    ics = await EventService(db).export_ics()
    return Response(
        content=ics,
        media_type="text/calendar",
        headers={"Content-Disposition": 'attachment; filename="lifelogr-events.ics"'},
    )


@router.get("/{event_id}", response_model=EventResponse)
async def get_event(event_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """Fetch one event, including soft-deleted rows (trash needs them)."""
    return await EventService(db).get(event_id)


@router.patch("/{event_id}", response_model=EventResponse)
async def update_event(event_id: int, data: EventUpdate, db: AsyncSession = Depends(get_db)) -> Any:
    """Update an event; recurrence fields accept explicit null to clear."""
    return await EventService(db).update(event_id, data)


@router.delete("/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_event(event_id: int, db: AsyncSession = Depends(get_db)) -> None:
    """Soft delete — restorable via POST /{id}/restore until trash sweep."""
    await EventService(db).delete(event_id)


@router.post("/{event_id}/restore", response_model=EventResponse)
async def restore_event(event_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """Restore a soft-deleted event."""
    return await EventService(db).restore(event_id)
