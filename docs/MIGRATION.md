# Moving LifeSuvadi onto groot-go

LifeSuvadi's server is being ported from Python (FastAPI, `backend/`) to Go on
[groot-go](https://github.com/AshikNesin/groot-go), one area at a time. The UI
is ported: `web/` is now a React app on groot-go's kit, embedded in the Go
binary. The former Vue UI is kept in `mobile/ui` for the phone app only, until
the native Android app replaces it. That app moves to its own repository on
[groot-mobile-app](https://github.com/AshikNesin/groot-mobile-app).

The app keeps working throughout: nothing in `backend/` is deleted until its
Go replacement answers the same requests the same way.

## How the two servers run together

```
browser ──► lifesuvadi (Go, BIND_PORT)
              ├─ UI               web/dist, embedded in the binary
              ├─ ported routes    answered in Go from DATA_DIR/lifelogr.db
              └─ everything else  forwarded to the Python backend
                                  (LIFELOGR_LEGACY_URL, default 127.0.0.1:18765)
```

- Both processes open the same SQLite file (WAL). **Python owns the schema**
  until the port is done: add columns and indexes in
  `backend/app/core/database.py:_migrate_schema`, not in Go.
- Ported routes keep the Python API's wire format (bare JSON, `{"detail": …}`
  errors), not groot's `{success, data}` envelope. The UI and the phone sync
  depend on it.
- The loopback `Host` check and the optional `API_TOKEN` are enforced in Go
  for every request, and Python's CSRF origin check for ported writes
  (`app/guard.go`). Python's production-only rate limiter is not ported.
- `/health` is answered by groot's probe (`{"status","timestamp"}`), not
  Python's `/health` with its `checks`.

## Layout

| Path | What | Owner |
| --- | --- | --- |
| `app/`, `cmd/lifesuvadi/` | LifeSuvadi's Go server | this repo |
| `groot/`, `.groot/`, `groot.mk`, `docs/groot/`, `web/embed.go`, `web/vendor/groot`, `web/vite.groot.ts`, `web/tsconfig.groot.json` | groot-go's kit and sync tool | groot-go (`make groot-sync`) |
| `web/` (the rest) | the React UI | this repo |
| `backend/` | the Python backend, shrinking as routes are ported | this repo |
| `mobile/` | the Tauri phone app and its Vue UI (`mobile/ui`), until the native Android app replaces it | this repo |

## Porting a route

1. Write the handler in `app/` and register it through `routes` (see
   `app/tags.go`, `app/templates.go`). Registering it is what stops it being
   forwarded; a GET pattern does not take HEAD (FastAPI 405s it, so HEAD
   stays Python's).
2. Test it in `app/` (`app_test.go`, or `<area>_test.go`) against
   `app/testdata/schema.sql`, the real
   schema dumped from the Python models
   (`cd backend && PYTHONPATH=. uv run python ../scripts/dump_schema.py ../app/testdata/schema.sql`).
3. Compare with Python on one database: run both servers on the same
   `LIFELOGR_DATA_DIR` and diff the responses byte for byte, including the
   error bodies. For a write, run the same requests against two copies of
   one database (one through Python, one through Go) and diff the rows.
4. Only then delete the Python route, its service code and its tests.

The wire format, as `app/pyjson.go` reproduces it:

- **JSON** is `json.dumps(ensure_ascii=False, separators=(",", ":"))`:
  no trailing newline, `<`, `>`, `&`, U+2028/2029 unescaped. Write with
  `writeJSON`/`detail`, never `api.Raw` (it escapes HTML and adds `\n`).
- **Integers** in path and query follow pydantic, not `strconv`: surrounding
  Unicode whitespace, `+`, `1_0` and `5.0` are accepted (`pyInt`). An
  integer past int64 passes validation and then 500s in SQLite, in both.
- **Query parameters**: the last of a repeated key wins, and `?x=` is the
  value `""`, not absent (`lastQuery`). A 422 lists every bad parameter,
  path before query before body, each in signature order.
- **Bodies**: FastAPI parses JSON only for `application/json` or `+json`;
  a missing Content-Type is *not* JSON (`strict_content_type`), and the raw
  text becomes the input. A missing-field error echoes the whole body as a
  dict (key order kept, a repeated key's last value). Bodies whose 422 Go
  cannot echo exactly (malformed JSON, a float, a lone surrogate, over
  4 MiB) are forwarded to Python unchanged (`routes.forward`).
- **DATETIME** columns: select them `CAST(… AS TEXT)` (the driver would
  return `time.Time`); SQLAlchemy reads them with `fromisoformat` and
  pydantic writes `YYYY-MM-DDTHH:MM:SS`, `.ffffff` only when non-zero, `Z`
  for UTC (`pyDatetime`). Writes use `CURRENT_TIMESTAMP` (`func.now()`).
- **Writes**: the CSRF origin guard applies (`originAllowed`); SQLAlchemy
  issues no UPDATE (so no `updated_at` bump) when no value changed; a 204
  still carries `Content-Type: application/json`. Synced tables
  (`_SYNC_TABLES`) need their uuid4 hex on insert and `updated_at` on
  change; check `_TOMBSTONE_TABLES` and `FIELD_GROUPS` for more.

## Progress

177 routes under `/api/v1` at the start. Ported so far: 6.

| Area | Routes | Status |
| --- | --- | --- |
| tags | 8 | `GET /tags`, `GET /tags/tree` ported; writes still Python |
| templates, context, search, jobs, system | 15 | templates ported: `GET`/`POST /templates`, `PATCH`/`DELETE /templates/{id}`. The other 11 stay Python: context (2, filesystem scan and `.ics` parsing behind `validate_import_path`), search (hybrid/semantic need Ollama embeddings; keyword ranks with FTS5 bm25 floats), jobs (2, Python's in-memory job registry), system (6: integrity is cached Python startup state, shutdown-state reads the job registry, client-errors logs with in-process dedupe, rebuild-search-index rebuilds FTS5, egress-report reads Python's runtime settings and AI-provider cache) |
| entries | 30 | not started |
| notes | 36 | not started |
| media, recordings, camera | 22 | not started |
| settings, encryption | 13 | not started |
| export | 2 | not started |
| ai | 16 | not started (use `groot/ai`) |
| backup | 20 | not started |
| sync | 14 | not started (last: the phone depends on it) |

The web UI is done: React in `web/`, same screens, routes and settings keys as
the Vue one.

Not routes, but also to port: boot safety (snapshot, integrity check,
quarantine), the inline migrations, the FTS5 index, the daily jobs (use
`groot/jobs`) and the phone sync listener.

## Things that need care

- **Encryption** (`encryption_service.py`, `media_crypto.py`, sync crypto):
  Go must read and write the exact bytes Python does. The vectors in
  `mobile/src-tauri/core/tests/sync_roundtrip.rs` pin them; reuse them as Go
  tests before porting any route that touches ciphertext.
- **Native libraries Python uses** have no standard-library twin: Tesseract
  OCR (call the `tesseract` binary), PDF export (`fpdf2`), image thumbnails
  (`Pillow`), microphone capture (`sounddevice`). Each needs a decision
  (shell out, add a Go dependency, or drop) when its area is reached.
- **Timestamps**: Python stores SQLAlchemy `DATETIME` text; groot stores Unix
  milliseconds. Ported routes read and write the existing text format.
- **groot's auth, passkeys, MCP and storage** are not wired: LifeSuvadi is
  single-user on the loopback and its UI has no sign-in page. Of groot's UI kit
  only the import paths are wired; no screen uses its components yet.

## When the port is complete

Delete `backend/`, move the schema into numbered migrations under
`app/migrations` (starting with a baseline that adopts an existing
database), drop the forwarding in `app/legacy.go`, and replace the Python
`.deb` and Docker image with ones built from the single Go binary.
