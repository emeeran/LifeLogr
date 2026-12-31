"""Saves, locking, attached files and import, against journals the real Python app made."""
import os, shutil, sqlite3, subprocess, tarfile, threading
import common
from common import ok

A, N = "/api/v1/entries", "/api/v1/notes"
BACKEND = os.path.join(common.HERE, "..", "..", "backend")
S = common.scratch()
JPG = b"\xff\xd8\xff\xe0" + b"picture" * 200


def python(*args):
    return subprocess.run([os.path.join(BACKEND, ".venv", "bin", "python"), *args], cwd=BACKEND, capture_output=True, text=True)


made = {}
maker = threading.Thread(target=lambda: made.update(r=python(os.path.join(common.HERE, "make_journal.py"), S + "/old")))
maker.start()
p = common.Server(S + "/data")
r = p.r

# Two windows
s, e = r("POST", A, {"entry_date": "2026-12-31", "title": "T", "body": "one"})
v = e["version"]
s, mine = r("PATCH", A + "/1", {"body": "two", "base_version": v})
ok("a save from the current version works", s == 200 and mine["version"] != v, (s, mine))
s, x = r("PATCH", A + "/1", {"title": "stale", "body": "one", "base_version": v})
ok("a save from an old version is refused", s == 412, (s, x))
ok("and changes nothing", r("GET", A + "/1")[1]["body"] == "two")
s, n = r("POST", N, {"title": "n", "body": "a"})
r("PATCH", N + "/1", {"body": "b"})
ok("notes too", r("PATCH", N + "/1", {"body": "c", "base_version": n["version"]})[0] == 412)
s, g = r("POST", N + "/1/pages", {"title": "p", "body": "a"})
r("PATCH", N + "/1/pages/1", {"body": "b"})
ok("pages too", r("PATCH", N + "/1/pages/1", {"body": "c", "base_version": g["version"]})[0] == 412)
# Lost answers
key = "ab" * 16
a = r("POST", A, {"entry_date": "2026-12-31", "body": "first", "key": key})[1]
b = r("POST", A, {"entry_date": "2026-12-31", "body": "first, longer", "key": key})[1]
ok("a repeated create makes one entry with the newer text", a["id"] == b["id"] and b["body"] == "first, longer", (a, b))
ok("a bad key is refused", r("POST", A, {"entry_date": "2026-12-31", "body": "x", "key": "zz"})[0] == 422)
a = r("POST", N, {"body": "first", "key": key})[1]
ok("same for notes", r("POST", N, {"body": "second", "key": key})[1]["id"] == a["id"])
# Settings
ok("settings start with defaults", r("GET", "/api/v1/settings")[1] == {"theme": "dark", "font_size": "14", "week_start": "monday", "sidebar": "open"})
ok("settings keep", r("PATCH", "/api/v1/settings", {"theme": "light"})[1]["theme"] == "light")
ok("an unknown value is refused", r("PATCH", "/api/v1/settings", {"theme": "pink"})[0] == 422)

# Files
s, f = r("POST", A + "/1/files?name=%E0%AE%95%E0%AE%9F%E0%AE%B2%E0%AF%8D.jpg", JPG)
ok("a picture is stored", s == 201 and f["media_type"] == "image" and f["filename"] == "கடல்.jpg", (s, f))
s, x = r("GET", A + "/files/1", raw=True)
ok("and comes back whole", s == 200 and x == JPG and p.headers["Content-Type"] == "image/jpeg", (s, p.headers))
r("POST", A + "/1/files?name=page.html", b"<script>alert(1)</script>")
r("GET", A + "/files/2", raw=True)
ok("an attached web page is only downloaded", p.headers["Content-Type"] == "application/octet-stream" and p.headers["Content-Disposition"].startswith("attachment") and "sandbox" in p.headers["Content-Security-Policy"], p.headers)
ok("an attached picture named .html is still a picture", r("POST", A + "/1/files?name=x.html", JPG)[1]["media_type"] == "image")
ok("a file for a missing entry is refused", r("POST", A + "/99/files?name=a.jpg", JPG)[0] == 404)
ok("25 MB is the limit", r("POST", A + "/1/files?name=a.bin", b"0" * 26_214_400)[0] == 201)
try:
    big = r("POST", A + "/1/files?name=a.bin", b"0" * 26_214_401)[0]
except OSError:
    big = 413
ok("over it is refused", big == 413, big)
disk = lambda: sum(len(fs) for _, _, fs in os.walk(S + "/data/media"))
had = disk()
ok("delete removes the file", r("DELETE", A + "/files/2")[0] == 204 and disk() == had - 1 and r("GET", A + "/files/2")[0] == 404)
r("POST", N + "/1/files?name=n.jpg", JPG)
ok("note pictures", r("GET", N + "/1/files")[1][0]["storage_path"].startswith("notes/") and r("GET", N + "/files/1", raw=True)[1] == JPG)
r("DELETE", A + "/1")
ok("trash keeps the files", disk() == had)
ok("a purge removes them", r("DELETE", A + "/1/purge")[0] == 204 and disk() == 1, disk())

# Locking
word = "zanzibarquokka"
e = r("POST", A, {"entry_date": "2026-12-31", "title": "Open title", "body": f"{word} மழை", "mood": "calm"})[1]
at = f"{A}/{e['id']}"
ok("lock", r("POST", at + "/lock", {"passphrase": "மழை-42"})[0] == 200)
x = r("GET", at)[1]
ok("the text is hidden and the title is not", x["is_encrypted"] and word not in x["body"] and x["title"] == "Open title", x)
ok("search does not find it", r("GET", f"/api/v1/search?q={word}")[1]["total"] == 0)
ok("locked text cannot be edited", r("PATCH", at, {"body": "x"})[0] == 409)
ok("a wrong passphrase", r("POST", at + "/read", {"passphrase": "no"})[0] == 400 and r("POST", at + "/unlock", {"passphrase": "no"})[0] == 400)
s, y = r("POST", at + "/read", {"passphrase": "மழை-42"})
ok("reading shows it and leaves it locked", y["body"] == f"{word} மழை" and y["mood"] == "calm" and r("GET", at)[1]["is_encrypted"], y)
p.stop()
c = sqlite3.connect(S + "/data/lifelogr.db")
row = c.execute("SELECT body, encryption_salt FROM entries WHERE id = ?", (e["id"],)).fetchone()
c.close()
z = python("-c", "import sys; sys.path.insert(0,'.')\nfrom app.services.encryption_service import EncryptionService as E\nprint(E._decrypt(sys.argv[1], E._derive_key_for_decrypt('மழை-42', sys.argv[2])).decode())", *row)
ok("the Python app opens what was locked here", z.stdout.strip() == f"{word} மழை", z.stderr[-300:])
left = [f for f in os.listdir(S + "/data") if os.path.isfile(S + "/data/" + f) and word.encode() in open(S + "/data/" + f, "rb").read()]
ok("no readable copy is left in the database files", not left, left)
p.start()
ok("unlock", r("POST", at + "/unlock", {"passphrase": "மழை-42"})[0] == 200 and r("GET", at)[1]["body"] == f"{word} மழை")
ok("and it is found again", r("GET", f"/api/v1/search?q={word}")[1]["total"] == 1)
r("POST", N + "/1/lock", {"passphrase": "k"})
x = r("GET", N + "/1")[1]
ok("a note locks with its pages", x["pages"][0]["body"] != "b" and r("PATCH", N + "/1/pages/1", {"body": "z"})[0] == 409)
ok("and unlocks with them", r("POST", N + "/1/unlock", {"passphrase": "k"})[0] == 200 and r("GET", N + "/1")[1]["pages"][0]["body"] == "b")

# Import
maker.join()
ok("the Python app made a journal", made["r"].returncode == 0, made["r"].stderr[-600:])
snap = lambda d: {f: open(os.path.join(w, f), "rb").read() for w, _, fs in os.walk(d) for f in fs}
before = snap(S + "/old/data")
for name, src in (("data folder", S + "/old/data"), ("backup file", S + "/old/backup.tar.gz"), ("database file", S + "/old/data/lifelogr.db")):
    q = common.Server(S + "/in-" + name.replace(" ", "-"))
    r = q.r
    s, x = r("POST", "/api/v1/import", {"path": src})
    ok(f"import from a {name}", s == 200 and (x["entries"], x["notes"], x["notebooks"], x["tags"], x["files"], x["missing_files"]) == (3, 2, 2, 2, 1, 2), (s, x))
    l = r("GET", A + "?offset=0&limit=10")[1]
    e = l["items"][0]
    ok("  entry, tag and time", l["total"] == 2 and e["title"] == "முதல் நாள்" and e["tags"][0]["name"] == "beach" and e["created_at"] == "2025-01-02T03:04:05", l)
    ok("  tag nesting", r("GET", "/api/v1/tags")[1][0]["children"][0]["name"] == "beach")
    ok("  trash stays in the trash", r("GET", A + "/trash")[1]["items"][0]["title"] == "Binned")
    ok("  the picture", r("GET", f"{A}/files/1", raw=True)[1] == JPG)
    fs = {f["name"]: f for f in r("GET", N + "/folders")[1]}
    ns = {n["title"]: n for n in r("GET", N)[1]["items"]}
    ok("  notebooks and nested notes", fs["Tea"]["parent_id"] == fs["Work"]["id"] and ns["Plan"]["folder_id"] == fs["Tea"]["id"] and ns["Child"]["parent_note_id"] == ns["Plan"]["id"], (fs, ns))
    ok("  note page", r("GET", f"{N}/{ns['Plan']['id']}")[1]["pages"][0]["body"] == "page text")
    lock = next(i for i in l["items"] if i["is_encrypted"])
    ok("  a locked entry opens with its passphrase", r("POST", f"{A}/{lock['id']}/read", {"passphrase": "மழை-42"})[1]["body"] == "locked words")
    ok("  search", r("GET", A + "/search?q=walk")[1]["total"] == 1)
    r("PATCH", f"{A}/{e['id']}", {"body": "edited here"})
    s, x = r("POST", "/api/v1/import", {"path": src})
    ok("  importing again adds nothing and keeps edits", s == 200 and x["entries"] == 0 and x["files"] == 0 and x["already_here"] == 5 and r("GET", f"{A}/{e['id']}")[1]["body"] == "edited here", x)
    ok("  no scratch folder is left", not [d for d in os.listdir(q.data) if d.startswith("import-")], os.listdir(q.data))
    ok("  healthy", r("GET", "/api/v1/system/integrity")[1]["summary"]["ok"] == 3)
    q.stop()
    c = sqlite3.connect(q.data + "/lifelogr.db")
    got = [c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("entry_prompts", "entry_sentiments", "entry_events")]
    ok("  prompts, moods and weather", got == [1, 1, 1] and c.execute("SELECT tracking_value FROM entry_tags").fetchone()[0] == "7", got)
    ok("  stock SQLite agrees", c.execute("PRAGMA integrity_check").fetchone()[0] == "ok" and not c.execute("PRAGMA foreign_key_check").fetchall())
    c.close()
ok("the old journal is untouched", snap(S + "/old/data") == before)
q.start()
r = q.r
bad = S + "/bad.tar.gz"
data = open(S + "/old/backup.tar.gz", "rb").read()
for what, body in (("cut short", data[: len(data) // 2]), ("not a backup", b"hello" * 100)):
    open(bad, "wb").write(body)
    s, x = r("POST", "/api/v1/import", {"path": bad})
    ok(f"a file {what} is refused", s == 422, (s, x))
with tarfile.open(bad, "w:gz") as t:
    t.add(S + "/old/data/lifelogr.db", "../../lifelogr.db")
    t.add(S + "/old/data/lifelogr.db", "media/../../escape.db")
ok("a backup cannot write outside", r("POST", "/api/v1/import", {"path": bad})[0] == 422 and not os.path.exists(S + "/escape.db"))
sqlite3.connect(S + "/other.db").execute("CREATE TABLE x (y)")
ok("another app's database is refused", r("POST", "/api/v1/import", {"path": S + "/other.db"})[0] == 422)
ok("nothing there", r("POST", "/api/v1/import", {"path": S + "/nope"})[0] == 404)
ok("still healthy", r("GET", A)[1]["total"] == 2 and not [d for d in os.listdir(q.data) if d.startswith("import-")])
q.stop()
p.stop()
common.finish()
