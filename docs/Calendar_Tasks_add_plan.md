# Calendar & Tasks Modules — Plan and Tasks

> Status: planning · Branch: `feature/calendar-tasks` · Created 2026-11-23
>
> *Note: the EPIM reference captures and REA analysis docs this plan cites
> (`docs/epim/`, `docs/design/epim/`, `docs/assets/epim/`) have since been
> removed from the repository — they remain retrievable from git history.*

# Objective

Reverse engineer the UI/UX and core functional logic of the **Calendar** and
**Tasks** modules of EPIM Pro, using the **Reverse Engineer Anything** framework
to extract visual specs (spacing, typography, colors), interaction flows
(click, hover, drag, drop), and underlying data structures — then rebuild them
as two native LifeLogr modules.

# Context

- **Source application:** EPIM Pro (Calendar + Tasks modules).
- **Target:** LifeLogr (Vue 3 SPA + FastAPI backend + SQLite; Tauri desktop + browser builds).
- **Framework:** Reverse Engineer Anything — deconstruct visual hierarchy,
  state management, and interaction patterns before writing code.
- **Existing seams discovered (2026-11-23):**
  - `/calendar` route already exists as a **journal-entries calendar**
    (`frontend/src/components/calendar/` — `CalendarGrid.vue`, `CalendarCell.vue`,
    `CalendarHeader.vue`, `EntryPicker.vue`). The new Events calendar is a
    *second* data layer on this grid, not a from-scratch view.
  - `/reminders` route (`RemindersView.vue`, `stores/reminders.ts`) and backend
    `Reminder` model + `ReminderService` + `SchedulerService.sync_reminders()`
    (APScheduler cron jobs + `schedule_catchup`) are the module being removed.
  - Schema changes are **inline migrations** in
    `backend/app/core/database.py` (`_COLUMN_MIGRATIONS` / `_INDEX_MIGRATIONS`) — no Alembic.
  - Mobile-sync entities carry a `uuid` column (sync protocol §2).
  - Soft delete is restorable trash; files unlink only after DB commit.
  - `services/ics_service.py` already exists — reusable for event import/export.

# Explicit Constraints & Modifications

1. **Removal:** the existing **Reminders tab and its logic**. Recurring
   reminders do not survive; the one-shot `event_date` concept is absorbed by
   the new **Event** entity (see Migration note, T3).
2. **Module structure — two distinct, modular sections:**
   - **Calendar module:** full CRUD + viewing of **Events** (which subsume
     reminders: an event with a time and notification = old one-shot reminder).
   - **Tasks module:** CRUD, assignment, status updates for **Tasks**,
     mirroring EPIM Pro's Tasks UI (tree/list, priority, due dates,
     completion checkoff, drag-to-reorder/reparent).
3. **Fidelity:** visual design and interaction behavior replicate EPIM Pro,
   **except** reminder-specific UI/logic, **and except** where EPIM's look
   conflicts with LifeLogr's design system (Tailwind v4 tokens: `bg-surface`,
   `text-text-*`, `border-border`, accent). EPIM *layout and behavior* are the
   spec; LifeLogr *theme tokens* are the paint.

# Key Decisions

| # | Decision | Choice | Rationale |
|---|----------|--------|-----------|
| D1 | Where does the Events calendar live? | Replace `/calendar`'s data layer: the grid renders **entries + events** per cell; a view toggle (Entries / Events / Both) in `CalendarHeader`. | Two calendar tabs would duplicate the grid; EPIM's calendar also mixes item types per day. |
| D2 | What replaces the `/reminders` route? | Route removed; sidebar gains **Tasks** (`/tasks`). Events are reached through the calendar, like EPIM. | Mirrors EPIM's IA. |
| D3 | Single-file HTML output format from the original brief? | **Dropped.** The brief's "single-file HTML" clause predates the integration decision — output is Vue SFCs + FastAPI routers in-repo. REA phase may still produce a throwaway single-file prototype in `docs/design/` for visual comparison. | Integration is the stated target. |
| D4 | Do Events/Tasks join mobile sync (P4)? | Tables get `uuid` columns now (cheap, consistent); sync engine registration is a **follow-up**, not in this milestone. | Avoids a painful backfill later; keeps this milestone shippable. |
| D5 | Recurring events? | EPIM supports recurrence; implement **daily/weekly/monthly/yearly + interval** via an `rrule`-style column set (same shape as old `days_of_week`, generalized). No exceptions/edits-to-series in v1. | Covers old reminder behavior; full RRULE is a v2 item. |
| D6 | Task assignment target | Tasks may link to an entry or note (`linked_entity_type`/`linked_entity_id`, nullable) — EPIM's "assignment" has no people in LifeLogr. | Single-user app; links are the meaningful assignment. |
| D7 | Old reminders data | One-time migration converts active reminders → events (recurring → recurring events; `event_date` rows → one-time events). Deactivated reminders are dropped. | No silent data loss on upgrade. |

# Reverse Engineering Phase (REA)

Run the `reverse-engineer-anything` skill against EPIM Pro before any
implementation. Deliverables land in `docs/design/epim/`:

- `calendar-ui.md` — component hierarchy, layout/CSS breakdown, grid geometry,
  day-cell anatomy, event-chip rendering, modal specs, color/typography tokens.
- `tasks-ui.md` — task tree/list layout, row anatomy, indentation/reorder
  rules, status/priority visuals, detail-pane spec.
- `interactions.md` — step-by-step flows: date click/dbl-click, drag-create,
  drag-move-resize of events, task drag-reorder/reparent, modal behaviors,
  keyboard shortcuts.
- `data-model.md` — inferred EPIM structures, mapped onto the LifeLogr schema below.

Source material: screenshots/screen-recordings of EPIM Pro supplied by the
user (export into `docs/assets/epim/` — directory already created).

# Target Data Model

```text
events
  id            PK
  uuid          TEXT UNIQUE     -- sync identity (D4)
  title         TEXT NOT NULL
  description   TEXT NULL
  start_at      DATETIME NOT NULL   -- local naive, like existing models
  end_at        DATETIME NULL       -- NULL = point event / all-day flag instead
  all_day       BOOLEAN DEFAULT 0
  recurrence    TEXT NULL       -- 'daily|weekly|monthly|yearly' (D5); NULL = one-shot
  interval      INTEGER DEFAULT 1
  weekdays      TEXT NULL       -- '1,3' for weekly, replaces days_of_week
  until         DATE NULL       -- recurrence end
  color         TEXT NULL       -- per-event color, EPIM-style
  notify_at     DATETIME NULL   -- absorbs reminder notification (v1: desktop notification)
  is_active     BOOLEAN DEFAULT 1
  deleted_at    DATETIME NULL   -- soft delete → trash
  created_at / updated_at

tasks
  id            PK
  uuid          TEXT UNIQUE     -- sync identity (D4)
  title         TEXT NOT NULL
  notes         TEXT NULL
  status        TEXT DEFAULT 'todo'    -- todo | in_progress | done
  priority      TEXT DEFAULT 'normal'  -- low | normal | high | highest (EPIM scale)
  due_date      DATETIME NULL
  start_date    DATETIME NULL
  completed_at  DATETIME NULL
  parent_id     INTEGER NULL REFERENCES tasks(id)  -- tree; acyclic guard like NoteFolder
  position      REAL NOT NULL          -- sibling ordering (drag-reorder)
  linked_entity_type TEXT NULL          -- 'entry' | 'note' (D6)
  linked_entity_id   INTEGER NULL
  deleted_at    DATETIME NULL
  created_at / updated_at
```

Indexes: `events(start_at)`, `events(deleted_at)`, `tasks(parent_id)`,
`tasks(status)`, `tasks(due_date)`, `tasks(deleted_at)`.

# Backend API Sketch

```text
# Calendar module
GET    /api/v1/events?from=&to=&with_repeats=1   # range fetch for the grid
POST   /api/v1/events
GET    /api/v1/events/{id}
PUT    /api/v1/events/{id}
DELETE /api/v1/events/{id}                        # soft delete → trash
POST   /api/v1/events/{id}/restore
GET    /api/v1/events/import.ics | POST /api/v1/events/import.ics   # reuse ics_service

# Tasks module
GET    /api/v1/tasks?status=&include_done=
POST   /api/v1/tasks
PATCH  /api/v1/tasks/{id}                         # status checkoff, reorder, reparent
PUT    /api/v1/tasks/{id}
DELETE /api/v1/tasks/{id}                         # soft delete; subtree stays restorable
POST   /api/v1/tasks/{id}/restore
```

Conventions to honor: Pydantic v2 schemas, `services/event_service.py` /
`services/task_service.py` hold logic (routers stay thin), soft delete is
restorable, `logger.warning` never bare `except: pass`, FK cascade cleanup goes
through service-layer helpers (see memory: prod FK drift — no ON DELETE CASCADE
on legacy tables).

# Frontend Architecture

```text
frontend/src/
├── components/
│   ├── calendar/                 # EXTEND existing
│   │   ├── CalendarGrid.vue      # + events layer (D1), view toggle
│   │   ├── CalendarCell.vue      # + event chips (EPIM styling)
│   │   ├── EventEditor.vue       # NEW modal — EPIM event dialog clone
│   │   └── EventChip.vue         # NEW
│   └── tasks/                    # NEW directory
│       ├── TasksView.vue         # route /tasks
│       ├── TaskTree.vue          # tree render + drag-reorder/reparent
│       ├── TaskRow.vue           # checkbox, priority badge, due date
│       └── TaskEditor.vue        # modal / side pane
├── stores/events.ts, stores/tasks.ts
├── composables/useTaskTree.ts    # flatten/indent/reorder math
└── api/events.ts, api/tasks.ts
```

Reminder removal: delete `RemindersView.vue` + tests, `stores/reminders.ts`,
route, sidebar entry, `routers/reminders.py`, `services/reminder_service.py`;
strip reminder sync from `SchedulerService` (keep the scheduler itself — it
gains event notification jobs).

# Task Breakdown

## Phase 0 — Prep
- [ ] **T0.1** Create branch `feature/calendar-tasks`.
- [ ] **T0.2** User supplies EPIM Pro screenshots/recordings into `docs/assets/epim/`.
- [ ] **T0.3** Run `reverse-engineer-anything`; write the four REA docs in `docs/design/epim/` (calendar-ui, tasks-ui, interactions, data-model). **Gate: user signs off on REA docs before code.**

## Phase 1 — Backend: Events
- [ ] **T1.1** `models/event.py` + inline migration (`_COLUMN_MIGRATIONS`/`_INDEX_MIGRATIONS`) for `events` table.
- [ ] **T1.2** `schemas/event.py` (Create/Update/Read; validation: `end_at >= start_at`, recurrence enum).
- [ ] **T1.3** `services/event_service.py` — CRUD, range query with recurrence expansion (materialize occurrences in a window), soft delete/restore, purge hook for daily trash sweep.
- [ ] **T1.4** `routers/events.py` — endpoints per API sketch; wire into `main.py`.
- [ ] **T1.5** Reminder→Event data migration (D7) + delete reminder model/router/service; strip `SchedulerService` reminder jobs.
- [ ] **T1.6** Event notification: scheduler job per `notify_at` (desktop notification, replaces reminder firing).
- [ ] **T1.7** ICS import/export via `ics_service.py`.
- [ ] **T1.8** pytest: unit (recurrence expansion, migration) + integration (API CRUD, restore, range query). Trash sweep covers events.

## Phase 2 — Backend: Tasks
- [ ] **T2.1** `models/task.py` + inline migration (self-FK, position, uuid).
- [ ] **T2.2** `schemas/task.py`; acyclic-parent guard (reuse NoteFolder pattern).
- [ ] **T2.3** `services/task_service.py` — CRUD, reorder (position fractions), reparent, status transitions set `completed_at`, soft delete/restore (subtree), purge hook.
- [ ] **T2.4** `routers/tasks.py`; wire into `main.py`.
- [ ] **T2.5** pytest: unit (tree math, cycle rejection) + integration (API, reorder, restore).

## Phase 3 — Frontend: Calendar (Events)
- [ ] **T3.1** `api/events.ts` + `stores/events.ts`.
- [ ] **T3.2** Extend `CalendarCell`/`CalendarGrid` with event chips per REA `calendar-ui.md`; view toggle in `CalendarHeader` (D1).
- [ ] **T3.3** `EventEditor.vue` modal (EPIM dialog clone); dbl-click empty day → new event; click chip → edit; drag chip between days → move (REA `interactions.md`).
- [ ] **T3.4** Vitest: grid renders events, editor round-trip, drag-move.

## Phase 4 — Frontend: Tasks
- [ ] **T4.1** `api/tasks.ts` + `stores/tasks.ts` + `useTaskTree.ts`.
- [ ] **T4.2** `TasksView.vue` + `TaskTree.vue` + `TaskRow.vue` per REA `tasks-ui.md` (tree, indent guides, checkbox, priority badges, due-date coloring, status filter).
- [ ] **T4.3** `TaskEditor.vue`; drag-reorder + drag-reparent with acyclic guard.
- [ ] **T4.4** Sidebar: add Tasks entry, remove Reminders (D2); route `/tasks`.
- [ ] **T4.5** Vitest: tree render, checkoff, reorder, reparent, dirty-editor route guard.

## Phase 5 — Integration & Ship
- [ ] **T5.1** Trash view lists deleted events/tasks with restore.
- [ ] **T5.2** Backup/restore coverage for the two new tables (`backup_service.py`, export if applicable).
- [ ] **T5.3** `make lint` (ruff + mypy strict + vue-tsc) + `make test` green.
- [ ] **T5.4** Manual smoke in desktop build (Tauri) — scheduler notifications fire, migrations run on a copy of the real DB (`boot-bak` snapshot path exercised).
- [ ] **T5.5** Docs: update `AGENTS.md` conventions (events/tasks notes), `docs/ARCHITECTURE`.
- [ ] **T5.6** Follow-ups filed, not blocking: mobile sync registration (D4), recurring-event exception editing (D5 v2), calendar overlay of tasks with due dates.

# Risks

- **Scheduler surgery (T1.5/T1.6):** `SchedulerService` is 49k lines of
  interlocked reminder logic — remove reminders and add event notifications in
  one phase, behind tests, before touching the UI.
- **Prod FK drift:** new tables get proper FKs, but bulk-deletes of linked
  entries/notes must clear `tasks.linked_entity_id` explicitly (no cascade on
  legacy tables).
- **Recurrence expansion cost:** expand occurrences only inside the fetched
  month window; cap expansion horizon (e.g. `until` or 1 year).
- **EPIM fidelity vs. theme:** lock the REA docs first (T0.3 gate) so styling
  debates resolve against a spec, not opinions.
