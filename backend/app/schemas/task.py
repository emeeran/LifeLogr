"""Pydantic schemas for hierarchical tasks."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

TaskStatus = Literal["todo", "in_progress", "done"]
TaskPriority = Literal["low", "normal", "high", "highest"]
LinkedEntityType = Literal["entry", "note"]


class TaskCreate(BaseModel):
    """Create a task. ``parent_id`` nests it under an existing task."""

    title: str = Field(max_length=255)
    notes: str | None = Field(default=None, max_length=100_000)
    status: TaskStatus = "todo"
    priority: TaskPriority = "normal"
    start_date: datetime | None = None
    due_date: datetime | None = None
    progress: int | None = Field(default=None, ge=0, le=100)
    parent_id: int | None = None
    linked_entity_type: LinkedEntityType | None = None
    linked_entity_id: int | None = None

    @model_validator(mode="after")
    def _validate_shape(self) -> TaskCreate:
        if (self.linked_entity_type is None) != (self.linked_entity_id is None):
            raise ValueError("linked_entity_type and linked_entity_id must be set together")
        return self


class TaskUpdate(BaseModel):
    """Update a task.

    ``parent_id`` accepts an explicit ``null`` to promote the task to a root.
    Status transitions manage ``completed_at`` — clients never send it.
    """

    title: str | None = Field(default=None, max_length=255)
    notes: str | None = Field(default=None, max_length=100_000)
    status: TaskStatus | None = None
    priority: TaskPriority | None = None
    start_date: datetime | None = None
    due_date: datetime | None = None
    progress: int | None = Field(default=None, ge=0, le=100)
    parent_id: int | None = None
    linked_entity_type: LinkedEntityType | None = None
    linked_entity_id: int | None = None

    @model_validator(mode="after")
    def _validate_shape(self) -> TaskUpdate:
        if (self.linked_entity_type is None) != (self.linked_entity_id is None):
            raise ValueError("linked_entity_type and linked_entity_id must be set together")
        return self


class TaskResponse(BaseModel):
    """A stored task row (tree assembly happens client-side)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    uuid: str | None
    title: str
    notes: str | None
    status: TaskStatus
    priority: TaskPriority
    start_date: datetime | None
    due_date: datetime | None
    completed_at: datetime | None
    progress: int | None
    parent_id: int | None
    position: float
    linked_entity_type: LinkedEntityType | None
    linked_entity_id: int | None
    is_deleted: bool
    deleted_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class TaskReorderItem(BaseModel):
    """One row of a drag-drop result: new parent + fractional position."""

    id: int
    parent_id: int | None
    position: float = Field(ge=0)


class TaskReorder(BaseModel):
    """Batch reorder/reparent — the client sends the full dragged view."""

    items: list[TaskReorderItem] = Field(min_length=1)
