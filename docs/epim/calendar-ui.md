# EPIM Calendar — UI Breakdown

Evidence: `screenshots/calendar-week_light.png` (primary),
`calendar-month_light.png`, `calendar-newevent_light.png`,
`workspace_calendar_*.png`. **[O]** = read off pixels; **[I]** = inferred.

## App frame (all modules share it) [O]

1. **Title bar** — Windows-native, shows `D:\epim\my.work.epim - EPIM Pro`.
2. **Menu bar** — File · Edit · View · Go · Actions · Tools · Help.
3. **Module rail** — far-left vertical icon strip (~44px): Home, Mail,
   Calendar (active = blue tile), Tasks, Notes, Contacts, Passwords, Trash,
   (expander `›`), then bottom-anchored: Contacts-avatar?, Settings gear.
   Two navigation styles exist in v26.5 (icon rail vs expanded) [O from site copy].
4. **Ribbon toolbar** (contextual per module), height ~36px.
5. **Status bar** — `Items: N | Duration: <sum> | 🔔 <reminder count>`, globe
   icon at right [O].

## Calendar toolbar [O]

`[+ New Appointment ▾]` (blue accent) · `✏ Edit` · `✕ Delete` · `|` ·
`Day` · `Week ▾` · `Week Agenda` · `Month ▾` · `Year ▾` · `Agenda` · `|`
· `Filter ▾` · `Layout ▾` · right-aligned: `Search in: All fields <Ctrl+Q> 🔍`.

- Caret on Day/Week/Month/Year ⇒ each view has sub-variants (e.g. "Month"
  likely has options like "Month, column/row" — **[I]**, exact submenu unknown).
- `New Appointment ▾` caret ⇒ split-button with appointment types
  (event/appointment/… — **[I]**, options unknown).

## Left sidebar (~210px) [O]

- **"Local Calendars" collapsible tree** — each calendar = colored checkbox +
  name; visibility toggle per calendar; `+ Add Calendar` link at bottom.
  Sample set: Work Calendar (green ✓), Personal Planning, Team Events,
  Travel & Logistics (unchecked = hidden), **Tasks** (checkbox — the
  tasks-in-calendar overlay), **Birthdays** (system-generated, last).
- **Mini month picker** below — weekday header Mo–Su, week-number gutter,
  adjacent-month days grayed, **today boxed blue**, selected day filled blue,
  weekends/holidays red numerals, `‹ ›` month steppers, hover outline on day
  cells [O].

## Main grid — Week view [O]

- **Header row**: `Today` (jump button) · `‹ ›` · `March 30–April 5, 2026 ▾`
  (range picker) · `Week 14` (ISO week, muted).
- **Day headers**: `Mon 30` … weekday + date; today's column shows **temp +
  weather icon** (integrated forecast); **Sat/Sun rendered red** (weekend or
  holiday category — holiday categories make dates red [O from feature copy]).
- **All-day lane** directly under day headers: e.g. `Internal Deadline. D`
  chip spanning its day.
- **Time gutter** left: hour labels (8:00–17:00+ visible), 1-hour rows with
  dotted half-hour gridlines; **working hours tinted lighter**, non-working
  hours shaded darker [I — the shading band differs above/below].
- **Current-day column**: full-height blue border rails + **current-time
  indicator** (dashed horizontal line with left arrow marker).
- **Event blocks**: rounded rect, **fill = category color** (blue, green,
  teal), darker left/border accent; content: reminder **bell glyph** +
  title; **tag chip** (small rounded label, e.g. `Sync`, `Reporting`);
  **recurrence arrows glyph** for repeating events; selected event shows
  blue border + white title band. Multi-day/long events render as taller
  spans or header-lane chips.
- Click empty slot ⇒ (inferred from `New Appointment` dialog opening at
  12:30 in screenshot) **drag-create or click opens pre-filled dialog** [I].

## Month view (`calendar-month_light.png`) [O]

Same frame; dense day cells with event chips truncated per row, day-number
badge top-left of each cell, "additional events" indicator when overflow.

## New Appointment dialog (`calendar-newevent_light.png`) [O]

Floating window (~880×600) over dimmed grid.

- **Title row**: `New Appointment` · minimize/maximize/close · below it:
  `[New Appointment ▾]` type selector · `🖨 Quick Print` · right tabs:
  **Home | Related Items** (Related Items = cross-links to other EPIM items —
  maps to LifeLogr entry/note links, D6 analog for events).
- **Info banner** (blue ⓘ): humanized recurrence summary —
  "Repeats every 1 week(s) on Mondays. No end date."
- **Left column (fields)**:
  - `Start` date + time pickers · `End` date + time pickers · link icon
    between them · `Duration` (1:00) · `☐ All day`.
  - **Calendar selector** `[swatch Work Calendar ▾]` — which calendar owns it.
  - **Category selector** `[swatch Needs Preparation ▾]` — drives block color.
  - `Location` combo + map-pin button.
  - **Completion slider**: None · 0% · 25% · 50% · 75% · 100% (event-level
    progress — unusual; used for multi-day tasks-as-events [I]).
  - **Repeat every** `[1] [week(s) ▾] ⚙` · **Ends** `[Never ▾]` — recurrence:
    interval + unit (day/week/month/year [I]) + advanced gear (weekday
    picking etc. [I]) + end condition (Never/On date/After N [I]).
  - **Reminder**: `+ Add Reminder` · dropdown `[15 minutes ▾] ⚙` — multiple
    reminders, lead-time presets (out of LifeLogr v1 scope, plan D7).
  - **Participants**: email row + contact-picker button (out of scope).
  - `More Options +` expander.
- **Right column**: rich-text editor toolbar (B I U strike · font color ·
  highlight · ordered/unordered list · link · image · table · attachment) ·
  **title line** ("Project Sync Meeting") · free body (agenda text).
- **Footer**: `Delete` (disabled for new) · `Save & New` · `OK` (primary
  blue) · `Cancel`.

## Color/typography tokens [O]

Light theme: white panels, #f0f0f0-ish chrome, 12–13px system sans
(Segoe UI [I]); accent blue ≈ #1a7ec5 for primary buttons/today/selection;
category palette: blue/green/teal/purple/orange/yellow; holiday/weekend red;
status bar gray 11px. Spacing: 4–6px paddings in toolbar buttons, 2px event
chip inner padding [I — approximate].
