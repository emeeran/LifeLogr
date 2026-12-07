"""Tag route handlers."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.tag import Tag
from app.schemas.tag import (
    TagBrief,
    TagCleanupResult,
    TagCreate,
    TagMerge,
    TagResponse,
    TagUpdate,
)
from app.services.tag_service import TagService

router = APIRouter(prefix="/api/v1/tags", tags=["tags"])


async def _to_responses(tags: list[Tag], svc: TagService) -> list[TagResponse]:
    """Build TagResponses for many tags with a constant number of queries.

    The per-tag version ran ``list_tree(tag.id)`` + ``get_entry_count(tag.id)``
    for every tag — 2N+1 queries for a listing. Both lookups are batched here
    (one grouped children query, one GROUP BY count) and assembled in Python;
    the response shape is unchanged.
    """
    children_map = await svc.children_by_parent([t.id for t in tags])
    counts = await svc.entry_counts([t.id for t in tags])
    note_counts = await svc.note_counts([t.id for t in tags])
    return [
        TagResponse(
            id=tag.id,
            name=tag.name,
            parent_id=tag.parent_id,
            children=[TagBrief(id=c.id, name=c.name) for c in children_map.get(tag.id, [])],
            entry_count=counts.get(tag.id, 0),
            note_count=note_counts.get(tag.id, 0),
            is_tracker=tag.is_tracker,
        )
        for tag in tags
    ]


async def _to_response(tag: Tag, svc: TagService) -> Any:
    """Build a TagResponse from a single Tag ORM object."""
    return (await _to_responses([tag], svc))[0]


@router.post("", response_model=TagResponse, status_code=201)
async def create_tag(data: TagCreate, db: AsyncSession = Depends(get_db)) -> Any:
    """Create a new tag."""
    svc = TagService(db)
    return await _to_response(await svc.create(data), svc)


@router.get("", response_model=list[TagResponse])
async def list_tags(
    parent_id: int | None = Query(None),
    flat: bool = Query(False, description="Every tag, nested ones included"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """List root tags, the children of ``parent_id``, or (``flat``) all tags."""
    svc = TagService(db)
    tags = await svc.list_all() if flat else await svc.list_tree(parent_id)
    return await _to_responses(tags, svc)


@router.get("/tree", response_model=list[TagResponse])
async def get_tag_tree(db: AsyncSession = Depends(get_db)) -> Any:
    """Get full tag tree (all root tags with children)."""
    svc = TagService(db)
    tags = await svc.list_tree(None)
    return await _to_responses(tags, svc)


@router.delete("/unused", response_model=TagCleanupResult)
async def delete_unused_tags(db: AsyncSession = Depends(get_db)) -> Any:
    """Delete every tag that no entry or note uses. Declared before
    ``/{tag_id}`` so "unused" never reaches the int path parameter."""
    return TagCleanupResult(deleted=await TagService(db).delete_unused())


@router.get("/{tag_id}", response_model=TagResponse)
async def get_tag(tag_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """Get a single tag with hierarchy info."""
    svc = TagService(db)
    return await _to_response(await svc.get(tag_id), svc)


@router.patch("/{tag_id}", response_model=TagResponse)
async def rename_tag(tag_id: int, data: TagUpdate, db: AsyncSession = Depends(get_db)) -> Any:
    """Rename a tag."""
    svc = TagService(db)
    return await _to_response(await svc.rename(tag_id, data), svc)


@router.post("/{tag_id}/merge", response_model=TagResponse)
async def merge_tag(tag_id: int, data: TagMerge, db: AsyncSession = Depends(get_db)) -> Any:
    """Merge this tag into ``target_id`` and return the surviving tag."""
    svc = TagService(db)
    return await _to_response(await svc.merge(tag_id, data.target_id), svc)


@router.delete("/{tag_id}", status_code=204)
async def delete_tag(tag_id: int, db: AsyncSession = Depends(get_db)) -> None:
    """Delete a tag, unlink it everywhere and drop its `#` from note bodies."""
    svc = TagService(db)
    await svc.delete(tag_id)
