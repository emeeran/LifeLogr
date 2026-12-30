# LifeSuvadi — User Manual

> **Local-first journaling for Linux (Ubuntu 24.04).**
> Your data stays on your machine. AI runs locally via Ollama by default; OCR via
> Tesseract. Cloud AI and cloud backup are strictly opt-in.

*Version 0.31.1*

---

## Table of Contents

1. [Getting Started](#1-getting-started)
2. [Interface Overview](#2-interface-overview)
3. [Desktop vs Web — Which Build Are You In?](#3-desktop-vs-web--which-build-are-you-in)
4. [Journal Entries](#4-journal-entries)
5. [Notes Mode](#5-notes-mode)
6. [Clipping & OCR (Screen-Snip / Web-Clip / Image Upload)](#6-clipping--ocr-screen-snip--web-clip--image-upload)
7. [Voice & Video Clips](#7-voice--video-clips)
8. [Templates](#8-templates)
9. [Tags](#9-tags)
10. [Markdown Reference](#10-markdown-reference)
11. [Search](#11-search)
12. [Calendar & Timeline Views](#12-calendar--timeline-views)
13. [Media & Attachments](#13-media--attachments)
14. [AI Writing Assistant](#14-ai-writing-assistant)
15. [Daily Writing Prompts](#15-daily-writing-prompts)
16. [Encryption](#16-encryption)
17. [Trash & Retention](#17-trash--retention)
18. [Data — Export & Import](#18-data--export--import)
19. [Backup & Cloud Sync](#19-backup--cloud-sync)
20. [Privacy & Data Egress](#20-privacy--data-egress)
21. [Settings](#21-settings)
22. [Scribble Pad & Zen Mode](#22-scribble-pad--zen-mode)
23. [Keyboard Shortcuts](#23-keyboard-shortcuts)
24. [Troubleshooting](#24-troubleshooting)
25. [Data, Privacy & File Locations](#25-data-privacy--file-locations)

---

## 1. Getting Started

### System requirements
- **Linux:** Ubuntu 24.04 LTS (or equivalent modern distro), Python 3.11+ (web build only), glibc.
- **Optional, for AI/OCR:** [Ollama](https://ollama.com) (text AI), Tesseract (OCR — auto-installed by the `.deb`).
- A working microphone (for voice clips).

### Install the desktop app (Tauri)
A native window with everything bundled. **Required if you want screen-snipping.**
```bash
sudo dpkg -i LifeSuvadi_0.31.1_amd64.deb
sudo apt-get install -f
```
Launch **LifeSuvadi** from your app menu.

### Install the web app (browser)
Lighter; the backend serves the app and you use it in a browser tab. The Python
virtualenv is built on your machine during install (needs network).
```bash
sudo dpkg -i lifelogr-web_0.31.1_amd64.deb
sudo apt-get install -f
```
Launch **LifeSuvadi** from your app menu (or run `lifelogr`). It opens a browser tab on
a free local port. Stop it with `lifelogr --stop`.

> **Upgrading:** fully **quit** the running app before relaunching (closing the window
> may leave the old process alive). Web app: `lifelogr --stop`.

### First launch
1. The sidebar lists the main areas: **Journal, Timeline, Notes, Media, Trash**,
   plus **Search** and a **Scribble Pad** toggle.
2. Open **Journal** to write a dated entry, or **Notes** for standalone notebooks.
3. (Optional) Go to **Settings → AI** to enable AI features. By default LifeSuvadi uses
   local **Ollama** — set a CPU-friendly model like `gemma3:4b`. You can instead
   connect a cloud provider (see [§14](#14-ai-writing-assistant)).

---

## 2. Interface Overview

```
┌──────────┬──────────────────────────────────────┐
│ Sidebar  │   Active view (Journal / Notes /     │
│ (nav +   │   Media …)                           │
│  search) │   plus an editor panel on the right  │
│          │   for entries and notes              │
└──────────┴──────────────────────────────────────┘
```

- **Sidebar** — navigation between modes. You can reorder the nav items by dragging.
  At the bottom: theme toggle and **Settings**.
- **Search** — press `Ctrl+K` anywhere to open the global search palette.
- **Scribble Pad** — a slide-in quick-note panel (toggle from the sidebar) for fast,
  unfiled thoughts.
- **Editor panel** — when you open a journal entry or a note, it appears on the right
  with a title field, a markdown formatting toolbar (collapsible), the body, and a
  bottom action bar (tags, media, AI tools). Entries save automatically; notes do too
  unless you turn note autosave off in Settings (then use **Save** or `Ctrl+S`).
- **Zen mode** — press `Ctrl+.` to hide the chrome and focus on writing; press again
  to restore (see [§22](#22-scribble-pad--zen-mode)).

---

## 3. Desktop vs Web — Which Build Are You In?

| Capability | Desktop (Tauri) | Web (browser) |
|---|:---:|:---:|
| Screen-snippet (`Ctrl+Shift+S` / ✂️) | ✅ | ❌ |
| Web-clip text (🌐) | ✅ | ✅ |
| OCR | ✅ (auto after a snip) | endpoint exists; no in-app button¹ |
| Voice & video clips | ✅ | ✅ |
| All other features (AI, encryption, sync, etc.) | ✅ | ✅ |
| **Data directory** | `~/.local/share/com.lifelogr.desktop/` | `~/.local/share/lifelogr/` |

¹ The two builds use **separate databases** by default. To share one journal between
them, point one build at the other's data directory via **Settings → Data → Storage
location** (and copy the `.secret_key` so encrypted items still decrypt).

---

## 4. Journal Entries

Journal entries are **date-bound** (one per day, by default).

### Create an entry
- Click **Write today** at the top of the Journal page. It opens today's entry, or
  starts one if there isn't one yet; the button reads **Continue today** when today
  already has an entry.
- Press **`Ctrl+N`** anywhere (even while typing) for a new entry dated today, or
  double-click a day in the **Calendar**, or use **+** in the editor.
- The new entry opens with the cursor in the body, so you can start typing straight
  away. It starts blank. Click **Start from a template** under the title to use one,
  or set a **default template** in Settings to pre-fill every new entry.
- The editor takes about 45% of the window. Drag the divider to resize it (up to 70%);
  double-click the divider to go back to the default.

### Entry fields
- **Title** — optional heading. If you leave it empty, the first meaningful line of
  the body becomes the title on save (markdown stripped) — see
  **Settings → Appearance → Auto-title from first line**. A title you type is never
  overwritten; the `Auto:` chip next to the title field applies the suggestion
  immediately.
- **Date** — the entry's date, above the title. Type it as dd-mm-yyyy, or click the
  calendar icon to pick a day from a month view.
- **Mood** — a short mood label.
- **Body** — markdown (see [§10](#10-markdown-reference)).
- **Summary** — a one-line summary (can be AI-generated; see [§14](#14-ai-writing-assistant)).
- **Tags** — assign tags (see [§9](#9-tags)).
- **Location** — optional latitude/longitude/place name.
- **Media** — attach images/audio/video/documents (see [§13](#13-media--attachments)).

### Saving
- Journal entries save automatically a couple of seconds after you stop typing (the
  interval is in Settings), and when you switch entries. Press **`Ctrl+S`** to save
  immediately. A status indicator shows when a save is in progress or complete.
- **Notes** autosave too, unless you turn that off in Settings (see [§5](#5-notes-mode)).
- Changing the date of an existing entry moves it to that day (it saves like any other
  edit, and syncs to the phone).

### Formatting toolbar
Bold, italic, strikethrough, inline code, code block, link, headings, bullet/numbered
lists, checklists, blockquote, alignment, tables, emoji, find & replace — plus **AI
tools** and (in Notes) the **clip** buttons. See [§23](#23-keyboard-shortcuts) for
shortcuts.

---

## 5. Notes Mode

Notes are standalone, non-date-bound documents organized into **folders**.

### Structure
- **Folders** — create them in the left tree; folders can be **nested** (sub-folders),
  and each can have a color.
- **Moving things** — drag a note onto a notebook to file it, or onto **Unfiled** to
  un-file it. Drag a notebook onto another notebook to nest it, or onto the
  **Notebooks** header to move it back to the top level. A move that would put a
  notebook inside itself is refused with a message.
- **Reordering** — drag a note to the **top or bottom edge** of another note in
  the same list and an insertion line appears; drop to place it there (the order
  is remembered per list). Notebooks reorder the same way at the edges of a
  **sibling** notebook; the middle of a row still nests into it.
- **Row menus** — right-click any notebook or note in the rail (or Tab to its **⋯**
  button and press Enter) for every action in one place: new note / sub-notebook,
  rename, colour, **Move to…** (every valid parent plus **Top level** / **Unfiled**),
  pin and delete. Deleting a notebook deletes nothing inside it: its notes move to
  **Unfiled** and its sub-notebooks move up one level. The **Notebook** dropdown in the editor's status bar moves the open note.
- **Tree or List** — the two buttons in the rail header switch between the notebook
  tree and a **list with previews** (title, snippet, date, tags), sortable by last
  edited, created or title. Search results show matches highlighted.
- **Go to note** — `Ctrl+P` opens a quick switcher: type part of a title (or text)
  and press Enter, or pick **Create “…”** to start a new note with that title.
- **Notes** — can live in a notebook or stay **Unfiled**; can be **pinned** and
  **colour-coded**.
- **Pages** — each note has tabbed pages (like sections). Click to open, double-click
  to rename, drag to reorder, right-click for rename / colour / move / delete.
- **Tags** — type `#tags` right in the note body (see [§9](#9-tags)).
- **Links between notes** — type `[[` to pick a note; it is written as `[[Title]]`
  (or `[[Title|label]]`). In preview, click a link to open that note; a link to a
  title that doesn't exist yet is shown faded and offers to create it. Notes that
  link to the open note are listed under **Linked from** at the bottom of the editor.

### The editor
- Full markdown editor (shared with journal entries): formatting toolbar, find &
  replace, and three views in the header: **Edit**, **Side-by-side** and **Preview**.
- **Checklists** — tick `- [ ]` items directly in the preview.
- **Outline** — the list icon in the header shows the note's headings; click one to jump.
- **Autosave** — notes save on their own a moment after you stop typing (the same
  interval as journal entries, Settings → Editor), and before you switch notes,
  pages or views. The status bar shows *Edited → Saving… → Saved*. Turn **Auto-save
  notes** off in Settings → Editor to save only with `Ctrl+S` / **Save**; switching
  away with unsaved edits then asks before discarding them.
- Note actions — pin, colour, move, new note, export, delete — are in the header's
  **⋯** menu.
- On opening **Notes**, the **most-recently-edited note** opens automatically
  (pinned notes first); with no notes yet you get the empty-state panel with a
  **New note** and **New notebook** buttons (a note doesn't need a notebook).

### Embedding media
- Drag-and-drop, paste, or use the embed (🖼️/🎵/🎬) buttons. In the desktop app you
  can also drop a file from your file manager (native path import).
- Embedded images and videos are resizable: hover the media and drag the **grip in
  the bottom-right corner** (the current size shows in a small chip). Keyboard:
  focus the grip and use the arrow keys (`Shift` for larger steps). The size is
  stored as `?w=&h=` in the note body, so it survives saving, export and backup.

### Colour labels
- Every notebook and note can carry one of eight palette colours. Pick one — or
  **None** — from the row's right-click / **⋯** menu, or from the editor's **⋯** menu.
- A notebook's colour shows as a stripe on its row; notes show a dot. A note without
  its own colour inherits its notebook's. The colour name is also part of the row's
  accessible name, so colour is never the only signal.
- Prefer something bolder? **Settings → Appearance → Note colour labels → Band**
  (desktop) shows each colour as a tinted band instead: behind notebook and note
  names in the tree, on note cards, on every page tab (each page keeps its own
  colour, and the **Main** tab takes the note's), and behind the open note's title.
- Colours are stored on the note/notebook itself, so they survive export, import and
  backup.

### Encrypting a note
See [§16](#16-encryption).

### Searching notes
Notes are included in the global search palette (`Ctrl+K`) and have their own FTS5
search.

### Notes on Android
- The list shows previews; the chips filter by notebook (a notebook includes its
  sub-notebooks) or **Unfiled**. The ⇅ button changes the sort order.
- **Long-press** a note for pin, colour, move and delete; long-press a notebook chip —
  or tap the notebook button in the header — to create, rename, nest, colour or
  delete notebooks.
- The editor is just the title and your text. While you type, the title folds
  away and a formatting bar sits above the keyboard (bold, heading, lists,
  checklist, `[[` link, `#` tag, image, undo/redo). The book icon switches to
  the preview, where **Linked from** lists the notes that link here. **⋯** holds
  pin, colour, move, tags, outline, find, **Add page** and **Lock with
  passphrase**; page tabs appear once a note has more than one page. The back
  gesture or **‹ Notes** saves and closes the note.

### Single-note Markdown import / export
- **Export** — **Export as Markdown** in the editor's **⋯** menu saves the current note as a
  standalone `.md` file (YAML frontmatter + body).
- **Import** — the **Import Markdown** button in the notes toolbar loads a `.md` file
  as a new note (frontmatter-aware) and opens it.

---

## 6. Clipping & OCR (Screen-Snip / Web-Clip / Image Upload)

Capture content into an entry or note, embed it as a picture, and read its text with OCR.

### Screen snip (Notes, desktop app only)
1. Open a **non-encrypted note** in Notes mode.
2. Trigger a snip:
   - **`Ctrl+Shift+S`** (works from anywhere), or
   - the **✂️ scissors** button in the formatting toolbar.
3. The app hides itself and captures the screen. On **Wayland** capture goes
   through the desktop portal: approve the prompt the first time (GNOME may also
   ask you to select the region in its own overlay — that image is already cropped).
   On X11 the whole screen is captured.
4. If the whole screen was captured, **drag a rectangle** over the region you want
   and release. (If GNOME's own region UI was used in step 3, just confirm.)
5. The cropped image is **embedded into the note**, then **OCR runs automatically** and
   the recognized text is inserted beneath the image in a collapsible `📷 OCR` block —
   and becomes **searchable**.

> Browsers can't capture your screen, so the snip is **desktop-only**. If
> `Ctrl+Shift+S` does nothing, another app may have grabbed that key — use the ✂️
> toolbar button.

### Image uploads (Journal & Notes, both builds)
- Attach an image with the **📎 paperclip** button or **drag-and-drop** it onto the
  editor. The image is **embedded inline in the body** (not parked in a side panel),
  then **OCR runs automatically** and the recognized text is inserted beneath it in a
  `📷 OCR` block.
- Non-image files (audio, video, PDFs, …) are still stored as side-panel attachments.

### Take a photo (Journal & Notes)
- Click the **📷 camera** button: in the Journal it sits in the bottom bar next to the
  paperclip; in Notes it's in the Formatting toolbar (and in the phone's format strip).
- **Desktop & web:** a camera window opens with a live webcam preview (on the desktop
  app the webcam is read by the local backend through `ffmpeg`, which the `.deb`
  installs). Press the shutter
  (or **Space**), check the shot, then **Insert photo** or **Retake**. The **3s** toggle
  adds a self-timer; **Switch camera** appears when more than one webcam is connected.
  If the webcam can't be opened, choose **From file** to pick an existing photo.
- **Phone:** the system camera app opens; the photo you keep is inserted. It is stored
  on the phone and shows right away; the next sync sends it to the desktop, where it
  appears in the same entry or note.
- The photo is embedded inline like any uploaded image (OCR included). A new journal
  entry is saved first; in an **encrypted** entry the photo becomes an attachment.
- Nothing leaves your devices: frames stay in memory, and the webcam turns off as soon
  as the window closes (or after 20 seconds with no preview open).

### Web-clip (both builds)
- Click the **🌐 globe** button and enter a URL.
- LifeSuvadi fetches the page **server-side** and inserts its main text as markdown.
- The fetch is **SSRF-hardened** (internal/loopback addresses are blocked on every
  hop, including redirects).
- OCR applies to images you snip or upload, not to web-clipped text (it's already text).

### OCR requirements & language
- **Tesseract** must be installed (the `.deb` declares it as a dependency; if missing,
  OCR returns a helpful error with install instructions).
- The **OCR language** is configurable in **Settings → Appearance** — **English** or
  **Tamil**. Tamil needs the `tesseract-ocr-tam` data pack (the desktop `.deb` ships
  English; install Tamil separately if you use it). If the selected language's data
  isn't installed, OCR returns a clear error naming the missing pack.

---

## 7. Voice & Video Clips

- **Voice recording** — click the **microphone** in the editor's bottom bar. A timer shows while recording; click **Stop** to save the
  clip to the entry. Playback inline; delete unwanted clips.
- **Video notes** — attach short video clips to an entry (upload via the media/embed
  controls). They play inline like any embedded video.

> **Note:** LifeSuvadi records audio and stores it as an attachment. **Speech-to-text
> transcription is not included** in this release.

On Linux, recording needs GStreamer plugins (the desktop `.deb` depends on them).

---

## 8. Templates

Templates pre-fill new entries with structured markdown.

- **Built-in templates** ship with the app (e.g., daily reflection, gratitude) and
  can't be edited.
- **Custom templates** — create your own from the template picker (name + markdown body).
- **Apply** — when creating an entry, pick a template to pre-fill; for an existing
  entry, applying a template appends its content.
- **Default template** — set in **Settings → Appearance** so every new entry starts
  with that template. With **None** (the default), new entries start blank and show a
  **Start from a template** button.

---

## 9. Tags

Journal entries and notes share one set of tags, but you add them differently:

- **Journal entries:** use the **tag row** at the bottom of the editor. Type to pick an
  existing tag or press Enter to create one. A `#word` in an entry's text is plain text.
- **Notes:** tags live in the text. Write `#tag` anywhere in the body; as you type `#`,
  an **autocomplete** picker suggests existing tags. Removing the `#tag` removes the tag.
- **Filter:** pick a tag in the calendar or timeline filter menu to narrow the view.

### Managing tags (Settings → Tags, desktop & web)
- See **every tag**, nested ones included, with how many **journal entries** (📖) and
  **notes** (🗒) use it. Filter by name and sort **A–Z** or by **Most used**.
- **Add** a tag ahead of time.
- **Rename** (✏️): updates every entry and note. In notes the text changes too, so
  `#trip` becomes `#journey`. Tags used in notes can't contain spaces. Renaming onto
  an existing name offers a merge instead.
- **Merge** (⤚): folds one tag into another. Everything tagged with the first gets the
  second (no duplicates), notes' `#first` becomes `#second`, and the first tag is deleted.
- **Delete** (🗑): removes the tag everywhere; the entries and notes themselves are kept.
  In notes, `#tag` becomes the plain word `tag`, so the tag doesn't come back the next
  time you edit the note.
- **Delete unused:** removes every tag no entry or note uses. Items in the trash count
  as using their tags, so restoring them never loses a tag.

> Encrypted notes can't be rewritten while locked: their tag links follow a rename or
> merge, but the `#word` inside the encrypted text stays as it was.

---

## 10. Markdown Reference

LifeSuvadi renders **GitHub-Flavored Markdown** in the preview pane (sanitized via
DOMPurify).

```markdown
**bold**  *italic*  ~~strike~~  `code`

# Heading 1
## Heading 2
### Heading 3

- bullet
- another

1. first
2. second

- [x] done
- [ ] todo

> blockquote

[link](https://example.com)
![image](image-url)

| A | B |
|---|---|
| 1 | 2 |
```

- Horizontal rule: type `---` or use the toolbar.
- Embedded media (uploaded via the app) is inserted as `![name](/api/v1/.../file)` and
  rendered inline; audio/video get inline players.

---

## 11. Search

Press **`Ctrl+K`** to open the global search palette.

### Three modes
| Mode | What it does |
|---|---|
| **Keyword** (`Aa`) | Full-text search (SQLite FTS5, BM25-ranked) across titles and bodies. |
| **Semantic** (`AI`) | Meaning-based search using local embeddings (`nomic-embed-text`). Finds conceptually similar content without exact words. |
| **Hybrid** (`Mix`, default) | Combines keyword + semantic via Reciprocal Rank Fusion. |

### Scope & filters
- Results span **entries and notes** in one stream.
- Filter by **mood**, **tags**, and **date range**.
- Search history is remembered; navigate with `↑`/`↓`, open with `Enter`, close with
  `Esc`.
- If the item you're leaving has unsaved edits, opening a search result asks whether to
  save or discard them first — the same guard as the calendar and timeline.
- The default mode is set in **Settings → Appearance → Search mode**.

> Semantic/hybrid modes need the embedding model. Pull it from **Settings → AI** or
> run `ollama pull nomic-embed-text`. If you've enabled a **cloud** AI provider,
> embeddings are generated through it (see [§20](#20-privacy--data-egress)).

---

## 12. Calendar & Timeline Views

- **Calendar (Journal)** — month grid; days with entries are marked. Click a day to
  open/create that day's entry. Filter by tag.
- **Timeline** — reverse-chronological list of entries with previews; click to open.

---

## 13. Media & Attachments

- **Supported:** images (JPG/PNG/GIF/WebP/BMP/TIFF), audio (MP3/WAV/OGG/M4A…), video
  (MP4/WebM/MOV), PDF, CSV, text. Max **25 MB** per file.
- **Attach** — drag-and-drop, paste, the embed buttons, or (desktop) drop a file from
  your file manager.
- **Gallery (Media mode)** — browse all media across entries; timeline view and
  global-search integration.
- Images are auto-compressed to WebP for storage; original quality is preserved where
  it matters for OCR.
- Inline images in notes are resizable in the preview.

---

## 14. AI Writing Assistant

AI assistance runs **locally by default via Ollama**. You can optionally connect a
cloud model (see below). Configure everything in **Settings → AI**.

### Provider: local Ollama (default, offline)
- Set the **Ollama URL**, click **Test connection**, then pick a **chat model** and an
  **embedding model** (e.g. `nomic-embed-text`).
- A non-thinking, CPU-friendly model like `gemma3:4b` is recommended. Avoid "thinking"
  models on CPU — they can hang.
- Pull new models from the tab, or refresh the model list.

### Provider: cloud (opt-in)
- Add any OpenAI-compatible provider: **OpenAI, Groq, OpenRouter, Kimi (Moonshot),
  Google Gemini**, or a **Custom** endpoint. Enter base URL, model, and API key.
- **API keys are AES-GCM encrypted at rest** and never returned by the API.
- **Activate** a provider to route AI through it. **Ollama stays the automatic
  fallback** if the active cloud provider is unreachable.
- When a cloud model is active, a warning banner appears in the AI tab and the
  **Privacy** tab reports it (see [§20](#20-privacy--data-egress)).

### On-demand tools (select text → AI / right-click menu)
- **Grammar**
- **Rewrite** (with style options), **Clarity**
- **Tone**, **Expand**, **Define**, **Voice** (active/passive)
- **Summarize**, **Key Points**, **Actions**
- **Shorten**, **Simplify**, **Polish**
- **Translate** (pick a language)
- **Structure**, **Title**

Each result can be **Replaced**, **Inserted**, or **Copied**.

### Automatic analysis (runs in the background after you save)
- **Summary** — a one-line summary (shown in timeline/search previews).
- **Sentiment** — primary/secondary emotion + valence.
- **Reflection prompts** — questions to reflect further (shown on the entry).
- **Tag suggestions** — suggested tags appear as pills; click to insert one as a `#tag`.
- **Themes** — recurring topics detected across your writing (Settings → AI → Themes
  & Insights).
- **Continue writing** — a writer's-block helper that suggests a continuation.

> AI output is never written to an entry that has since been **encrypted or deleted**.
> Each queued analysis job re-checks the entry's privacy state immediately before it
> writes, so plaintext-derived summaries/sentiment can't land on a protected item.

### Feature toggles
Enable/disable each AI feature individually in **Settings → AI → AI Features**
(embeddings, tag suggestions, sentiment, summarization, reflection prompts, writer's
block helper). If AI is unavailable, everything degrades gracefully — saving still
works.

---

## 15. Daily Writing Prompts

LifeSuvadi offers a **writing prompt of the day** to help you start when you're stuck.
Use it to seed a new entry or a scribble. The prompt rotates daily.

---

## 16. Encryption

Protect sensitive items with **AES-256-GCM** encryption (passphrase-derived key via a
memory-hard **scrypt** KDF, per-item salt).

- **Encrypt** an entry or note from its editor controls — set a passphrase.
- Locking a note also encrypts every **page** tab with the same passphrase (page titles
  stay readable, like the note's title). While it is locked you can rename page tabs
  but not add, edit or delete pages; unlock it first. A note with pages can be locked or unlocked on the
  desktop only — the phone shows its pages as locked. Notes locked by an older version kept
  their pages readable: unlock and lock them again to protect the pages.
- A **lock icon** shows it's encrypted; the body is ciphertext at rest.
- **Decrypt** by entering the same passphrase.
- You can also encrypt/decrypt just a **text selection**.

> ⚠️ **If you forget the passphrase, encrypted content cannot be recovered.** And never
> delete `<data-dir>/.secret_key` — it's required for decryption.

### Encrypting attachments

When **Settings → Data → Security → media encryption** is enabled
(`ENCRYPT_MEDIA`), photos, audio, video and documents attached to an
encrypted entry or note are stored **encrypted on disk** too — and their
timeline thumbnails are encrypted as well. Attachments of plaintext items
stay as plain files (fast and seekable). Serving decrypts transparently; a
file that cannot be authenticated (wrong key, damaged data) is shown as an
error and never deleted. See `docs/SECURITY.md` for the full picture.

Media that predates this feature can be migrated from the **Maintenance**
panel: *Encrypt attachments of encrypted items* previews the files first,
then encrypts them in place (safe to rerun; it also removes outdated
plaintext thumbnails).

### Recovery kit

Losing the encryption key (`SECRET_KEY`) means losing stored cloud
credentials **and** every encrypted attachment. **Settings → Data →
Security → Export recovery kit** wraps that key under a passphrase — or
under a generated 24-character **recovery code**, shown once for printing —
into `lifelogr-recovery.json`. Keep that file safe: it is as sensitive as
the key itself.

To recover on a new machine or after the key is lost: **Restore from
recovery kit**, load the file, enter the passphrase or code. LifeSuvadi
verifies the key against your stored data before installing it, and asks
for confirmation before replacing an existing key. A warning appears in
this panel while encryption is in use without any kit having been
exported.

---

## 17. Trash & Retention

Deleting an entry or note moves it to the **Trash** — it is not
destroyed immediately. Soft delete is **lossless**: media files stay attached, so
restoring an item brings everything back.

- **Restore** — open **Trash** (sidebar) and restore an item; it returns to its
  original place.
- **Empty the trash** — permanently removes everything now (this cannot be undone).
- **Retention** — the daily maintenance sweep permanently purges anything that has
  been in the trash longer than **30 days** (`TRASH_RETENTION_DAYS`). This applies
  uniformly to entries and notes.
- **Files are removed last** — media is unlinked only after the database commit, so
  a failed purge never leaves a restore pointing at a missing file.

---

## 18. Data — Export & Import

The **Settings → Data** tab has six panels: **Import**, **Export**,
**Backup & Restore**, **Security**, **Maintenance** and **Storage**. Long
operations (large imports, exports, backups) show a live progress bar with
the current phase — parse → media → insert for imports, media → finalize for
exports.

### What each export format carries

| Format | Entries | Media | Tags | Trackers | Events | Notes | Re-importable |
|---|---|---|---|---|---|---|---|
| **Archive ZIP** (native) | ✅ | ✅ | ✅ | – | ✅ | ✅ + attachments | ✅ any lifelogr |
| **Diarium `.diary`** | ✅ | ✅ | ✅ | ✅ readings | ✅ weather | – | into Diarium |
| **Day One ZIP** | ✅ | ✅ | ✅ | – | – | – | into Diarium (adds, never overwrites) |
| **Markdown ZIP** | ✅ | ✅ | ✅ | – | – | – | ✅ |
| **HTML archive** | ✅ | ✅ | – | – | – | – | read-only |
| **HTML / PDF** | ✅ | – | ✅ / – | – | – | – | read-only |
| **Daylio CSV** | ✅ | – | ✅ | – | – | – | into Diarium |

The **Archive ZIP** is the *portable* export — it re-imports anywhere with
media links, note attachments and entry (weather) events intact. The **Local backup** (below)
is the *full-instance* backup.

**Day One ZIP is the push half of Diarium sync.** Diarium's *Migrate from other
app → Day One* adds the entries it has not seen, skips date/times it already
has, and imports the photos/attachments (matched by the `md5` in each filename).
Choose **Only new** to export just the entries Diarium lacks — no source
identity, and no entry on a day Diarium already holds — or **All** for a full
one-way archive. Encrypted entries are skipped (their body is ciphertext) and
counted in the archive's metadata.

### Import
- **Diarium** `.diary` backups and JSON (weather events, media, person tags
  and tracker tags with their readings all import).
- **Day One ZIP**, **Markdown/ZIP** archives, **CSV** (incl. Daylio), and the
  native **Archive ZIP** (entries *and* notes).
- Re-importing a `.diary` is **safe and repeatable**: entries are matched by
  Diarium's own id (falling back to date + body), missing photos are restored,
  and text you edited in lifelogr is kept and reported as a *conflict* instead
  of being overwritten.
- **Deduplicate** (Maintenance panel) is only needed to clean up histories
  imported before this matching existed.
- **Fill missing titles** (Maintenance panel) previews how many untitled entries
  would gain a title from their first meaningful line; click again to apply. A
  title you already set is never overwritten.

> Exports never include encrypted content in cleartext; encrypted notes export
> as a placeholder with an `encrypted: true` flag, and encrypted entries'
> **attachments** are omitted from the share formats (HTML, markdown, Diarium,
> Day One). The native Archive ZIP is the exception — it carries encrypted
> attachments *as ciphertext* so a restore keeps them.

---

## 19. Backup & Cloud Sync

Configure in **Settings → Data → Backup & Restore**. Local, scheduled and
cloud backups share one **Run now** button and show per-phase progress
(checkpoint → archive → media → upload).

### Local backup
- A full `.tar.gz` of database + media. **Download** to keep a copy, **Verify** to
  check one, or **Import** to restore. Restore is path-traversal-safe (PEP 706 tar
  filtering) and atomic.
- **Verify** hashes every member against the archive's embedded manifest without
  extracting it. Restore refuses an archive that fails the check (naming the damaged
  file), so corruption can never overwrite good data. Archives made before manifests
  existed still restore, with a "cannot be checked" notice.

### Scheduled backup
- Automatic, **DB-backed** schedule (managed via APScheduler). Set a cron expression;
  runs **catch-up on startup** if a run was missed while the app was down.

### Cloud providers
OAuth sign-in (loopback callback on `127.0.0.1:18765`, so the callback completes
locally): **Google Drive, OneDrive, Dropbox, Box**. Also supported via manual config:
**WebDAV** and **Synology NAS** (a WebDAV preset).
- Cloud **credentials/tokens are encrypted at rest** and auto-refreshed.
- **Run now** performs an incremental backup; **Snapshots** lists history; **Restore**
  pulls the latest cloud backup.

> The web app's launcher prefers port **18765** so OAuth sign-in callbacks complete
> (it falls back to 8000-8019 if taken).

---

## 20. Privacy & Data Egress

Open **Settings → Privacy** for a live **egress report** — a per-surface table that
states plainly what leaves your device:

| Surface | Leaves device? |
|---|---|
| **AI tools & analysis** | Only if a **cloud** provider is active (Ollama = stays local) |
| **Embeddings** (semantic search) | Same as AI tools |
| **Cloud backup** | Yes — only the providers you've configured |
| **Web-clip** | Only the **URL** you enter; your journal content stays local |
| **OCR** | No — local Tesseract |

No content ever leaves your machine unless *you* turned on a cloud AI provider or a
cloud backup provider. The default is fully local.

---

## 21. Settings

Open from the sidebar (gear icon). Tabs:

| Tab | What you configure |
|---|---|
| **Appearance** | Theme (dark mode), font family/size, auto-save interval, OCR language, default title, default template, **search mode**, and a keyboard-shortcut reference. |
| **AI** | Provider management (add/activate/test cloud providers, or configure local Ollama), chat & embedding model selection, model pulling/refresh, AI feature toggles, Themes & Insights. |
| **Data** | Storage location & stats; pills for **Import / Export / Backup & Restore / Security / Maintenance / Storage**. Maintenance holds the deduplicate, vacuum, fill-missing-titles and rebuild-index tools plus the startup integrity report (findings appear here ~60 s after boot). Backup & Restore covers local backup download/restore, scheduled backup, and cloud providers (Google Drive, OneDrive, Dropbox, Box, WebDAV, Synology NAS). |
| **Privacy** | Live data-egress report across all surfaces. |
| **Dedication** | Memorial/dedication tribute (a full-bleed tribute). |
| **About** | Version + credits, feature badges, GitHub/license links, update check (not on the phone), release notes (the embedded changelog), and (desktop) **System Setup** to install Ollama/GStreamer. The **Danger Zone** resets the database (requires typing `RESET`). |

---

## 22. Scribble Pad & Zen Mode

- **Scribble Pad** — toggle a slide-in panel from the sidebar for quick, unfiled notes.
  Great for capturing a thought without leaving what you're doing.
- **Zen mode** — press **`Ctrl+.`** to hide the sidebar and chrome for distraction-free
  writing; press `Ctrl+.` (or `Esc`) again to restore.

---

## 23. Keyboard Shortcuts

| Action | Shortcut |
|---|---|
| New journal entry (today) | `Ctrl+N` (desktop app; browsers keep it for a new window) |
| New note | `Ctrl+Shift+N` (desktop app) |
| Global search palette | `Ctrl+K` (outside a text field) |
| Inline code (while typing in the editor) | `Ctrl+K` |
| Screen snip (desktop, in Notes) | `Ctrl+Shift+S` |
| Save | `Ctrl+S` |
| Find & replace | `Ctrl+F` |
| Zen mode (distraction-free) | `Ctrl+.` |
| Bold / Italic / Strikethrough | `Ctrl+B` / `Ctrl+I` / `Ctrl+U` |
| Horizontal rule | `Ctrl+Alt+H` |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Open Settings | `Ctrl+,` |
| Keyboard-shortcut reference | `Ctrl+/` (or `?`) |
| Search palette: navigate/open/close | `↑` `↓` / `Enter` / `Esc` |
| Close overlay/modal | `Esc` |

The full list is also shown in the `Ctrl+/` dialog and **Settings → Appearance**.

---

## 24. Troubleshooting

**The app didn't change after I upgraded.**
The old process is still running. Fully quit it (web: `lifelogr --stop`; desktop: quit
from the app menu) and relaunch.

**OCR says "install tesseract".**
Run `sudo apt install tesseract-ocr`, or on desktop use **Settings → About → System
Setup**.

**Screen snip does nothing (desktop).**
Another app may have grabbed `Ctrl+Shift+S` — use the ✂️ toolbar button. On
**Wayland**, approve the screen-capture portal prompt. (If you built the app yourself,
ensure the `snip` Cargo feature was enabled and `libpipewire-0.3-dev` was present at
build time.)

**AI tools hang or never return.**
You're likely using a "thinking" model on CPU. In **Settings → AI**, switch to a
non-thinking model such as `gemma3:4b`. (Or activate a cloud provider.)

**I can't see my journal in the other build (desktop vs web).**
The two builds use separate data directories by default. Relink via **Settings → Data →
Storage location** (carry `.secret_key`).

**Voice/video recording doesn't work.**
Grant microphone permission; on Linux ensure GStreamer plugins are installed
(`sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-libav gstreamer1.0-plugins-bad`).

**Search isn't finding entries.**
Keyword search works offline; semantic/hybrid modes need the embedding model — pull
`nomic-embed-text` in Settings → AI. If results look stale, rebuild the index from
**Settings → Data → Maintenance → Rebuild index**.

**Database errors.**
Back up first, then use **Settings → Data → Backup & Restore** (or Data → Maintenance)
to restore from a backup, vacuum, run an integrity check, or — as a last resort — reset.

---

## 25. Data, Privacy & File Locations

Everything is stored locally under one data directory:

| Build | Default data directory |
|---|---|
| Desktop (Tauri) | `~/.local/share/com.lifelogr.desktop/` |
| Web | `~/.local/share/lifelogr/` |

Contents:
```
lifelogr.db       # your database (entries, notes, tags, media index, …)
lifelogr.db.boot-bak-* # rotating boot snapshots — auto-restored if the DB corrupts
.secret_key       # REQUIRED for encryption — never delete
media/            # uploaded images/audio/video
weather/          # cached weather enrichment data
backups/          # scheduled local backups
lifelogr-desktop.log # desktop shell log (desktop build only)
server.log        # web-app log (web build only)
```

**Privacy:** the backend binds to `127.0.0.1` only (no remote access, single-user; an
optional bearer-token gate via `API_TOKEN` exists for non-loopback deployments). AI runs on-device via Ollama by default; OCR runs locally via Tesseract.
Cloud AI and cloud backup are **opt-in** and use OAuth; credentials/tokens are stored
encrypted. You can relocate the data directory at any time from **Settings → Data →
Storage location**.
