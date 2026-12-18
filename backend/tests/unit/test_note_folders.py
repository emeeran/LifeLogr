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
