# EPIM Tasks — UI Breakdown

Evidence: `screenshots/tasks_light.png` (tree/table view, primary),
`tasks-kanban_light.png`, `workspace_tasks_*.png`. **[O]** = pixels,
**[I]** = inferred.

## Toolbar (Tasks-specific) [O]

`[+ New Task ▾]` (blue) · `✏ Edit` · `✕ Delete` · `|` · **structural
operators**: `→` (indent), `←` (outdent), `↑` (move up), `↓` (move down) ·
`|` · **view switch** `[🌳 Tree ▾]` (options: Tree / Plain / Kanban [O from
site copy]) · `⇕ Expand/Collapse All` · `Filter ▾` · `Layout ▾` · search
`Search in: All fields <Ctrl+Q> 🔍`.

- Kanban view swaps `Expand/Collapse All` for nothing (hidden) and keeps the
  same left panel [O].

## Left sidebar [O]

- **Smart Lists** (collapsible, `⋮` menu) — auto-saved queries with icons +
  live counts: `All (19)`, `❗ Important (3)`, `⚑ Flagged`, `✓ Completed (1)`.
- **Local Tasks** — user task *lists* (the EPIM analog of categories), each a
  colored bullet + name: Sprint Tasks (blue), Follow-Up Items (orange),
  Internal Work (green), Planning & Preparation (purple), Documentation
  Updates (teal), Backlog Review (green), `+ Add List`.
- The module rail + mini month picker are shared with Calendar [O].

## Tree/table view [O]

**Column headers**: (checkbox) `SUBJECT` · `START TIME` · `DUE TIME` · `!`
(priority) · `CATEGORY` · `TAGS` · `🔒 ASSIGNEE` · `⚑` (flag column,
scrollable). Below header an inline **`Add a task`** quick-create row [O].

**Row anatomy**:
- **Checkbox** — square, unchecked = open; checked = done ⇒ title
  **strikethrough + grayed** (whole row) [O].
- **Hierarchy**: parent `Update UI Layout for Dashboard` at depth 0 with
  `▾` disclosure; children indented (~20px/level) with connector
  indentation; parent carries a **number badge `[1]`** (child count) [I on
  badge semantics].
- **Dates**: `Mon, 27-Apr-2026 9:00` / `Tue, 28-Apr-2026 17:00` — long format.
- **Priority glyphs** in `!` column: `!` red = high, `↓` green = low,
  `~` blue-tinted = normal/medium [O glyphs; mapping I].
- **CATEGORY**: text chip (e.g. `Backend`, `Reporting`) tinted by list color.
- **TAGS**: colored rounded chips — `Bugfix` (red), `Critical` (red),
  `UI` (blue), `Vendors` (orange) [O].
- **ASSIGNEE**: person name, grayed (Alex Johnson, Daniel Brown, Marie Powell).
- Selected row = full-width highlight [O].

## Kanban view (`tasks-kanban_light.png`) [O]

- Columns = **status stages**: `TO DO (3)` · `IN PROGRESS (2)` ·
  `COMPLETED (2)`, each with count in header + `+` quick-add.
- **Cards**: tinted background by category/list color; content: checkbox,
  title, **progress %** (50%, 25%) shown inline, reminder bell, category
  chip, **date range line** (`01-Jun-2026 10:00 → 02-Jun-2026 12:00` or due
  date). Completed cards struck through. Drag & drop between columns
  transitions status [O from feature copy + card states].
- Below board: same **Notes / Related Items** bottom pane as tree view.

## Bottom detail pane [O]

Tabs: **Notes | Related Items**. Right side of pane header: active **tag
chips with `×` remove buttons** (`Bugfix ×`, `Critical ×`) + paperclip
(attach). Rich-text notes editor (same toolbar family as event dialog:
B I U strike · color · highlight · lists · link · image · table · attach ·
insert-person). Related Items tab = cross-linked EPIM entities.

## Priority/status model [O + I]

- Status: checkbox (done) + Kanban stages (TO DO / IN PROGRESS / COMPLETED) —
  status is a **column field** with 3 stages [O]; tree view shows only
  done/undone + [I] possible in-progress glyph (not observed).
- Priority: at least 3 tiers via `!`/`↓`/`~` glyphs; exact label set unknown —
  LifeLogr plan D6's `low|normal|high|highest` is a compatible [I] mapping.
- Recurring tasks exist (site copy) — config UI not captured [gap].
- Custom fields: add per-task fields of type text/date/dropdown/yes-no/checkbox
  (site copy); UI not captured [gap].

## Color/typography [O]

Same light chrome as Calendar; category palette blue/orange/green/purple/teal;
tag chips saturated pastel with dark text; strikethrough-gray for done;
status bar aggregates `Items: N | Duration: <sum of task time> | 🔔 count`.
