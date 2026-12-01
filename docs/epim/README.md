# EPIM Pro — REA Extraction (source: www.epim.com)

> Probed 2026-11-24. Feeds the Calendar & Tasks plan in
> `docs/Calendar_Tasks_add_plan.md` (which references this directory; it
> predates the decision to save under `docs/epim/` — same material).

## REA session status (evidence, not conjecture)

- `rea-agents@6.5.0 doctor --client claude_code`: registration **aligned**
  (`/home/em/.claude.json`), environment healthy (Ghidra 12.1.4, Hopper
  present). REA **MCP tools are not connected in the active session** — the
  remedy class is client restart/reconnection, not re-setup.
- Workaround used: the pinned `rea` CLI (no MCP needed) plus Playwright
  (project's own test browser) and webReader for text. All captures are
  passive fetches of public pages; nothing was executed against an EPIM
  binary. Claims below cite screenshots/text, and are marked
  **[O] observed** vs **[I] inferred**.

## Contents

| File | Content |
|------|---------|
| `features.md` | Full product feature extraction, Calendar + Tasks in depth |
| `calendar-ui.md` | Calendar module UI breakdown (visual spec + anatomy) |
| `tasks-ui.md` | Tasks module UI breakdown (tree + Kanban) |
| `interactions.md` | Interaction flows, marked observed/inferred |
| `screenshots/` | *Removed 2026-12-01 (13.5 MB of third-party captures).* Retrieve from git history: `git checkout 947bc6a -- docs/epim/screenshots` |

## Primary evidence (screenshots/, removed — see table above)

Official EPIM Pro UI captures (highest fidelity — actual app pixels):

- `calendar-week_light.png` — Week view, March 30–Apr 5 2026, events, mini-calendar
- `calendar-month_light.png` — Month view
- `calendar-newevent_light.png` — New Appointment dialog (recurring event + reminder UI)
- `tasks_light.png` — Tasks tree/table view with Smart Lists + notes pane
- `tasks-kanban_light.png` — Tasks Kanban board
- `workspace_calendar_*.png` (6) — adjustable views, sidebar, week agenda, templates, custom view bar, iCal subscriptions
- `workspace_tasks_*.png` (4) — smart lists, floating tasks, templates, custom view bar
- `mail/notes/contacts/passwords/today_light.png`, `epim_main_page.png`

Site captures (marketing pages, full-page): `home.png`, `features.png`,
`page_features_workspace_{calendar,tasks,...}.png`, `page_features_explore-epim_*.png`.

## Source URLs

- `https://www.epim.com/` — product overview, EPIM 26.5 highlights
- `https://www.epim.com/features/` — Mail vs Pro feature matrix
- `https://www.epim.com/features/workspace/calendar/` — Calendar module page
- `https://www.epim.com/features/workspace/tasks/` — Tasks module page

## Known limits

- Evidence is the **marketing site only**: official screenshots show a
  representative dataset; fine-grained pixel specs (exact paddings, hover
  states, modal validation) are **[I] inferred** or unknown.
- The EPIM Pro Windows binary was **not** analyzed. If pixel-accurate
  fidelity is required later, install the trial and run REA native/browser
  tooling against it (REA MCP reconnect needed) — plan task T0.2 remains open
  for real-app captures.
