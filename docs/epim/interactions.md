# EPIM Calendar & Tasks — Interaction Flows

Evidence class: screenshots are static — flows below combine **[O] observed
end-states** with **[I] inferred triggers** (standard Windows/PIM idioms).
Each flow lists what the LifeLogr clone should implement.

## Calendar

| Flow | Evidence | Steps | LifeLogr mapping |
|------|----------|-------|------------------|
| Switch view | [O] toolbar | Click Day/Week/Week Agenda/Month/Year/Agenda; caret sub-menus for variants | View toggle in `CalendarHeader` (plan D1: Entries/Events/Both) |
| Navigate time | [O] header | `‹ ›` step; `Today` jumps; range label opens picker; mini-calendar click jumps | Existing `useCalendar` prev/next/today/GoToDate — keep |
| Toggle calendar visibility | [O] sidebar | Click colored checkbox in Local Calendars tree; unchecked calendars' events vanish from grid | New: event-category visibility checkboxes |
| Create event | [I trigger, O end-state] | Click/drag empty slot (or `+ New Appointment`) → dialog opens with clicked time prefilled (screenshot shows 12:30 start) → fill → `OK`/`Save & New` | Dbl-click cell → `EventEditor` modal |
| Edit event | [I, O dialog] | Click/double-click block → same dialog, `Delete` enabled | Click chip → editor |
| Drag-move/resize event | [I] | Drag block to another slot/day; drag bottom edge to change duration — idiom not directly captured | Phase 3 P2 drag-move between days |
| Set recurrence | [O dialog] | `Repeat every [n][unit]` + `⚙` (advanced) + `Ends [Never|…]`; banner live-updates: "Repeats every 1 week(s) on Mondays. No end date." | `recurrence`+`interval`+`weekdays`+`until` columns (plan D5) |
| Add reminder | [O dialog] | `+ Add Reminder` appends lead-time row `[15 minutes ▾ ⚙]`; multiple allowed; pop-up/sound/email types per site copy | Out of scope v1 → single `notify_at` desktop notification |
| Filter | [O] | `Filter ▾` toolbar + Custom View Bar: category/tag/completion/date-range, saveable named views | Reuse existing tag filter pattern; saved views deferred |
| All-day event | [O lane] | Long chip in lane under day headers | `all_day` flag renders to lane/day-cell top |
| Overflow day | [O copy] | "+N more" additional-events indicator | Cell shows `+N` chip → click opens day list |
| Tasks overlay | [O sidebar checkbox] | `Tasks` entry in Local Calendars toggles tasks onto grid ("Show in Calendar" feature) | P3 deferred (plan follow-up) |
| Import/subscribe | [O copy] | iCal subscriptions auto-update; ICS import/export | `ics_service.py` reuse (T1.7) |

## Tasks

| Flow | Evidence | Steps | LifeLogr mapping |
|------|----------|-------|------------------|
| Quick add | [O row] | Type in inline `Add a task` row at top of grid, Enter creates sibling task | Inline quick-add in `TasksView` |
| Full create | [O button] | `+ New Task ▾` → editor (dialog or bottom-pane switch [I]) | `TaskEditor` |
| Complete task | [O] | Click row checkbox → strikethrough + gray; Smart List `Completed` count increments | `status: done` + `completed_at` |
| Indent/outdent (nest) | [O toolbar] | Select row → `→` makes it child of task above; `←` promotes; `↑ ↓` reorder siblings | `useTaskTree` indent/outdent/reorder; acyclic guard |
| Expand/collapse | [O] | `▾` disclosure per parent; `Expand/Collapse All` toolbar toggle | Tree state per node |
| Switch Tree/Plain/Kanban | [O] | `Tree ▾` view switch; Kanban renders status columns | v1: tree + kanban (Plain = tree flattened, cheap) |
| Kanban drag | [O cards, I drag] | Drag card between TO DO/IN PROGRESS/COMPLETED → status change; `+` per column quick-adds into stage | Drag-reorder engine reused; column drop sets `status` |
| Progress % | [O] | Kanban cards show 50%/25% — set via completion field [I trigger] | Add optional `progress` int column (plan addendum) |
| Smart Lists | [O] | Click `All/Important/Flagged/Completed` → filtered list; counts update | Store-level computed smart lists (same 4) |
| Edit tags | [O pane] | Bottom pane header chips with `×` remove; add via editor | Reuse tag store/chip pattern |
| Attach notes | [O pane] | Notes tab = rich text; Related Items tab = cross-links to other items | `notes` TEXT (markdown, LifeLogr idiom) + D6 links |
| Search/filter | [O] | Global `Ctrl+Q` search all fields; Filter ▾ + Custom View Bar (category/tag/status/date, saveable) | Store filters; saved views deferred |
| Floating tasks | [O copy] | Unfinished dated tasks auto-advance to next day until done | Deferred (P3) — needs scheduler touch |
| Recurring tasks | [O copy] | Flexible recurrence for routines | Deferred (P3) — v1 covers one-shot; schema leaves room |
| Date grouping | [O copy] | Group by start or due date | Cheap group-by in `useTaskTree` |
| Delete | [O button] | `✕ Delete` toolbar → EPIM trash module (restorable, type+date filter) | Soft delete → LifeLogr trash (existing pattern) |
| Keyboard | [O label] | `Ctrl+Q` global search; [I] standard nav keys | Follow LifeLogr conventions |

## State model synthesis [I]

- Event: identity (calendar, category, title, body, location, all-day,
  start/end/duration invariant), recurrence (interval/unit/weekdays/end),
  completion %, reminders[], participants[], links[].
- Task: identity (list, title, notes, tags[]), hierarchy (parent, position),
  schedule (start/due), status stage, priority tier, progress %, recurrence,
  custom fields[], reminders[], assignee, links[].
- Shared: tag chips, category color system, Custom View Bar (saved filter
  configs), Related Items cross-links, trash with restore.
