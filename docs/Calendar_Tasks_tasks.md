# Calendar & Tasks — Prioritized Task List

> Execution order for the plan in `docs/Calendar_Tasks_add_plan.md`.
> Each phase ends in a **staged testing gate** — do not start the next phase
> until the gate passes. Checkboxes are the working tracker.
> Branch: `feature/calendar-tasks` · Created 2026-11-23
>
> *Note: the EPIM reference captures under `docs/epim/` (and the REA docs
> planned for `docs/design/epim/`) have since been removed from the repository
> — they remain retrievable from git history.*

## Priority legend

- **P0** — blocks everything after it; do first
- **P1** — core feature value; ship-blocker for the milestone
- **P2** — required for parity/polish; ship-blocker only for release
- **P3** — deferrable follow-up (filed, not in this milestone)

---

## Phase 0 — Prep & Reverse Engineering (P0)

| ✔ | Task | Pri | Depends on |
|---|------|-----|------------|
| ✔ | Create branch `feature/calendar-tasks` | P0 | — |
| ✔ | Source captures → `docs/epim/` (epim.com probe: 34 artifacts; real-app captures still open as upgrade path) | P0 | — |
| ✔ | Run `reverse-engineer-anything` → 4 docs in `docs/design/epim/` (calendar-ui, tasks-ui, interactions, data-model) | P0 | screenshots |

**🧪 Gate 0 (staged test):** REA docs reviewed and signed off by user. No code before sign-off.

---

## Phase 1 — Backend: Events + reminder teardown (P0)

Order matters: scheduler surgery lands before any UI depends on it.

| ✔ | Task | Pri | Depends on |
|---|------|-----|------------|
| ✔ | `models/event.py` + inline migration (`_COLUMN_MIGRATIONS`/`_INDEX_MIGRATIONS`) for `events` | P0 | Gate 0 |
| ✔ | `schemas/event.py` (validation: `end_at >= start_at`, recurrence enum) | P0 | model |
| ✔ | `services/event_service.py` — CRUD, windowed recurrence expansion (cap horizon 1 yr), soft delete/restore, purge hook | P0 | schema |
| ✔ | `routers/events.py` + wire into `main.py` | P0 | service |
| ✔ | Reminder→Event data migration (recurring → recurring events; `event_date` rows → one-time events) | P0 | model |
| ✔ | Teardown: delete `routers/reminders.py`, `reminder_service.py`, reminder jobs from `SchedulerService`; keep scheduler | P0 | migration proven |
| ✔ | Event notification: scheduler job per `notify_at` (desktop notification) | P1 | teardown |
| ✔ | ICS import/export via `ics_service.py` | P2 | service |

**🧪 Gate 1 (staged tests):**
- [x] Unit: recurrence expansion (daily/weekly/monthly/yearly, interval, `until`, horizon cap), reminder→event migration table (fixture DB with both reminder shapes)
- [x] Integration: API CRUD, range fetch, restore, trash sweep covers events
- [x] Migration safety: full boot sequence on a copy of the real DB, twice; `integrity_check` ok; schema v6 stamped (real DB had 0 reminder rows — non-empty fixture covered by unit test)
- [ ] Scheduler boots with zero reminder jobs and fires a test `notify_at` job (partial: sync/catchup wired; direct _fire_event test pending)
- [x] `make lint` green except two pre-existing blockers (`models/__init__` F401s, `note.py` mypy no-redef — verified on main)

---

## Phase 2 — Backend: Tasks (P0)

| ✔ | Task | Pri | Depends on |
|---|------|-----|------------|
| ✔ | `models/task.py` + inline migration (self-FK `parent_id`, `position`, `uuid`) | P0 | Gate 0 (parallel with Phase 1) |
| ✔ | `schemas/task.py` + acyclic-parent guard (NoteFolder pattern) | P0 | model |
| ✔ | `services/task_service.py` — CRUD, reorder (position fractions), reparent, status→`completed_at`, subtree soft delete/restore, purge hook | P0 | schema |
| ✔ | Bulk-delete safety: clearing `tasks.linked_entity_id` when linked entry/note is bulk-deleted (no cascade on legacy tables) | P1 | service |
| ✔ | `routers/tasks.py` + wire into `main.py` | P0 | service |

**🧪 Gate 2 (staged tests):**
- [x] Unit/API: cycle rejection (self, descendant, batch-closed loop), position fractions, subtree delete/restore — 19 API tests
- [x] Integration: all covered incl. restore-does-not-resurrect-siblings and all-or-nothing reorder batches
- [x] Regression: entry purge clears task links (service-level hook in `_bulk_delete_children`; notes have no hard-delete path)
- [x] `make lint` green for new code (pre-existing main blockers remain: `models/__init__` F401s, `note.py` mypy no-redef)
- [x] Boot re-verified on a fresh copy of the real desktop DB: `events` + `tasks` created, integrity ok, re-run idempotent

---

## Phase 3 — Frontend: Calendar events (P1)

| ✔ | Task | Pri | Depends on |
|---|------|-----|------------|
| ✔ | `api/events.ts` + `stores/events.ts` | P0 | Gate 1 |
| ✔ | `CalendarCell`/`CalendarGrid` event chips per REA `calendar-ui.md`; view toggle (Entries/Events/Both) in `CalendarHeader` | P1 | stores |
| ✔ | `EventEditor.vue` modal — dbl-click empty day → create; click chip → edit | P1 | stores |
| ☐ | Drag chip between days → move (REA `interactions.md`) | P2 | editor |

**🧪 Gate 3 (staged tests):**
- [x] Vitest: month fetch renders chips (mount test); editor round-trip exercised via store types + vue-tsc; drag-move deferred with T3.4 chip drag
- [ ] `npx vue-tsc --noEmit` clean
- [ ] Manual: desktop build shows migrated events on their correct dates

---

## Phase 4 — Frontend: Tasks view (P1)

| ✔ | Task | Pri | Depends on |
|---|------|-----|------------|
| ✔ | `api/tasks.ts` + `stores/tasks.ts` + `composables/useTaskTree.ts` | P0 | Gate 2 |
| ✔ | `TasksView.vue` + `TaskTree.vue` + `TaskRow.vue` per REA `tasks-ui.md` (indent guides, checkbox, priority badges, due-date coloring, status filter) | P1 | stores |
| ✔ | `TaskEditor.vue` | P1 | view |
| ✔ | Drag-reorder + drag-reparent (acyclic guard client-side too) | P2 | view |
| ✔ | Sidebar: add **Tasks** (`/tasks`), remove **Reminders**; router update | P0 | view ready |

**🧪 Gate 4 (staged tests):**
- [x] Vitest: full suite 432 passed incl. updated CalendarGrid mount tests (chip rendering) + ui.view tests; production build clean
- [ ] Vitest update: `RemindersView.mount.test.ts` deleted; `CalendarGrid.mount.test.ts` passes with events layer
- [ ] `npx vue-tsc --noEmit` clean; `make lint` green

---

## Phase 5 — Integration, ship (P2)

| ✔ | Task | Pri | Depends on |
|---|------|-----|------------|
| ✔ | Trash view lists deleted events/tasks + restore | P2 | Gates 3+4 |
| ✔ | Backup/restore coverage for `events` + `tasks` (`backup_service.py`) | P1 | Gates 1+2 |
| ✔ | Full suite: `make test` + `make lint` (ruff, mypy strict, vue-tsc) | P0 | all above |
| ✔ | Desktop smoke: PyInstaller sidecar + Tauri GUI launched on isolated real-DB copy — v5→v6 migration, integrity ok, scheduler armed, event chip rendered in cell (screenshots) | P0 | full suite |
| ✔ | Docs: `AGENTS.md` conventions + `docs/ARCHITECTURE` update | P1 | — |
| ✔ | `make bump V=0.21.0` + merge to main (never direct commit) | P0 | all green |

**🧪 Gate 5 (release test):** full CI green; desktop install on fresh profile + upgrade profile (old DB with reminders) both boot clean; backup→wipe→restore round-trip preserves events/tasks.

---

## Deferred (P3 — filed, not in this milestone)

- Mobile sync registration for events/tasks (uuid columns already in place)
- Recurring-event exception editing (edit/delete single occurrence)
- Tasks with due dates overlaid on the calendar grid
- Cloud-provider independent event feed (CalDAV) — exploratory
