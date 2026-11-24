"""Task route handlers — CRUD, reorder/reparent, subtree restore."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.schemas.task import TaskCreate, TaskReorder, TaskResponse, TaskUpdate
from app.services.task_service import TaskService

router = APIRouter(prefix="/api/v1/tasks", tags=["tasks"])


@router.post("", response_model=TaskResponse, status_code=status.HTTP_201_CREATED)
async def create_task(data: TaskCreate, db: AsyncSession = Depends(get_db)) -> Any:
    """Create a task, optionally nested under ``parent_id``."""
    return await TaskService(db).create(data)


@router.get("", response_model=list[TaskResponse])
async def list_tasks(
    task_status: str | None = Query(default=None, alias="status"),
    include_done: bool = Query(default=True),
    include_deleted: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """All tasks (flat, client builds the tree); optional stage/status filters."""
    return await TaskService(db).list_tasks(
        status=task_status, include_done=include_done, include_deleted=include_deleted
    )


@router.post("/reorder", response_model=dict)
async def reorder_tasks(data: TaskReorder, db: AsyncSession = Depends(get_db)) -> Any:
    """Apply a drag-drop batch (new parents + fractional positions)."""
    applied = await TaskService(db).reorder(data)
    return {"reordered": applied}


@router.get("/{task_id}", response_model=TaskResponse)
async def get_task(task_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """Fetch one task, including soft-deleted rows (trash needs them)."""
    return await TaskService(db).get(task_id)


@router.patch("/{task_id}", response_model=TaskResponse)
async def update_task(task_id: int, data: TaskUpdate, db: AsyncSession = Depends(get_db)) -> Any:
    """Update a task; status transitions manage ``completed_at``."""
    return await TaskService(db).update(task_id, data)


@router.delete("/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_task(task_id: int, db: AsyncSession = Depends(get_db)) -> None:
    """Soft delete the task and its subtree — restorable via POST /{id}/restore."""
    await TaskService(db).delete(task_id)


@router.post("/{task_id}/restore", response_model=TaskResponse)
async def restore_task(task_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """Restore a soft-deleted task subtree."""
    return await TaskService(db).restore(task_id)
