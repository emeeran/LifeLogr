"""NoteFolder nesting: sub-folders, re-parenting, and the acyclic guard."""

from __future__ import annotations


from app.schemas.note import NoteFolderCreate, NoteFolderUpdate
from app.services.note_service import NoteService


async def test_create_subfolder_and_list(db_session):
    svc = NoteService(db_session)
    parent = await svc.create_folder(NoteFolderCreate(name="Parent"))
    child = await svc.create_folder(NoteFolderCreate(name="Child", parent_id=parent.id))

    folders = {f.id: f for f, _ in await svc.list_folders()}
    assert folders[child.id].parent_id == parent.id
    assert folders[parent.id].parent_id is None


async def test_reparent_and_clear_parent(db_session):
    svc = NoteService(db_session)
    a = await svc.create_folder(NoteFolderCreate(name="A"))
    b = await svc.create_folder(NoteFolderCreate(name="B"))

    await svc.update_folder(b.id, NoteFolderUpdate(parent_id=a.id))
    folders = {f.id: f for f, _ in await svc.list_folders()}
    assert folders[b.id].parent_id == a.id

    await svc.update_folder(b.id, NoteFolderUpdate(clear_parent=True))
    folders = {f.id: f for f, _ in await svc.list_folders()}
    assert folders[b.id].parent_id is None


async def test_cycle_guard_prevents_moving_into_descendant(db_session):
    svc = NoteService(db_session)
    a = await svc.create_folder(NoteFolderCreate(name="A"))
    b = await svc.create_folder(NoteFolderCreate(name="B", parent_id=a.id))
    c = await svc.create_folder(NoteFolderCreate(name="C", parent_id=b.id))

    # Moving A under C (its own descendant) is refused — A stays at top level.
    await svc.update_folder(a.id, NoteFolderUpdate(parent_id=c.id))
    folders = {f.id: f for f, _ in await svc.list_folders()}
    assert folders[a.id].parent_id is None
    # Self-parent is also refused.
    await svc.update_folder(a.id, NoteFolderUpdate(parent_id=a.id))
    folders = {f.id: f for f, _ in await svc.list_folders()}
    assert folders[a.id].parent_id is None


async def test_deleting_a_notebook_unfiles_its_notes_and_lifts_its_subnotebooks(db_session):
    """Deleting a notebook must not hide what was in it: notes (trashed ones
    too) move to Unfiled, sub-notebooks move up to the deleted one's parent,
    and every moved row's updated_at is bumped for the phone's pull."""
    from datetime import datetime

    from sqlalchemy import select, update

    from app.models.note import Note, NoteFolder
    from app.schemas.note import NoteCreate

    svc = NoteService(db_session)
    root = await svc.create_folder(NoteFolderCreate(name="Root"))
    doomed = await svc.create_folder(NoteFolderCreate(name="Doomed", parent_id=root.id))
    sub = await svc.create_folder(NoteFolderCreate(name="Sub", parent_id=doomed.id))
    kept = await svc.create(NoteCreate(title="kept", folder_id=doomed.id))
    trashed = await svc.create(NoteCreate(title="trashed", folder_id=doomed.id))
    elsewhere = await svc.create(NoteCreate(title="elsewhere", folder_id=root.id))
    await svc.soft_delete(trashed.id)

    old = datetime(2000, 1, 1)
    await db_session.execute(update(Note).values(updated_at=old))
    await db_session.execute(update(NoteFolder).values(updated_at=old))
    await db_session.commit()

    root_id, doomed_id, sub_id = root.id, doomed.id, sub.id
    kept_id, trashed_id, elsewhere_id = kept.id, trashed.id, elsewhere.id
    await svc.soft_delete_folder(doomed_id)
    db_session.expire_all()

    notes = {n.id: n for n in (await db_session.execute(select(Note))).scalars()}
    assert notes[kept_id].folder_id is None
    assert notes[trashed_id].folder_id is None
    assert notes[elsewhere_id].folder_id == root_id
    assert notes[kept_id].updated_at > old
    assert notes[elsewhere_id].updated_at == old

    folders = {f.id: f for f in (await db_session.execute(select(NoteFolder))).scalars()}
    assert folders[sub_id].parent_id == root_id
    assert folders[sub_id].updated_at > old
    assert folders[doomed_id].is_deleted

    live = {f.id for f, _ in await svc.list_folders()}
    assert live == {root_id, sub_id}


async def test_boot_repair_rehomes_contents_of_already_deleted_notebooks(db_session):
    """Libraries hit by the old delete (folder flagged, contents left behind)
    are healed at boot, climbing chains of deleted notebooks; a second run is
    a no-op."""
    from sqlalchemy import select

    from app.core.database import _repair_deleted_notebook_contents
    from app.models.note import Note, NoteFolder

    live_root = NoteFolder(name="Live")
    db_session.add(live_root)
    await db_session.flush()
    gone_a = NoteFolder(name="GoneA", parent_id=live_root.id, is_deleted=True)
    db_session.add(gone_a)
    await db_session.flush()
    gone_b = NoteFolder(name="GoneB", parent_id=gone_a.id, is_deleted=True)
    db_session.add(gone_b)
    await db_session.flush()
    orphan_folder = NoteFolder(name="Orphan", parent_id=gone_b.id)
    db_session.add(orphan_folder)
    stranded = Note(title="stranded", body="", folder_id=gone_b.id)
    fine = Note(title="fine", body="", folder_id=live_root.id)
    db_session.add_all([stranded, fine])
    await db_session.commit()

    stranded_id, fine_id = stranded.id, fine.id
    live_id, orphan_id = live_root.id, orphan_folder.id
    engine = db_session.bind
    for _ in range(2):  # the second pass must change nothing
        async with engine.begin() as conn:
            await _repair_deleted_notebook_contents(conn)

    db_session.expire_all()
    notes = {n.id: n for n in (await db_session.execute(select(Note))).scalars()}
    assert notes[stranded_id].folder_id is None
    assert notes[fine_id].folder_id == live_id
    folder = (
        await db_session.execute(select(NoteFolder).where(NoteFolder.id == orphan_id))
    ).scalar_one()
    assert folder.parent_id == live_id


async def test_boot_repair_climbs_any_depth_and_survives_a_deleted_cycle(db_session):
    """No pass limit: a notebook under 150 deleted ancestors reaches the live
    root, and one under a cycle of deleted notebooks goes to the top level."""
    from sqlalchemy import select, update

    from app.core.database import _repair_deleted_notebook_contents
    from app.models.note import NoteFolder

    root = NoteFolder(name="Root")
    db_session.add(root)
    await db_session.flush()
    parent_id = root.id
    for i in range(150):
        f = NoteFolder(name=f"gone{i}", parent_id=parent_id, is_deleted=True)
        db_session.add(f)
        await db_session.flush()
        parent_id = f.id
    deep = NoteFolder(name="Deep", parent_id=parent_id)
    a = NoteFolder(name="CycA", is_deleted=True)
    b = NoteFolder(name="CycB", is_deleted=True)
    db_session.add_all([deep, a, b])
    await db_session.flush()
    await db_session.execute(update(NoteFolder).where(NoteFolder.id == a.id).values(parent_id=b.id))
    await db_session.execute(update(NoteFolder).where(NoteFolder.id == b.id).values(parent_id=a.id))
    in_cycle = NoteFolder(name="InCycle", parent_id=a.id)
    db_session.add(in_cycle)
    await db_session.commit()
    root_id, deep_id, cyc_id = root.id, deep.id, in_cycle.id

    async with db_session.bind.begin() as conn:
        await _repair_deleted_notebook_contents(conn)

    db_session.expire_all()
    got = {
        f.id: f.parent_id
        for f in (await db_session.execute(select(NoteFolder))).scalars()
        if f.id in (deep_id, cyc_id)
    }
    assert got == {deep_id: root_id, cyc_id: None}


async def test_cannot_file_into_a_deleted_notebook(db_session):
    """A stale client can't re-attach notes or notebooks to a deleted
    notebook after its delete swept them out."""
    import pytest

    from app.core.exceptions import NotFoundError
    from app.schemas.note import NoteCreate, NoteUpdate

    svc = NoteService(db_session)
    gone = await svc.create_folder(NoteFolderCreate(name="Gone"))
    other = await svc.create_folder(NoteFolderCreate(name="Other"))
    note = await svc.create(NoteCreate(title="n"))
    gone_id, other_id, note_id = gone.id, other.id, note.id
    await svc.soft_delete_folder(gone_id)

    with pytest.raises(NotFoundError):
        await svc.create(NoteCreate(title="x", folder_id=gone_id))
    with pytest.raises(NotFoundError):
        await svc.update(note_id, NoteUpdate(folder_id=gone_id))
    with pytest.raises(NotFoundError):
        await svc.create_folder(NoteFolderCreate(name="Kid", parent_id=gone_id))
    with pytest.raises(NotFoundError):
        await svc.update_folder(other_id, NoteFolderUpdate(parent_id=gone_id))


async def test_boot_repair_moves_updated_at_past_a_future_stamp(db_session):
    """A row may carry a stamp ahead of wall time (a sync re-stamp); the
    repair must move it forward, never back, or a phone's pull cursor that
    already saw the row would miss the move."""
    from datetime import datetime

    from sqlalchemy import select

    from app.core.database import _repair_deleted_notebook_contents
    from app.models.note import Note, NoteFolder

    future = datetime(2099, 1, 1)
    gone = NoteFolder(name="Gone", is_deleted=True)
    db_session.add(gone)
    await db_session.flush()
    child = NoteFolder(name="Child", parent_id=gone.id, updated_at=future)
    note = Note(title="n", body="", folder_id=gone.id, updated_at=future)
    db_session.add_all([child, note])
    await db_session.commit()
    child_id, note_id = child.id, note.id

    async with db_session.bind.begin() as conn:
        await _repair_deleted_notebook_contents(conn)

    db_session.expire_all()
    moved_note = (await db_session.execute(select(Note).where(Note.id == note_id))).scalar_one()
    moved_child = (
        await db_session.execute(select(NoteFolder).where(NoteFolder.id == child_id))
    ).scalar_one()
    assert moved_note.folder_id is None and moved_note.updated_at > future
    assert moved_child.parent_id is None and moved_child.updated_at > future
