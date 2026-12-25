# Changelog

All notable changes to **LifeSuvadi** (formerly LifeLogr) are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This file ships inside the app — open **Settings → What's New** to read it
offline at any time.

---

## [Unreleased]

### Changed
- **LifeLogr is now LifeSuvadi** — *Your days, kept.* New name and a new
  logo across the app, the browser tab and the phone's launcher icon. Your
  journal, settings and backups carry over untouched: the data folder, the
  database and the cloud backup folders keep their old names.
- **A new foundation for the web app.** The interface has been rebuilt on a
  new stack and is served by a single small program that starts faster. It
  looks and works as before; the changes you may notice are listed below.
- **The desktop app is retired.** LifeSuvadi runs in your browser (and on
  your phone); the separate desktop window it used to open is gone.
- **Faster lists.** The timeline loads its thumbnails with the list instead of
  one request per row, and settings tabs and dialogs load when first opened.

### Fixed
- Attaching several pictures to an entry or note, together or one after
  another, keeps them all; each used to replace the one before.
- An entry's unsaved changes are offered back after a crash ("Recover unsaved
  changes?"), as intended; the prompt never appeared before. Its buttons now
  read **Restore** and **Discard**.
- **Go to date** opens the entry that exists on the chosen day in another month
  instead of sometimes starting a blank one.
- The recording level meter moves while you record a voice memo. Your browser
  may ask for microphone permission the first time.
- Switching between voice memos no longer stops playback with a false
  "Playback failed" message.
- In Notes, unsaved text is kept with the page you were writing on when you
  switch tabs, not the one you switch to.
- Tab stays inside the search box, and Escape closes **Go to date**.
- The AI settings tab stops saying "Unsaved changes" once you save.
- Deleting a template asks for confirmation in front of the template list
  instead of behind it, where it could not be clicked.

### Removed
- Settings search no longer lists "System setup", which belonged to the
  desktop app.
- Ctrl+N (new entry) and Ctrl+Shift+N (new note) are no longer listed under
  keyboard shortcuts: they only ever worked in the desktop app, and in a
  browser they open a new window.

## [0.30.0] — 2026-12-18

### Changed
- **Phone sync: the most recent edit wins.** When the phone and the desktop
  both change the same part of an entry or note between syncs, the newer edit
  is kept on both devices automatically, instead of the desktop always winning
  and leaving a conflict to resolve on the phone. Changes to different parts
  (say, the title on one device and the text on the other) are always both
  kept, whichever was made first.
  Update the Android app too; an older phone still gets the old behaviour.

### Fixed
- **AI provider "Test" and model list no longer fail with a server error**
  when a saved API key can't be read by this installation (for example after
  a reinstall created a new app key). They now say to re-enter the key in
  Settings → AI.

## [0.29.0] — 2026-12-18

Update the Android app too: it now refuses to lock or unlock notes that have pages,
and won't add, edit or delete pages of a locked note.

### Added
- **Colour bands in Notes (desktop).** Settings → Appearance → Note colour labels →
  **Band** shows a notebook's, note's or page's colour as a tinted band behind its
  name in the tree and note list, on every page tab, and behind the open note's
  title. **Dot** (the default) keeps the small markers.

### Fixed
- **Deleting a notebook no longer hides what was in it.** Its notes now move to
  Unfiled and its sub-notebooks move up a level. Before, they disappeared from the
  notebook tree (the notes were only reachable from All Notes). Notes and notebooks
  already stranded this way are put back when the app starts.
- **Locking a note now protects its pages too.** Before, only the Main tab was
  encrypted and the other page tabs stayed readable and editable. Pages are now
  encrypted with the note's passphrase, and can't be added, edited or deleted until
  it is unlocked (tabs can still be renamed). Unsaved edits are saved before the
  note is locked, and any recovery drafts of it are removed. Notes locked before
  this release: unlock and lock again to protect their pages. The phone can't lock
  or unlock a note that has pages; do that on the desktop.

## [0.28.2] — 2026-12-17

A housekeeping release: no change to how the app works.

### Changed
- **Leaner project tree.** Removed unused files: Windows, iOS and macOS icons the
  Android build never used, an unused note colour picker, unlinked screenshots, and
  finished planning notes.
- **Tidier docs and tests.** The sync protocol spec now lives with the other design
  docs (`docs/design/`), and the frontend test helpers share one folder.
- **Local agent tooling is no longer tracked in git.**

## [0.28.1] — 2026-12-17

Update the Android app too: the sync fixes are on the phone side as well.

### Fixed
- **Phone edits no longer turn into sync conflicts.** After the phone sent an entry or
  note to the desktop, editing it again on the phone (or editing a new entry before its
  first sync) could come back as a conflict, with the desktop's older version kept.
  The phone now adopts the desktop's timestamp for everything it has sent.
- **The phone's Today and Calendar no longer look empty after you save.** Writing an
  entry from Today used to show the empty "How was your day?" prompt until you
  switched tabs.
- **Turning on device sync no longer reports a false failure.** Settings → Devices said
  the listener "failed to start" every time, though it was running a moment later.
- **A sync no longer undoes a phone edit when the desktop clock runs ahead.** The
  phone's own last-sent version coming back from the desktop could replace a newer,
  unsent edit.
- **A lost sync reply no longer lets a phone edit overwrite a desktop edit.** If the
  desktop saved a new phone entry but its answer never reached the phone, a later
  desktop edit followed by a phone edit now shows as a conflict you can resolve,
  instead of the desktop's version being replaced. If a sync can't download the
  desktop's changes for a kind of item, the phone now keeps its own changes to that
  kind queued until a sync that can, so they can't overwrite anything unseen.
- **Turning device sync off while it is still starting now stops it**, and a slow
  start shows "still starting" rather than a failure.

## [0.28.0] — 2026-12-17

### Added
- **Start writing faster on the desktop.** A **Write today** button at the top of the
  Journal page opens today's entry, or starts one (it reads **Continue today** when
  today already has an entry). **Ctrl+N** starts a new journal entry dated today and
  **Ctrl+Shift+N** a new note, from anywhere in the desktop app — even while typing (in
  the web build the browser keeps these keys for its own windows). A new
  entry opens with the cursor in the body.
- **Pick an entry's date from a month calendar:** click the calendar icon beside the
  date. Typing dd-mm-yyyy still works, and the weekday is shown next to it.

### Changed
- **The journal editor is wider.** It now takes about 45% of the window instead of a
  fixed 480 px, and you can drag it up to 70%. Double-click the divider to reset it.
- **A bigger, full-width title** with the date and editor buttons on a slim row above it.
- **New entries start blank.** A template is no longer applied silently; a **Start from
  a template** button sits under the title instead. A default template you choose in
  Settings → Appearance still pre-fills new entries. If yours was set automatically by
  an older version to the first built-in template, it is cleared once; pick it again
  in Settings if you want it.
- **The Save button is gone from the journal editor.** Entries already saved
  automatically; **Ctrl+S** still saves immediately.

### Fixed
- **Changing an existing entry's date now sticks.** Before, picking or typing a new date
  for an entry that was already saved looked like it worked but snapped back to the old
  date. It now saves, on the desktop and on the phone, and syncs between them.
- **An entry with only a title is saved automatically** too (it used to need the Save
  button).
- **The default template setting now survives a restart.** It was read back as text and
  never matched a template after the app restarted, and choosing **None** didn't stick.

## [0.27.0] — 2026-12-16

### Changed
- **Writing an entry on the phone is simpler.** The entry editor has one top bar: close,
  the date (tap it to pick another day), ⋯ and Done. Below it are a full-width title and
  a large writing area. While you type, a formatting bar sits above the keyboard and the
  tags, attachments and buttons fold away. One short row holds preview, attach, camera
  and voice. Templates, AI tools, suggested tags, encryption and delete are in ⋯. The
  duplicate close and Save buttons, the separate date box and the "Formatting" row are
  gone, and the text is never smaller than 17 px so the screen doesn't zoom in when you
  start typing.
- **New note is in the same place as new entry:** the round button at the bottom right
  of the Notes tab.

## [0.26.4] — 2026-12-16

### Fixed
- **Attachments work on the phone.** Opening an entry with a file showed "Couldn't load
  attachments: Command media_list_by_entry not found", and More → Media, voice
  recordings and a note's attachment list failed the same way. The phone app now
  lists, opens and records attachments. An attachment you added on the phone can be
  removed until it syncs; one that's already on the desktop is removed there.

## [0.26.3] — 2026-12-16

### Fixed
- **The phone's Calendar and Timeline are laid out again.** In the Android app they
  showed as unstyled text (the month grid ran together as one line of numbers) because
  their styles never loaded.

## [0.26.2] — 2026-12-16

### Fixed
- **Phone sync no longer fails on tagged notes.** Once a note with a `#tag` synced from
  the desktop, every sync stopped with "table note_tags has no column named
  tracking_value". Note tags now sync to the phone.

## [0.26.1] — 2026-12-16

### Fixed
- **The phone's Calendar and Today screens load again.** Every month showed "Couldn't
  load this month": they asked for more entries at once than the phone allows. A month
  now loads in pages of 100, so busy months come through in full.

## [0.26.0] — 2026-12-16

### Added
- **A new journal layout on the phone.** The bottom bar is now Today · Timeline ·
  Calendar · Notes · More.
  - **Today** opens on the current day: a date header with a week strip (dots mark days
    with entries), that day's entries, a "How was your day?" prompt when it's empty, and
    **On this day** entries from earlier years. Swipe the page to move a day, or the strip
    to move a week.
  - **Timeline** lists every entry, newest first, under month headers, with a snippet,
    tags and a cover photo.
  - **Calendar** fills days that have entries, or shows that day's first photo. Tap a day
    to see its entries below the grid; swipe to change month.
  - **More** holds Search, Media, Trash, Settings and a dark-mode switch.
  - Tapping an entry opens it to read first, with an edit button. The write button is on
    Today, Timeline and Calendar and writes to the day you're viewing.
- **Automatic phone ↔ desktop sync.** A paired phone now syncs by itself: when the app
  opens or comes back to the foreground, every minute while it's open, and a few seconds
  after each edit. Turn it off or pick the interval (30 sec to 15 min) under Settings →
  Sync on the phone. If the desktop can't be reached it retries less often (up to every
  15 minutes) and shows the last failure in the Sync panel; the Sync button still works any
  time. Automatic syncs wait while an entry or note is open and run as soon as you close it.

### Changed
- **Photos take far less space.** "Take photo" and "Insert image" now shrink a picture
  to at most 1600 px on its long side and save it as WebP before it is stored, in the
  journal and in notes, on the desktop and on the phone. A typical phone photo goes from
  3–6 MB to a few hundred KB. GIFs, SVGs and images that are already WebP are kept
  as they are, and the location data in a photo's EXIF is no longer stored with it.
- The journal's paperclip on the phone opens the phone's file picker instead of a
  desktop-only import.

### Fixed
- New entries on the phone use your local date; just after midnight east of UTC they
  used to land on the previous day.
- Dark mode on the phone no longer shows white screens behind sheets.

## [0.25.2] — 2026-12-12

### Added
- **Screen clipping in the journal.** The scissors button in the journal's formatting
  toolbar (and Ctrl+Shift+S) now snips a screen region into an entry, as it already did
  for notes.

### Changed
- **Screen clips are always OCR'd**, in notes and the journal, whatever the auto-OCR
  setting. The recognised text is inserted as a quote with the clipped image embedded
  below it. If OCR finds no text or fails, the image is still embedded.
- **The snip crop view shows the captured screen at half size, centred** on a dimmed
  backdrop, instead of stretched across the whole window.
- **GNOME Wayland: a snip asks for the region only once.** When GNOME's own screenshot
  UI handles the capture, its selection is used directly instead of opening LifeLogr's
  crop view for a second selection.

### Fixed
- **Desktop: OCR works again in the installed app.** Tesseract crashed because it
  inherited the bundled backend's private libraries, and the error was misreported as
  "OCR language 'eng' isn't available". External tools now run with the system
  libraries, and OCR errors show Tesseract's real message.
- **Ctrl+Z right after opening an entry or note no longer empties it.** Undo now stops at
  the text the item was opened with, instead of restoring an empty body that the next
  autosave would keep.
- **An AI provider key that no longer decrypts no longer floods the log.** When a saved
  cloud key cannot be decrypted with this installation's key, every save of an entry or
  note used to append a full traceback (about 4 KB) to the desktop log. It is now a
  single line asking you to re-enter the key in Settings.

### Performance
- **Desktop: a smaller memory footprint.** Video tiles show a poster image instead of a
  video element, which used to load the whole playback stack into the window for one
  still. Grids and the timeline request a 320 px thumbnail, note previews use thumbnails
  instead of full-size images, and the backend is installed as files instead of
  unpacking itself into `/tmp` at every start.
- **Large photos take less memory to attach and to read.** JPEGs are decoded at the size
  they are shown at, at most two image jobs run at once, and OCR declines images over
  30 megapixels (larger ones are scaled down first when possible).

---

## [0.25.1] — 2026-12-08

### Fixed
- **Phone: photos taken in an entry or note are inserted again.** The capture used to fail
  with "command media upload not found". Photos are now stored on the phone, shown
  immediately, and sent to the desktop on the next sync, for journal entries and for
  notes.
- **Desktop: the Take-a-photo preview is live.** It used to freeze on the first frame and
  so behaved like an automatic capture. The webcam is now read by the local backend
  (`ffmpeg`, now a `.deb` dependency), and the shutter takes the current frame.

### Changed
- The Android app icon's tile is now dark teal.

---

## [0.25.0] — 2026-12-07

### Added
- **Take a photo straight into a journal entry or note.** A new camera button opens a
  live webcam preview on desktop and web (shutter, retake, 3-second self-timer, camera
  switch) and the system camera app on Android. The photo is embedded inline like any
  uploaded image.
- **Settings → Tags, a tag manager.** See every tag with its entry and note counts,
  filter and sort them, and add, rename, merge or delete tags, or delete all unused ones
  at once. Renames, merges and deletes keep the `#hashtags` in note text in step, so a
  change no longer undoes itself the next time a note is edited.

### Fixed
- Nested tags (e.g. from a Diarium import) now appear in the journal tag picker and the
  calendar/timeline tag filters; before, only top-level tags were listed.

---

## [0.24.3] — 2026-12-07

### Changed
- **Releases ship two installers: the desktop `.deb` and the Android APK.**
  The Linux AppImage is no longer built or published; install the `.deb`
  instead.

## [0.24.2] — 2026-12-07

### Fixed
- **Photos and other attachments now open on Android.** The phone never
  served attachment files to the app, so images, recordings and the viewer
  all failed — even for files sync had already downloaded. Attachments now
  load from the phone, and one that isn't on the phone yet is fetched from
  the desktop the first time you open it. Audio and video can be scrubbed.
- **Save to phone.** On Android the viewer's Download button did nothing; it
  now saves the file into **Download/LifeLogr**.
- **Sync → Download no longer stalls on one bad file.** A file that couldn't
  be downloaded stopped the whole batch, and because it was retried first
  every time, nothing after it ever arrived. Such files are now skipped (and
  retried next time), and the message says how many failed and why.
- The desktop no longer offers the phone files it can't use: attachments
  missing from its disk, and attachments it stores encrypted.
- Encrypting existing attachments (Settings) now records each file's new
  size, which the phone used to reject as a mismatch.

## [0.24.1] — 2026-12-07

### Changed
- **A calmer note editor on Android.** The editor is now just the title and
  your text under one slim bar. While you type, the title folds away and the
  formatting bar appears above the keyboard; it hides again when you stop.
  Pin, lock and **Add page** moved into the **⋯** menu, page tabs only appear
  once a note has more than one page, and **Linked from** shows in the
  preview. Text is larger (17px) with more line spacing and wider margins.

## [0.24.0] — 2026-12-07

### Added
- **Note links and backlinks.** Type `[[` to link to another note (with
  autocomplete); click a link to open it, or to create the note if it doesn't
  exist yet. A "Linked from" panel under each note lists the notes that link
  to it.
- **Quick switcher.** Press **Ctrl+P** in Notes to jump to any note by title
  or content, or create one from what you typed.
- **Side-by-side preview and outline.** Notes switch between Edit,
  Side-by-side and Preview, with an outline panel that jumps to headings.
  Checklist boxes can be ticked directly in the preview.
- **Notes autosave**, using the same interval as the journal. Turn it off in
  Settings → Editor.
- **List view for notes** with previews, dates, notebooks and tags, sortable
  by last edited, created or title.

### Changed
- **One menu for every action.** Right-click (or the "⋯" button) on a
  notebook, note or page tab for new, rename, colour, move, pin and delete.
  Notebooks can now be renamed.
- **Notes on Android:** preview rows, notebook chips (including Unfiled),
  long-press action sheets, notebook management, a formatting strip above the
  keyboard, and the back gesture closes the open note.
- Notes no longer need to be in a notebook.

### Fixed
- Choosing "None" as a note or notebook colour now clears it.
- A note opened straight into preview no longer appears blank for a moment.
- "New note" no longer drops unsaved edits to the current note.
- The Android app no longer shows AI, export, OCR and web-clip controls it
  can't use.

## [0.23.0] — 2026-12-06

### Removed
- **Event Scheduling, Tasks, the Stats dashboard and Read Aloud** were removed
  to keep LifeLogr a focused, lightweight journal + notes app. Existing events
  and tasks are **not deleted** — their tables stay untouched in your database
  (and in backups); they are simply no longer shown. The old read-aloud audio
  cache is cleared automatically on first launch to free disk space. Phones
  running an older LifeLogr keep syncing normally.

### Changed
- **Much smaller desktop download.** The bundled backend shrank by a third
  (66.6 MB → 44.6 MB): it no longer ships developer tooling, the
  text-to-speech stack, or the NumPy numerics library.
- **Voice notes are processed more simply.** Recordings still get rumble/DC
  removal and automatic level boosting for quiet microphones, but the
  background-hiss reduction step was removed along with NumPy. Voice notes now
  use the system `libsndfile1` library (installed automatically with the
  `.deb`; already present on standard Ubuntu desktops).

## [0.22.0] — 2026-12-04

### Added
- **Event Scheduling is now its own module.** Scheduling has a dedicated
  top-level destination in the sidebar, placed above Tasks. The month grid and
  the agenda (with its Grid/Agenda switch) have moved out of the Journal
  calendar into this module, and it hosts event creation/editing, double-click
  to create and go-to-date.

### Changed
- **The Journal calendar is entries-only.** Journal no longer renders event
  dots or the Entries/Events/Both layer toggle — all event scheduling lives in
  the Event Scheduling module.
- New sidebar modules slot into their designed position (above Tasks) even for
  users who have a customised navigation order, instead of being appended to
  the bottom.

## [0.21.2] — 2026-12-02

### Fixed
- **Tasks no longer vanish on boot (upgraded databases).** The boot-time
  cleanup of tables from removed features listed the modern `tasks` table by
  name, so every launch dropped and recreated it empty. Only the pre-2026
  legacy helper table is dropped now — task trees survive restarts.
- **Event notifications arm immediately.** An event created or edited while
  the app was open would not fire its notification until the next restart
  (jobs were only reconciled at boot). Every event change re-arms the
  scheduler now, and the offline catch-up sweep — which previously crashed on
  its first pending event and never ran — delivers notifications missed while
  the app was closed (within 24 h; older ones are marked delivered without a
  stale pop-up).
- **Opening a search result no longer risks unsaved edits** — the search
  palette raises the same "discard changes?" prompt as the calendar and
  timeline before switching to an entry or note.
- **Encrypted entries can no longer receive plaintext-derived AI output.**
  If an entry was encrypted (or deleted) while its background analysis was
  still queued behind other work, the queued job could write summary or
  sentiment data to it anyway. Enrichment now re-checks the entry's privacy
  flags immediately before every write.
- **Device-sync pulls were incomplete:** the incremental pull re-sent the
  first 50 rows on every request and never delivered rows past the first
  page. Pulls now walk a keyset cursor (`<timestamp>|<key>`) ordered by
  `(updated_at, id)`, and the synced tables gained the `updated_at` columns
  and indexes they were missing (schema v7).
- Event editor fields use theme-aware colours (readable in light mode), and
  the event/task editors are proper accessible dialogs (focus trap, Esc to
  close, focus restore).
- Editing a middle digit of the date field no longer jumps the cursor to the
  end of the field.

### Changed
- **Trash retention now applies to everything.** The daily sweep purges notes
  and tasks past the retention period too — previously their trash lived
  forever (only entries and events were swept).
- **Clearing a field is now explicit.** `PATCH` treats an explicit `null` as
  *clear this field* (an entry's title, mood or coordinates; a task's parent
  or its entry/note link; an event's recurrence), while an omitted field is
  left untouched — several of these fields could previously never be cleared
  at all.
- **Stats now include total words** — a maintained word count means the stats
  page (and a day's word total) no longer loads every entry body.
- Notes imports are size-capped (`413` over the limit, including
  decompression bombs inside zips) and spooled to disk instead of read into
  memory; read-aloud text is capped at 50,000 characters per request and ICS
  imports at 1 MB.

### Added
- **License:** LifeLogr is now explicitly **MIT-licensed** — a `LICENSE` file
  ships at the repository root.

## [0.21.1] — 2026-11-24

### Added
- **Agenda view and single date+time events:** the event editor takes a date,
  a start time and a duration instead of separate start/end fields; events
  render as colour dots (title on hover), and each event can carry a custom
  colour that its calendar chip uses.

### Fixed
- **Sync tombstone triggers broke deletes on tagged rows:** the boot migration
  installed `OLD.id`-based tombstone triggers on the composite-key junction
  tables (`entry_tags`, `note_tags`), so after migrating, *any* delete on them
  failed — Empty Trash, the retention sweep, and tag removal all errored on
  migrated databases. Triggers now use each table's real key column and are
  re-healed on every boot (databases self-repair at next launch, no manual
  step).
- Calendar header (month navigator ‹ ›) overflowed into the editor pane at
  narrow widths; controls now wrap into rows inside the calendar pane.
- Event editor field labels render white in dark theme.
- Strict-mypy clean across the sync module; docs version references match the
  release.

## [0.21.0] — 2026-11-24

The **Calendar & Tasks** release: reminders are gone — absorbed by calendar
events — and a hierarchical task tree joins the app.

### Added
- **Calendar events** — one-shot or recurring (daily/weekly/monthly/yearly
  with an interval, weekday selection and an end date), rendered as colour
  chips on the month grid with an Entries/Events/Both layer toggle. Each event
  can carry a custom colour, and an event with a notification time fires a
  desktop notification (missed ones are caught up on launch, within 24 h).
  ICS (iCalendar) import and export round-trips recurrence.
- **Tasks** — a hierarchical tree with Kanban stages (to-do / in progress /
  done), priorities, progress, due dates, quick-add, indent/outdent and
  drag-drop reorder/reparent. Deleting a task stows its whole subtree in the
  restorable trash; a task can link to an entry or a note.
- **Device-sync foundation (experimental, off by default)** — pairing plus an
  encrypted-session sync protocol served by a separate LAN listener
  (Settings → Devices).

### Changed
- **Reminders became calendar events.** On the first launch after upgrading,
  active reminders migrate into events (recurring reminders become recurring
  events, one-shot ones become one-time events with a notification time);
  deactivated reminders are dropped.

### Removed
- The reminders module — API, store and view. The old `/reminders` route
  redirects to Tasks.

## [0.20.0] — 2026-11-23

*(Never released — no 0.20.x tag or build exists; the version jumped from
0.19.1 straight to 0.21.0. The work below landed on `main` during that window
and shipped with 0.21.0; it is recorded here so the window isn't silent.)*

### Added
- **Device-sync engine (desktop side)** — pairing with rate-limited
  proof-of-knowledge, an AES-256-GCM session envelope, delta pulls with a
  cursor, a media-transfer endpoint and per-device revocation, served by a
  separate LAN listener that is off by default.
- **A mobile companion prototype** — an Android (Tauri v2) shell around the
  shared frontend with an on-device SQLite store, media pipeline, local
  notifications and an app lock. It was removed from the repository again
  before any release; the sync engine stays.

### Changed
- Reminders gained a one-shot form (an event date fires once, then the
  reminder auto-pauses) — superseded by calendar events in 0.21.0.

## [0.19.1] — 2026-11-20

### Fixed
- **Production-readiness audit fixes.** The three blocker-class items: import
  parsing no longer blocks the event loop (a large import could freeze the
  app — and the window-close guard would then kill the backend mid-import);
  boot snapshots are now always taken (the old size/page-count fingerprint
  skipped same-size edits, so the "newest good snapshot" could be weeks old);
  and the weekly integrity restore no longer swaps the database under running
  writers. Plus: per-record import rollback, atomic media restore, scoped
  Tauri filesystem permissions, a sweep for orphaned export/backup staging
  files, uploads spooled under the data directory instead of system tmpfs,
  strict-origin protection for the settings and AI-provider endpoints,
  storage-relocate re-staging the database, OAuth callback guards, and frozen
  lockfile installs in CI and the packages.

## [0.19.0] — 2026-11-20

### Added
- **Merge same-day entries** from the calendar's day picker: bodies join
  chronologically, tags union, media/recordings/events re-point to the
  surviving entry, and the source entries move to trash (encrypted entries
  are excluded — ciphertext can't be concatenated).
- **Notes can be nested under other notes** — the sidebar renders one tree
  per section; nesting a note re-files it under its parent, with the same
  cycle guard as folders.

### Fixed
- **`.diary` exports now preserve the source entry identity.** Date-derived
  ids made every exported entry look new, so re-importing LifeLogr's own
  `.diary` backup duplicated the journal instead of reconciling it.

## [0.18.1] — 2026-11-20

### Added
- **Large imports and exports stream through the desktop shell** (Rust)
  instead of buffering whole archives in memory.

### Fixed
- The journal timeline loads thumbnails, not full-size media files.
- Bulk entry deletion now cascades child rows before the trash purge
  (previously a purge could fail on entries with media or recordings).
- CI runs are hermetic, and the Linux build job installs its system
  dependencies explicitly.

## [0.18.0] — 2026-11-18

*(No changelog entries were recorded for the 0.17.0–0.17.7 releases; this
section picks up from 0.16.0.)*

### Changed
- **Lightweight pass — boot proportionality:** the boot preflight now runs a
  fast `PRAGMA quick_check` instead of a full `integrity_check` (escalating to
  the full check only when the quick check flags a problem), a full integrity
  scan runs weekly (Sundays 04:00) with automatic recovery from the newest
  intact boot snapshot, and the broad startup-integrity battery (DB structure,
  FTS, encryption-key canary, pool, data dir) is deferred to a ~60 s post-boot
  job — boot no longer blocks on it, findings surface in
  **Settings → Data → Maintenance**.
- **Lightweight pass — bounded renderer & cache:** the media lightbox serves
  `/thumb` images while the displayed size is ≤ 2× viewport (full resolution
  only on zoom-to-100 % or download); the media timeline decodes video
  first-frame thumbnails only for the ~12 tiles near the viewport; embedded
  images per open editor are capped with placeholder-until-visible loading;
  all `URL.createObjectURL` sites are revoked on unmount via a shared helper;
  the semantic cache stores embeddings as float16 blobs with a pure-Python
  cosine (bounded memory, identical top-k results).
- **Lightweight pass — packaging diet:** the bundled sidecar restricts PIL
  format plugins to the formats LifeLogr actually accepts (PNG/JPEG/WebP/
  BMP/TIFF/GIF/MPO) and drops ImageCms/ImageFont, so freetype/littlecms leave
  the bundle; `psmisc` moved from deb `Depends` to `Recommends` with a
  graceful-degrade port-recovery chain (fuser → pkill → lsof) in the desktop
  shell; frontend `dist` slimmed (Map bundle removed, memorial image
  lazy-loaded).
- **Notes now confirm before discarding:** switching to another note with
  unsaved edits asks "Discard them and switch?" instead of silently dropping
  them, and opening Notes lands on the most-recently-edited note instead of
  auto-creating a fresh blank note every time.
- **AI editor tools were consolidated** to six registry tools — rewrite,
  summarize, expand, shorten, title, translate (with `summarize`/`rewrite`
  accepting a `mode` parameter).

### Fixed
- **Reopening the app no longer duplicates today's entry.** The auto-opened
  editor defaulted to a *new* entry without resolving the one already saved
  for today, so typing appended a second entry for the same date (the
  calendar's click path already resolved; the default-open path didn't). The
  default-open now adopts the existing entry — unless you explicitly clicked
  "New entry" or already started typing.
- **A pristine, never-saved draft now shows "Unsaved draft"** in the status
  bar instead of the misleading "All changes saved" (e.g. the prefilled
  template on a fresh day — nothing was persisted).
- **The Expand AI tool no longer produces purple prose.** Its prompt asked
  for "vivid detail, sensory description, and emotional depth", which read
  as AI parody on private journal text ("reverberate through my very
  being"); it now asks for restrained, grounded elaboration in the author's
  own voice, ~30% longer.
- **The health banner no longer blocks clicks** on controls it overlaps (it
  physically covered the "New entry" toolbar button): it now sits below the
  toolbar row, and warnings (not errors) self-dismiss after 15 seconds. Its
  "View" link lands on Data → **Maintenance**, where the findings are listed.
- **The startup dedication splash no longer gates the app for 10 seconds** —
  the hold is now 3.5 s, and it stops intercepting clicks while fading out.
- **What's New shows only released versions' notes** — the `[Unreleased]`
  changelog section is no longer leaked into the first-run dialog, and the
  dialog is suppressed entirely when no build-time version is injected.
- Notes empty state on a fresh workspace now offers **"Create your first
  notebook"** (opening the inline notebook input) instead of dead-ending with
  a "create a notebook first" toast; also fixed a latent focus error it
  exposed.
- Reminders empty state is hidden while the create form is open, instead of
  contradicting it.
- Calendar month-navigation buttons are now labelled for screen readers
  ("Previous month" / "Next month"), and the Notes view root is
  Transition-friendly again (route-fade animation works; Vue warnings gone).

### Performance
- The Edge TTS voice list is cached server-side for 24 h instead of being
  re-fetched (~500 ms) on every Settings open.

## [0.16.0] — 2026-11-09

### Changed
- **Linux-only packaging:** the Windows/macOS build jobs, MSI/DMG targets and
  their icon sets are gone; releases are the .deb and AppImage only.
- Media-heavy exports (HTML, markdown, Day One, native archive, .diary) are
  built streaming to disk instead of in memory — large journals no longer risk
  out-of-memory failures during export.

### Fixed
- Switching entries while an autosave was pending could overwrite the new
  entry with cleared content. Fixed, with a regression test.
- The app now hard-fails with a clear dialog if another program is squatting
  its backend port, instead of silently sending journal content to it.
- Closing the app via logout, `systemctl stop`, or `kill` now shuts the
  backend down cleanly (previously only the window close did).
- Malformed search/list filters (bad dates, months, tag ids) return a proper
  validation error instead of a server error.
- Deleting attachments, restoring from the trash, and disabling auto-backup
  now surface errors instead of failing silently.
- The Obsidian vault export endpoint works again (it was shadowed by another
  route and never reachable).

## [0.15.0] — 2026-11-08

### Added
- **Backup integrity manifest + verify.** Every archive now carries
  `manifest.json` (format, app version, per-member size + sha256, totals), written
  as members are hashed — no second pass over the data. Restore verifies it
  **before** extracting or swapping, so a truncated download or a bit-rotted file
  can never replace good data; a failure names the offending member. Legacy
  archives without a manifest still restore, with a warning. New
  `POST /backup/verify` and a **Verify** button in Settings → Backup check an
  archive without restoring anything.
- **Fill missing titles** (Maintenance): preview how many untitled entries would gain
  a title from their first meaningful line, then apply. Never overwrites an existing
  title, and refreshes the sync fingerprint so a later Diarium pull does not read the
  backfill as a local edit.
- **Recovery kit** (Settings → Data → Security): wraps the encryption key
  under a passphrase or a generated 24-character recovery code and saves
  `lifelogr-recovery.json`. Import verifies the key against a stored
  credential and an encrypted attachment before installing it — a kit from a
  different installation is refused, and replacing an active key always asks
  for confirmation. Settings shows a warning while encryption is in use
  without a kit. Losing `SECRET_KEY` loses stored cloud credentials and all
  encrypted attachments — this is the way back.
- **"Encrypt attachments of encrypted items"** (Maintenance): migrates media
  that predates the encryption feature. Previews first (counts + bytes), is
  resumable, atomic per file, and never deletes the only copy — a failed file
  stays untouched and is named in the report. Also cleans plaintext
  thumbnails that predate the encrypted thumbnail cache.
- **Share exports omit attachments of encrypted entries** (HTML, markdown,
  Diarium, Day One): exporting a decrypted attachment alongside its
  passphrase-encrypted body would leak exactly the content that was hidden.
  The native archive (`/export/archive`, backups) still carries them **as
  ciphertext** so restore keeps working. HTML and PDF exports now also say so
  inline on the encrypted entry (matching the markdown frontmatter note).
  See `docs/SECURITY.md` for the full what-is/isn't-encrypted picture.
- **Manual note & notebook ordering in the Notes rail.** Drag a note to the top
  or bottom edge of another note in the same list — an insertion line appears and
  the drop reorders the list (remembered per list, pinned notes still first).
  Notebooks reorder the same way between siblings; the middle of a row still
  nests into it. Reordering is one batch call to the new
  `POST /notes/reorder` / `POST /notes/folders/reorder` endpoints. Lists that
  were never reordered keep the recent-first behaviour.
- **Preview media cap**: a preview renders at most 12 inline images/videos, with a
  "Show N more" control — the second half of the blank-screen memory fix.
- **New images insert at ≤ 480 px wide** (aspect preserved) instead of full bleed;
  the resize grip grows them again.
- **"Move to…" menu on notebook rows**, excluding the notebook and its descendants —
  the keyboard/pointer equivalent of the drag-and-drop move.
- **The voice recorder is reachable in focus mode** (floating button; the controls
  bar stays hidden).
- **Drag-and-drop in the Notes rail.** Drag a note onto a notebook to file it, or
  onto **Unfiled** to un-file it; drag a notebook onto another to nest it, or onto
  the **Notebooks** header to return it to the top level. The drop target is
  highlighted, and a move that would create a cycle (a notebook into itself or one
  of its descendants) is rejected with a toast — instead of the backend's silent
  no-op. Resolution logic lives in `composables/useNotesTreeDrag.ts` and is unit
  tested (15 cases).
- **Renderer error reporting + a view error boundary.** A crashing component used
  to unmount its subtree and leave an empty panel with no trace (the "screen goes
  blank" report). Views are now wrapped in `ErrorBoundary` (message, Reload, Copy
  details), and Vue/window/unhandled-rejection errors are logged via
  `POST /api/v1/system/client-errors` — message/stack/component/view only, query
  strings stripped, deduplicated and rate-limited. Entry text is never sent.
- **Notebook & note colour labels.** The `Note.color` / `NoteFolder.color` columns
  existed but nothing in the UI used them. Notebooks now show a colour stripe and
  notes a dot (a note inherits its notebook's colour), both set from a swatch picker
  in the notebook row and the note editor. Eight palette tones are contrast-checked
  against both themes, and the colour name is part of each row's accessible name.
- **Auto-title from the first line.** An empty, untouched title is filled from the
  body's first meaningful line on save (headings, list/quote markers, links, images
  and inline markdown stripped; 120 chars, word-boundary truncation). A typed or
  deliberately cleared title is never overwritten. `Auto:` chip applies the
  suggestion immediately; toggle under Settings → Appearance.
- **Visible resize grip for embedded media.** WebKit renders no affordance for the
  CSS `resize: both` corner, so pasted images looked un-resizable even though the
  mechanism worked. Both editors now show a corner grip + live size chip, with
  keyboard resizing (arrows, `Shift` = larger step).
- **Day One ZIP export — the push half of Diarium sync.** New
  `GET /entries/export/dayone-zip` (and a *Day One ZIP (Diarium push)* row in
  Settings → Export) writes `Journal.json` plus `photos/<md5>.<ext>`, the shape
  Diarium's **Migrate from other app → Day One** imports *with* attachments
  (it resolves each file by the md5 in its name). `scope=new` (default) exports
  only entries Diarium lacks — nothing that came from Diarium, and nothing on a
  day it already holds — while `scope=all` is a full one-way archive. Encrypted
  entries are skipped and counted in the ZIP's metadata.
- **Repeatable Diarium pulls (merge-mode import).** Imported `.diary` entries now
  keep the source's own identity (`DiaryEntryId` in `entries.external_id`) and a
  text fingerprint (`sync_hash`), so re-importing a newer backup reconciles with
  the rows already here instead of appending copies of them. Attachments are
  matched by content hash: a partially lost entry is repaired, an unchanged photo
  is not duplicated. Local edits win over a pull and are reported as a conflict
  (`conflicts` in the response). `POST /entries/import/file?mode=append` keeps
  the old always-insert behaviour. Run `make test` → `test_import_diarium_merge`.

### Changed
- **Attachments of encrypted items can now be encrypted at rest**
  (`ENCRYPT_MEDIA` rollout flag, default off). When enabled, uploads attached to
  an encrypted entry or note are stored as chunked AES-256-GCM blobs (1 MiB
  chunks, random nonce prefix, storage path bound as AAD — see
  `docs/design/media-encryption.md`), so a photo in a private entry is no
  longer a decodable file on disk or in backups. Serving decrypts on the fly:
  `/file` honours HTTP Range requests by decrypting only the chunks the range
  overlaps (video seeking stays cheap), `/thumb` keeps an **encrypted**
  thumbnail cache (`.webp.llm1`) and serves decrypted bytes, and OCR reads
  plaintext from memory only. A blob that fails authentication (wrong key,
  tampering, copied paths) returns **409** and is never deleted or
  overwritten. Existing plaintext media migrates via the upcoming Maintenance
  action.
- **Closing the app no longer blocks the UI.** Teardown moved off the event loop
  onto a worker thread (hide window → bounded stop → exit), SIGTERM goes to the
  PID that owns the backend port instead of a `pkill -f` name match, and the
  backend's own teardown shares a 2 s deadline. If a backup/import/restore is in
  flight, the app shows a "Finishing backup…" dialog and waits for it (up to
  120 s, cancellable) instead of truncating the archive.
- **The voice-memo mic moved into the editor's bottom bar**, next to the read-aloud
  speaker, replacing the floating corner button. The recording pill (meter, timer,
  Stop) stays a popover above the bar.

### Fixed
- **Resizing a downsized image now persists.** The preview renders media at
  ≤ 640 px from the thumbnail endpoint, but the rewrite dropped the image's
  size from the URL — so the resize grip started from the wrong size and a
  settled drag could never find its markdown token to save into. The thumbnail
  URL now carries the `?w=&h=` query (the backend ignores it) and the size
  writer matches the body's file URL through it.
- **Screen snip works on Wayland.** `xcap` needs `zwlr_screencopy_manager_v1`,
  which GNOME does not implement, so capture always failed with "Cannot find
  required wayland protocol". Capture now goes through
  `org.freedesktop.portal.Screenshot` (v2) on Wayland, falls back to the
  interactive portal selection and then `gnome-screenshot`, and only uses xcap on
  X11. The error toast names the path that actually failed.

## [0.14.1] — 2026-10-28

No changelog entries were recorded for this release.

## [0.14.0] — 2026-10-27

### Changed
- **Preview images load a ≤640 px thumbnail** (`/media/{id}/thumb`) unless the
  body encodes an explicit `?w=&h=` size, and render with `loading="lazy"` /
  `decoding="async"`. Full-resolution decodes of media-heavy entries were the
  main driver of WebKitWebProcess memory growth on the desktop build.

### Fixed
- A `.diary` entry with only a heading and an empty body (Diarium anniversary /
  event entries) is imported instead of being dropped as empty noise.

## [0.13.1] — 2026-10-26

No changelog entries were recorded for this release.

## [0.13.0] — 2026-10-25

No changelog entries were recorded for this release.

---

## [0.12.0] — 2026-10-25

### Added
- **Media-aware export/import.** New native **Archive ZIP** export
  (`/entries/export/archive`) carries entries together with their media files
  (`lifelogr.json` + `media/`); importing it recreates the media rows and
  rewrites the body's `/api/v1/media/{id}/file` links to the new ids. The
  `.diary` export now embeds attachments as real Diarium Media rows (blob +
  name + order, Type mapped image/audio/document/video), and importing a real
  Diarium backup extracts those blobs into LifeLogr — photo-only entries (no
  text) are no longer dropped. The Markdown ZIP export lists each entry's
  media in its frontmatter, and re-importing the ZIP re-attaches the files
  with the same link rewriting.

### Fixed
- **Cloud-backup OAuth failed on any port other than 18765.** The loopback
  redirect URIs for Google Drive / Dropbox / OneDrive / Box were hardcoded to
  port 18765, but dev launches the backend on a free port — the consent
  screen sent the browser somewhere nothing listened. The redirect URI is now
  derived from the request host (loopback-gated, so a spoofed Host header
  can't redirect the authorization code off-machine) and the token exchange
  reuses the identical URI. Unchanged for the packaged desktop app.
- **Google Drive connect died with `redirect_uri_mismatch` on Web-type OAuth
  clients.** Desktop-type clients accept any loopback port; see the setup docs
  for creating the right client kind.
- **Saving cloud-backup settings showed "Internal server error" when
  `SECRET_KEY` was still the shipped default.** The deliberate
  credential-encryption refusal now surfaces as a 400 with the actual
  remediation ("Set a SECRET_KEY in .env") instead of an opaque 500.
- **Diarium compatibility, verified against the shipped app.** The `.diary`
  export now builds the exact six-table schema extracted from the Diarium
  3.3.12.0 binary (previously `Tags.Type` — a NOT NULL column — was missing,
  and unrated latitudes were written as NULL into NOT NULL columns), so the
  file passes Diarium's backup restore. Added a **Daylio-format CSV export**,
  Diarium's documented migration import (Settings → Database → Migrate from
  other app → CSV; `great` maps to Daylio's `rad`). The `.diary` importer now
  understands real Diarium backups (imports tag + person tags, skips tracker
  tags) and the JSON importer accepts Diarium's capitalized, tick-keyed entry
  shape. The JSON-export docstring no longer claims Diarium can import it.

---

## [0.11.0] — 2026-10-18

A security, correctness, and durability pass across the whole codebase
(~110 findings from a four-track audit; see `docs/audit-2026-10-18.md`).

### Security
- **HTML exports are no longer an XSS vector.** Exported HTML escapes raw
  markup and user fields, and downloads as an attachment with a sandboxing
  CSP — imported journal content can no longer execute script when the
  export is opened.
- **The desktop webview can no longer run arbitrary programs or read
  arbitrary files.** Tauri shell/fs capabilities are scoped; permission
  requests (camera, geolocation, …) are denied by default — only microphone
  capture is granted, and WebRTC peer connections are off.
- **The local API validates the `Host` header** (defeats DNS-rebinding
  reads) and supports an optional `API_TOKEN` for deployments that want
  bearer auth on every `/api` call.
- **Cloud AI consent.** Pointing Ollama at a non-loopback host now requires
  an explicit confirmation, since that URL receives journal text.
- **Read-aloud is now in the egress report.** The Privacy tab no longer claims
  it lists every off-device surface while silently omitting Edge TTS (which
  sends the text being read to Microsoft).
- OAuth sign-in flows (Drive/OneDrive/Dropbox/Box) use **PKCE**, and
  consent-denied redirects show a proper error page.
- "Encrypt selection" now uses the **salted scrypt v2** key derivation
  (legacy blobs still decrypt), and encrypting an entry deletes its
  semantic embedding so locked content stops being similarity-searchable.
- Credentials are never encrypted under the shipped default `SECRET_KEY` —
  that configuration now fails loudly instead of warning.

### Fixed
- **Multi-tag list filters actually filter.** Tag-id lists now reach the
  entries/notes list endpoints in the comma-separated form the backend parses
  (previously they were sent as repeated params, which the backend silently
  reduced to one tag), the global search store's mood filter is no longer
  dropped before it reaches the API, and selecting a very long passage before
  running an AI tool shows a clear message instead of a raw 422.
- **Restores can no longer resurrect pre-restore data** via stale SQLite
  WAL sidecars; backups that bundled a WAL now restore with it.
- **Exports no longer lose entries**: markdown filenames include the entry
  id so same-day entries don't overwrite each other, and tag filters no
  longer duplicate entries (or inflate totals) when an entry matches two
  selected tags.
- **Imports keep their tags and GPS coordinates**, stream to disk with a
  size cap instead of loading whole archives into memory, and report why
  individual records were skipped.
- **Cloud backup uploads/restore were broken at runtime** (blocking file
  handles handed to the async HTTP client) — now streamed, with Drive
  using resumable uploads for large archives and old cloud backups pruned
  to a configurable retention.
- A failed cloud restore no longer reports "Restore failed" after
  succeeding (and 409 is no longer the answer to every failure class).
- Failed note saves are no longer silent — store errors surface as toasts.
- Unsaved note edits now prompt before navigation discards them.
- Voice-memo playback works in the packaged desktop app again (media URLs
  were relative to the wrong origin).
- The sidebar view and the URL can no longer disagree (Back/Forward,
  search/Timeline jumps).
- Deleted entries are no longer read aloud, and encrypted entries no
  longer read base64 ciphertext aloud.
- Docker deploys actually boot: the database volume mount, the missing
  media/data env, and a nonexistent dependency extra are fixed; images get
  a healthcheck and exclude dev state.
- Search stays responsive when Ollama hangs (short embed timeouts,
  single-flight); a model swap no longer 500s every semantic search; the
  search index self-heals content drift, and its triggers are no longer
  rebuilt on every app start.
- Journal exports, media compression, encryption, and storage relocation
  no longer freeze the whole app while they run (moved off the UI/API
  thread); video playback now supports seeking.

### Removed
- **The dedication splash no longer plays music.** The memorial tab and
  startup splash are unchanged — only the audio (and its bundled track) is
  gone, so LifeLogr no longer spawns a system audio player or ships an MP3.

### Changed
- Semantic/hybrid search reports accurate totals; semantic-only search
  skips notes/reminders that have no embeddings.
- Missing foreign-key indexes added (media, recordings, note media,
  prompts, backups) — faster pages as libraries grow.

---

## [0.10.1] — 2026-08-07

### Changed
- **Calendar: double-click to open.** Single-clicking a date now just selects
  (highlights) it; double-click opens the journal for that date — one entry
  opens it, several show the picker, and an empty date opens a new-entry editor.
  (Previously a single click opened immediately.)

---

## [0.10.0] — 2026-08-06

### Added
- **Auto-OCR toggle.** A new **Settings → Appearance → "Auto-OCR images"** switch
  controls whether images you add (attach, paste, drag-drop, or screen-snip) are
  OCR'd automatically. **On** (default) extracts the text and inserts it alongside
  the image, as before; **Off** embeds images as-is with no OCR — useful when you
  want to keep an image as a picture rather than text. The manual "Extract text"
  action on any image still works in either state.

---

## [0.9.0] — 2026-08-06

### Added
- **OCR language selection.** Image text extraction (Tesseract) now runs in the
  language you pick under **Settings → Appearance → "OCR language"**. English
  (`eng`) and Tamil (`tam`) ship with their data packs; the code is whitelisted,
  so an unknown/garbage value is rejected cleanly instead of being passed to the
  binary.

### Fixed
- **OCR error reporting.** When tesseract runs but a language's trained data
  isn't installed, you now get a clear, language-specific message naming the pack
  to install (e.g. `tesseract-ocr-tam`) — not a generic failure.

---

## [0.8.0] — 2026-08-04

A release centered on **tagging that stays out of your way** and **database
durability**.

### Added
- **Inline hashtag tagging.** Tags now live in your text: type `#hashtag` anywhere in
  an entry or note and it becomes a tag, with **autocomplete** as you type `#` in both
  editors. Tags are derived server-side from the `#tokens` in the body
  (`services/hashtag.py`) and synced on save — so adding, renaming, or removing a
  `#tag` in the text is all you ever do (editor-sent tag ids are ignored on save).
- **Nested note folders.** `NoteFolder` now supports sub-folders (with an acyclic
  re-parenting guard) for deeper organization in the Notes tree.
- **Boot-time DB snapshot + integrity auto-recovery.** Before migrations run, the app
  takes a rotating `lifelogr.db.boot-bak-*` snapshot; if `PRAGMA integrity_check` fails
  at boot, the newest good snapshot is restored automatically and the corrupt file is
  quarantined — your journal survives a botched migration or a crash mid-write.

### Changed
- Diagnostics panel restyled with proper light/dark color tokens.

### Fixed
- **Version parity:** `APP_VERSION` in `config.py` now tracks the other three version
  sources (pyproject / Cargo / tauri.conf), so the in-app About version can't drift.

---

## [0.7.1] — 2026-07-27

A major release focused on **AI choice, privacy transparency, encryption strength,
and reliability** — backed by a large test-coverage and CI expansion under the hood.

### Added
- **Multi-provider AI.** Beyond local Ollama, connect any OpenAI-compatible cloud
  provider — **OpenAI, Groq, OpenRouter, Kimi (Moonshot), Google Gemini**, or a
  **Custom** endpoint — and choose which is active. **Ollama stays the automatic
  fallback** if the active provider is unreachable. API keys are AES-GCM encrypted at
  rest and never returned by the API. *(Settings → AI)*
- **Privacy tab + data-egress report.** A new *Settings → Privacy* tab shows,
  surface-by-surface, exactly what leaves your device (AI tools, embeddings, cloud
  backup, web-clip, OCR) and flags when a cloud AI provider is active. Powered by
  `GET /system/egress-report`.
- **Stronger entry/note encryption.** New passphrase-encrypted items now derive their
  key with a **memory-hard scrypt KDF** (AES-256-GCM, per-item salt), making brute-force
  of short passphrases far more expensive. Legacy items still decrypt.
- **Cloud backup providers (OAuth).** Connect **Google Drive, OneDrive, Dropbox, or
  Box** via loopback OAuth sign-in (callback on `127.0.0.1:18765`), or **WebDAV /
  Synology NAS** with manual credentials. Tokens are encrypted and auto-refreshed.
- **Diarium interop.** Import from and export to Diarium — including the native `.diary`
  SQLite format, plus JSON and Markdown-ZIP archives.
- **Startup integrity battery + self-heal.** On boot the app runs a broader integrity
  check (DB structure, FTS, encryption key) and self-heals where it can; a Diagnostics
  panel exposes maintenance actions.
- **Rebuild search index** endpoint + Diagnostics button, with idempotent FTS
  repopulation.
- **Tag typeahead picker** in the entry editor.
- **Notes import/export** in Markdown ZIP, JSON, and HTML.

### Changed
- **Settings redesigned** from 8 tabs down to a cleaner set (Appearance, AI, Data,
  Backup, Privacy, Dedication, About).
- **Performance:** lazy-loaded `fpdf2` (−~450 ms startup, −~32 MB RSS), split vendor
  chunks (entry bundle 209 KB → 134 KB), virtualized list views, body-snippet
  projection on list/search queries, and SQLite tuning (4 MB cache, capped WAL
  autocheckpoint, **incremental `auto_vacuum`** with a daily vacuum maintenance job).
- Background sync/AI pollers now **pause when the window is hidden**.
- Desktop sidecar now **loads `.secret_key`** and uses a larger SQLite pool (fixes
  desktop-only decryption failures).
- Greyer theme background with enhanced text visibility.

### Fixed
- **Backup-restore path-traversal** hardened on both the restore and import paths.
- **Full-text search works in the packaged desktop app** — the `pysqlite3` swap resolves
  the FTS5 qualified-column bug that previously forced skipping FTS in frozen builds.
- FTS triggers made **restore- and encrypt-safe** (ciphertext is never indexed; undelete
  re-indexes plaintext).
- Web-clip **SSRF hardening**: internal/loopback IPs blocked, DNS-rebinding guard,
  re-validated on every redirect hop.
- SQLite reliability: no re-`SET auto_vacuum` per pooled connection; cursor/`fetchone()`
  fix for `pysqlite3`; reduced write-lock contention.
- Desktop NoteEditor `Ctrl+V` text paste.

### Security
- Memory-hard scrypt KDF for passphrase encryption (see Added).
- Cloud-AI egress made explicit and auditable (Privacy tab + egress report).
- Credential encryption upgraded to HKDF (v2); legacy v1 tokens auto-migrate on write.
- SSRF guards on web-clip; tar extraction uses PEP 706 `filter="data"`.

### Removed
- **Scoped to journaling + notes.** The app is now focused on the journal and notes
  experience. The **Email, Contacts, Dashboard, and Schedule/Tasks (Google
  Calendar/Tasks sync)** surfaces have been removed. *(Reminders, Tags, Media,
  search, and cloud backup remain.)*

### Quality & CI
- Major **test-coverage expansion**: backup cloud-restore orchestration, Dropbox/Box
  token-refresh contracts, AI provider connection/model-list error paths, search-index
  rebuild idempotency, and the Diarium `.diary` export endpoint.
- New **CI gates**: a coverage floor, **version-parity** check across the four version
  sources, **cargo-check** for the Tauri shell, **vitest** wired into CI, cached Rust
  builds, and **macOS-Intel** release builds.
- Code-health refactors: shared OAuth HTTP-client base, extracted `cron_utils`
  (cron→occurrence math), `importers/` and `export_service` packages, a shared OAuth
  callback base, and FTS-query escaping.

---

## [0.7.0] — 2026-07-17

### Added
- **Screen-snippet + web-clip with OCR (Notes).** Snip a region of your screen
  (`Ctrl+Shift+S`, desktop) or clip a web page, embed it as a picture, and **OCR the
  text** straight into the note — instantly searchable.
- **Manual save for Notes** (autosave off); opening Notes creates a fresh blank note,
  ready to write or clip.

### Fixed
- Web-clip **SSRF** redirect and DNS-rebinding protection.

---

## [0.2.1] — 2026-06-24

### Added
- **Reminders now fire automatically.** Per-reminder scheduling via APScheduler,
  reconciled with the database on startup and after every change, plus an
  offline catch-up sweep for reminders whose time passed while the app was down.
- **Entry restore.** Soft-deleted entries can be restored via
  `POST /entries/{id}/restore`; the FTS search index is re-populated correctly.
- **Structured health check.** `/health` now reports `database`, `fts`,
  `scheduler`, and `ollama` status independently.
- **Credential migration.** Backup credentials auto-upgrade from the legacy v1
  token format to v2 (HKDF) on write; new maintenance endpoint
  `POST /backup/config/migrate-credentials`.
- **"What's New" tab** and **"Check for updates"** affordance in Settings.
- `make bump V=x.y.z` target to keep all four version locations in sync.

### Changed
- **About UI redesigned:** hero card with logo, version badge, feature
  highlights, and a prominent full-width dedication memorial.
- About tab version is now injected at **build time** (`VITE_APP_VERSION`),
  so it always matches the installed `.deb` exactly.
- GitHub links now point to `github.com/emeeran/LifeLogr`.
- Rate limiting is now scoped to production deployments only (desktop no longer
  self-throttles its own background enrichment).
- Request-logging middleware skips noisy `/health` / static paths.

### Fixed
- **Backup restore symlink-traversal vulnerability.** Tar extraction now uses
  `filter="data"` (PEP 706), neutralising symlink/hardlink escapes on both the
  restore and import paths.
- **Full-text search works again in the packaged desktop app** — FTS5 setup no
  longer skipped in PyInstaller builds (the `pysqlite3` swap resolves the
  qualified-column bug that motivated the skip).
- **Production `SECRET_KEY` validation** now correctly fires for server
  deployments even when `DATA_DIR` is unset.
- FTS triggers made restore-safe: the update trigger is a guarded delete+insert,
  and a new restore trigger re-indexes entries on undelete.

### Removed
- Dead Alembic scaffolding (7 migrations + env) that drifted from the inline
  migration system. `_migrate_schema` is now the single canonical path.
- 33 MB compiled sidecar binary committed to git history (now gitignored; built
  fresh by CI / `make build-sidecar`).

---

## [0.2.0] — 2026-05-27

### Added
- **AI tool registry** — the editor's AI tools (rewrite, summarise, grammar,
  tag suggestions, reflection prompts, writer's-block helper, and more) are
  defined once in `aiToolRegistry.ts` and served by a single generic
  `POST /ai/tool/{tool_id}` endpoint.
- Unified AI drawer, right-click context menu, and `useAiTools` composable all
  iterate the registry — no per-tool boilerplate.

### Changed
- Rebranded as **LifeLogr**.

---

## [0.1.x] — 2026-05

### Added
- Versatile, offline-first journaling with markdown support.
- Media attachments, voice recording with local Whisper transcription, and
  Tesseract OCR.
- Local AI-assisted grammar checking, mood insights, and semantic vector search
  via Ollama.
- End-to-end encrypted cloud sync (Google Drive, WebDAV, Mega).
- Automated backups with retention, calendar/timeline/map views, and tags.
