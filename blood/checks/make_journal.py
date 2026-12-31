"""Makes a small journal with the real Python app (run with backend/.venv, from backend/).

Usage: make_journal.py OUT_DIR. Leaves OUT_DIR/data (a data folder) and OUT_DIR/backup.tar.gz."""
import asyncio, os, sys, tarfile

sys.path.insert(0, os.getcwd())

out = sys.argv[1]
data = os.path.join(out, "data")
os.makedirs(os.path.join(data, "media", "images"))
os.environ.update(LIFELOGR_DATA_DIR=data, DATA_DIR=data, APP_ENV="test")
from sqlalchemy import text  # noqa: E402
from app.core import database as db  # noqa: E402
from app.core.archive import add_backup_members  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.services.encryption_service import EncryptionService  # noqa: E402

assert str(settings.DATA_DIR).startswith(out), settings.DATA_DIR
JPG = b"\xff\xd8\xff\xe0" + b"picture" * 200


async def main():
    await db.init_db()
    async with db.async_session() as s:
        async def run(q, **a):
            return (await s.execute(text(q), a)).lastrowid
        tag = await run("INSERT INTO tags (name,is_tracker,uuid) VALUES ('சென்னை',0,'t1')")
        kid = await run("INSERT INTO tags (name,is_tracker,uuid,parent_id) VALUES ('beach',0,'t2',:p)", p=tag)
        day = "INSERT INTO entries (entry_date,title,body,mood,is_deleted,is_encrypted,uuid,created_at,updated_at) VALUES (:d,:t,:b,:m,:x,0,:u,'2025-01-02 03:04:05','2025-01-02 03:04:05')"
        a = await run(day, d="2025-12-31", t="முதல் நாள்", b="கடல் walk", m="calm", x=0, u="e1")
        await run(day, d="2025-12-30", t="Binned", b="old", m=None, x=1, u="e2")
        c = await run(day, d="2024-12-31", t="Private", b="locked words", m="sad", x=0, u="e3")
        await run("INSERT INTO entry_tags (entry_id,tag_id,tracking_value) VALUES (:e,:t,'7')", e=a, t=kid)
        await run("INSERT INTO entry_prompts (entry_id,prompt_text,uuid) VALUES (:e,'Why?','p1')", e=a)
        await run("INSERT INTO entry_sentiments (entry_id,primary_emotion,intensity,valence,uuid) VALUES (:e,'joy',7,0.5,'m1')", e=a)
        await run("INSERT INTO entry_events (entry_id,kind,content,uuid) VALUES (:e,'weather','31°C','v1')", e=a)
        media = "INSERT INTO media (entry_id,filename,media_type,file_size,storage_path,is_inline,uuid) VALUES (:e,:n,'image',:z,:p,0,:u)"
        await run(media, e=a, n="கடல்.jpg", z=len(JPG), p="images/one.jpg", u="f1")
        await run(media, e=a, n="lost.jpg", z=9, p="images/lost.jpg", u="f2")
        await run(media, e=a, n="evil.jpg", z=9, p="../lifelogr.db", u="f3")
        top = await run("INSERT INTO note_folders (name,sort_order,is_deleted,uuid) VALUES ('Work',0,0,'n1')")
        sub = await run("INSERT INTO note_folders (name,sort_order,is_deleted,uuid,parent_id) VALUES ('Tea',0,0,'n2',:p)", p=top)
        note = await run("INSERT INTO notes (sort_order,title,body,is_pinned,is_encrypted,is_deleted,folder_id,uuid) VALUES (0,'Plan','#beach list',1,0,0,:f,'o1')", f=sub)
        await run("INSERT INTO notes (sort_order,title,body,is_pinned,is_encrypted,is_deleted,parent_note_id,uuid) VALUES (0,'Child','x',0,0,0,:p,'o2')", p=note)
        await run("INSERT INTO note_pages (note_id,title,body,sort_order,uuid) VALUES (:n,'P1','page text',0,'g1')", n=note)
        await run("INSERT INTO note_tags (note_id,tag_id) VALUES (:n,:t)", n=note, t=kid)
        await s.commit()
        await EncryptionService(s).encrypt_entry(c, "மழை-42")
    with open(os.path.join(data, "media", "images", "one.jpg"), "wb") as f:
        f.write(JPG)
    with tarfile.open(os.path.join(out, "backup.tar.gz"), "w:gz") as tar:
        add_backup_members(tar, os.path.join(data, "lifelogr.db"), os.path.join(data, "media"))


asyncio.run(main())
