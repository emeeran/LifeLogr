// Stands in for ui.web's window.js: same API, plus the LifeSuvadi bridge (requests, replies, and
// the real <textarea> placed over the "body" portal slot).
import { openWindow as openBase } from './window_base.js'
import { textWidth } from './render.js'
export { ABI_VERSION, HEADER_WORDS, MAX_EDIT_BYTES } from './window_base.js'

const API = '/api/v1/'
const PAD = 'lifelogr-scribble', REST = 2000, ASKING = 64
const BODY_SLOT = 1, SECRET_SLOT = 2, PAD_SLOT = 3, TRIBUTE_SLOT = 4, FILE_SLOT = 1000, LARGE_SLOT = 0x40000000
const MAX_FILE = 25 * 1024 * 1024
const enc = new TextEncoder(), dec = new TextDecoder()

const page = a => `offset=${a.offset}&limit=${a.limit}`
const find = a => `q=${encodeURIComponent(a.q)}&${page(a)}`
// Commands named "<kind>_<action>", where kind is the URL segment: entries, notes, tags, templates.
const SHARED = {
  list: a => ['GET', a.limit ? `?${page(a)}${a.tagIds ? `&tag_ids=${a.tagIds}` : ''}${a.folderId ? `&folder_id=${a.folderId}` : ''}${a.templateId ? `&template_id=${a.templateId}` : ''}${a.year ? `&year=${a.year}&month=${a.month}` : ''}` : ''],
  search: a => ['GET', `/search?${find(a)}`],
  trash: a => ['GET', `/trash?${page(a)}`],
  trash_empty: () => ['DELETE', '/trash'],
  get: a => ['GET', `/${a.id}`],
  create: a => ['POST', '', a.payload],
  update: a => ['PATCH', `/${a.id}`, a.payload],
  delete: a => ['DELETE', `/${a.id}`],
  restore: a => ['POST', `/${a.id}/restore`],
  purge: a => ['DELETE', `/${a.id}/purge`],
  files: a => ['GET', `/${a.id}/files`],
  file_delete: a => ['DELETE', `/files/${a.id}`],
  lock: a => ['POST', `/${a.id}/lock`, a.payload],
  unlock: a => ['POST', `/${a.id}/unlock`, a.payload],
  read: a => ['POST', `/${a.id}/read`, a.payload],
  calendar: a => ['GET', `/calendar/${a.year}/${a.month}`],
  on_this_day: a => ['GET', `/on-this-day?today=${a.today}`],
  stats: a => ['GET', `/stats?weeks=${a.weeks}&today=${a.today}`],
  merge: a => ['POST', '/merge', { entry_ids: a.entry_ids }],
  backlinks: a => ['GET', `/${a.id}/backlinks`],
  folders_list: () => ['GET', '/folders'],
  folders_create: a => ['POST', '/folders', a.payload],
  folders_update: a => ['PATCH', `/folders/${a.id}`, a.payload],
  folders_delete: a => ['DELETE', `/folders/${a.id}`],
  pages_create: a => ['POST', `/${a.noteId}/pages`, a.payload],
  pages_update: a => ['PATCH', `/${a.noteId}/pages/${a.pageId}`, a.payload],
  pages_delete: a => ['DELETE', `/${a.noteId}/pages/${a.pageId}`],
}
const SINGLE = {
  media_all: a => ['GET', `media?${page(a)}`],
  search_all: a => ['GET', `search?${find(a)}&mode=${a.mode}`],
  settings_get: () => ['GET', 'settings'],
  settings_set: a => ['PATCH', 'settings', a.payload],
  drafts_get: () => ['GET', 'drafts'],
  drafts_save: a => ['PUT', 'drafts', a.payload],
  system_integrity: () => ['GET', 'system/integrity'],
  import_journal: a => ['POST', 'import', a.payload],
}

const filePath = (note, id) => `${API}${note ? 'notes' : 'entries'}/files/${id}`
const refused = detail => [false, JSON.stringify({ detail })]

function route(command, args) {
  if (SINGLE[command]) return SINGLE[command](args)
  const at = command.indexOf('_'), kind = command.slice(0, at)
  const [method, path, body] = SHARED[command.slice(at + 1)](args)
  return [method, kind + path, body]
}

async function call(method, path, body, type = 'application/json') {
  try {
    const res = await fetch(API + path, { method, body, headers: body === undefined ? undefined : { 'Content-Type': type } })
    return [res.ok, (await res.text()) || 'null']
  } catch {
    return refused('Cannot reach LifeSuvadi. Your text is still here.')
  }
}

const pickFile = () => new Promise(done => {
  const input = Object.assign(document.createElement('input'), { type: 'file' })
  input.addEventListener('change', () => done(input.files[0]))
  input.addEventListener('cancel', () => done(null))
  input.click()
})

async function attach({ id, note }) {
  const file = await pickFile()
  if (!file) return [true, 'null']
  if (file.size > MAX_FILE) return refused('That file is over the 25 MB limit.')
  return call('POST', `${note ? 'notes' : 'entries'}/${id}/files?name=${encodeURIComponent(file.name)}`, file, 'application/octet-stream')
}

function openFile({ id, note }) {
  Object.assign(document.createElement('a'), { href: filePath(note, id), target: '_blank', rel: 'noopener' }).click()
  return [true, 'null']
}

function openLink(href) {
  Object.assign(document.createElement('a'), { href, target: '_blank', rel: 'noopener noreferrer' }).click()
  return [true, 'null']
}

// Changes go one at a time, in the order they were made. Reads do not wait.
let changes = Promise.resolve()
function run({ command, args }) {
  if (command === 'app_pick_file') return attach(args)
  if (command === 'app_open_link') return Promise.resolve(openLink(args.url))
  if (command === 'app_open_file') return Promise.resolve(openFile(args))
  const [method, path, body] = route(command, args)
  const go = () => call(method, path, body && JSON.stringify(body))
  if (method === 'GET') return go()
  const mine = changes.then(go)
  changes = mine
  return mine
}

const localDate = () => {
  const d = new Date(), two = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

export async function openWindow(bytes, width, height, reduced) {
  let e = null, handle = 0n
  const real = WebAssembly.instantiate
  WebAssembly.instantiate = async (...a) => {
    const out = await real.apply(WebAssembly, a)
    e = out.instance.exports
    const open = (...b) => (handle = e.open_surface(...b))
    return { module: out.module, instance: { exports: { ...e, open_surface: open } } }
  }
  let ui
  try { ui = await openBase(bytes, width, height, reduced) } finally { WebAssembly.instantiate = real }

  const send = (text, fn) => {
    const raw = enc.encode(text), size = Math.max(raw.length, 1), p = e.blood_alloc(size, 16) >>> 0
    if (!p) throw Error('Out of memory')
    new Uint8Array(e.memory.buffer, p, raw.length).set(raw)
    try { return fn(p, raw.length) } finally { e.blood_free(p, size) }
  }
  const receive = fn => {
    for (let size = 4096; ;) {
      const p = e.blood_alloc(size, 16) >>> 0
      if (!p) throw Error('Out of memory')
      const n = fn(p, size) >>> 0
      const text = n && n <= size ? dec.decode(new Uint8Array(e.memory.buffer, p, n)) : ''
      e.blood_free(p, size)
      if (n <= size) return text
      size = n
    }
  }

  const area = document.getElementById('body'), secret = document.getElementById('secret'), pad = document.getElementById('pad')
  const pictures = document.getElementById('pictures'), above = document.getElementById('pictures-above'), shown = new Map()
  let shownRev = -1n, shownLook = -1, edits = 0n, cleared = 0, leftArea = -1e9, timer = 0
  const redraw = () => window.dispatchEvent(new Event('lifelogr-redraw'))
  const listen = (target, name, fn) => target.addEventListener(name, ev => { if (!ui.dead) fn(ev) })
  const rest = leaving => { e.app_idle(handle, leaving ? 1 : 0); redraw() }
  listen(area, 'input', () => {
    send(area.value, (p, n) => e.app_set_body(handle, p, n)); tellCaret(); redraw()
  })
  // The app counts in UTF-8 bytes, the page in UTF-16 units.
  const bytesTo = at => enc.encode(area.value.slice(0, at)).length
  const unitsTo = at => dec.decode(enc.encode(area.value).slice(0, at)).length
  const tellCaret = () => e.app_set_caret(handle, bytesTo(area.selectionStart), bytesTo(area.selectionEnd))
  listen(document, 'selectionchange', () => { if (document.activeElement === area) tellCaret() })
  listen(area, 'blur', () => { leftArea = performance.now() })
  const keepPad = () => { localStorage.setItem(PAD, pad.value); e.app_scribbled(handle, pad.value.length) }
  pad.value = localStorage.getItem(PAD) ?? ''
  listen(pad, 'input', () => { keepPad(); redraw() })
  listen(secret, 'input', () => send(secret.value, (p, n) => e.app_set_secret(handle, p, n)))
  listen(secret, 'keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); e.app_submit(handle); redraw() } else if (ev.key === 'Escape') { ev.preventDefault(); e.app_dismiss(handle); redraw() } })
  // The page host drops every key held with Ctrl, so the app's shortcuts are caught here.
  const KEYS = { s: 1, k: 2, n: 3, N: 4, ',': 5 }, WRITING = { b: 6, i: 7, u: 8, k: 9 }
  window.addEventListener('keydown', ev => {
    if (ui.dead || ev.isComposing || !(ev.ctrlKey || ev.metaKey) || ev.altKey) return
    const key = ev.shiftKey ? ev.key.toUpperCase() : ev.key.toLowerCase()
    const code = document.activeElement === area && WRITING[key] || KEYS[key]
    if (!code) return
    ev.preventDefault(); ev.stopPropagation()
    if (e.app_shortcut(handle, code)) {
      redraw()
      // The search box appears with the next frame.
      if (code === 2) { let left = 30; const seek = () => { const box = document.querySelector('input[aria-label^="Search journals"]'); if (box) box.focus(); else if (left--) requestAnimationFrame(seek) }; requestAnimationFrame(seek) }
    }
  }, true)
  listen(window, 'beforeunload', ev => { if (e.app_dirty(handle)) ev.preventDefault() })
  const night = matchMedia('(prefers-color-scheme: dark)')
  listen(night, 'change', () => { e.app_system_dark(handle, night.matches ? 1 : 0); redraw() })

  const drain = () => {
    for (let text; (text = receive((p, n) => e.app_request(handle, p, n)));) {
      const req = JSON.parse(text)
      run(req).then(([ok, body]) => {
        if (ui.dead) return
        send(body, (p, n) => e.app_reply(handle, BigInt(req.tag), ok ? 1 : 0, p, n)); redraw()
      })
    }
  }
  // Keeps a real control exactly over the gap the drawing left for it.
  const cover = (node, slot) => {
    node.hidden = !slot
    if (!slot) return
    const [x, y, w, h] = slot.rect
    Object.assign(node.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` })
    if (slot.slotId >= FILE_SLOT || slot.slotId === TRIBUTE_SLOT) {
      let [cx, cy, cw, ch] = slot.clip
      if (!cw && !ch) [cx, cy, cw, ch] = slot.rect // nothing cuts it
      if (slot.radii) node.style.borderRadius = `${slot.radii[0]}px`
      node.style.clipPath = `inset(${Math.max(cy - y, 0)}px ${Math.max(x + w - cx - cw, 0)}px ${Math.max(y + h - cy - ch, 0)}px ${Math.max(cx - x, 0)}px)`
    }
  }
  const place = frame => {
    const slots = new Map(frame.surfaces.filter(s => s.visible).map(s => [s.slotId, s]))
    const wasHidden = secret.hidden
    cover(area, slots.get(BODY_SLOT)); cover(secret, slots.get(SECRET_SLOT)); cover(pad, slots.get(PAD_SLOT))
    if (wasHidden && !secret.hidden) secret.focus()
    for (const [id, slot] of slots) {
      if (id < FILE_SLOT && id !== TRIBUTE_SLOT) continue
      if (id === TRIBUTE_SLOT && !shown.has(id)) {
        const box = Object.assign(document.createElement('div'), { id: 'tribute' })
        box.append(Object.assign(document.createElement('img'), { alt: '', src: '/tribute.jpg' }))
        shown.set(id, box); pictures.append(box)
      }
      if (!shown.has(id)) {
        const img = Object.assign(document.createElement('img'), { alt: '', src: filePath((id - FILE_SLOT) % 2, ((id % LARGE_SLOT) - FILE_SLOT) >> 1) })
        img.classList.toggle('whole', id >= LARGE_SLOT)
        shown.set(id, img); (id >= LARGE_SLOT ? above : pictures).append(img)
      }
      cover(shown.get(id), slot)
    }
    for (const [id, img] of shown) if (!slots.has(id)) { img.remove(); shown.delete(id) }
    const look = e.app_look(handle)
    if (look !== shownLook) {
      shownLook = look
      document.documentElement.toggleAttribute('data-dark', (look & 1) === 1)
      document.documentElement.style.setProperty('--size', String(look >> 2))
      area.toggleAttribute('data-note', (look & 2) === 2)
      area.placeholder = look & 2 ? 'Start writing… use [[ to link a note, # to tag' : 'Write your thoughts...'
      area.setAttribute('aria-label', look & 2 ? 'Note text' : 'Entry text')
    }
    const rev = e.app_body_rev(handle)
    if (rev !== shownRev) {
      shownRev = rev
      area.value = receive((p, n) => e.app_body(handle, p, n))
      secret.value = ''
      const at = e.app_caret(handle)
      area.setSelectionRange(unitsTo(Number(at >> 32n)), unitsTo(Number(at & 0xffffffffn)))
      // A formatting button took the focus: give it back to the text.
      if (!area.hidden && performance.now() - leftArea < 400) area.focus({ preventScroll: true })
    }
    const done = e.app_edits(handle)
    if (done !== edits) { edits = done; clearTimeout(timer); timer = setTimeout(() => { if (!ui.dead) rest(false) }, REST) }
    const wiped = e.app_pad_cleared(handle)
    if (wiped !== cleared) { cleared = wiped; pad.value = ''; keepPad() }
  }

  e.app_system_dark(handle, night.matches ? 1 : 0)
  e.app_width(handle, document.getElementById('surface').clientWidth)
  const seed = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('')
  send(localDate(), (p, n) => send(seed, (q, k) => e.app_start(handle, p, n, q, k)))
  e.app_scribbled(handle, pad.value.length)
  e.app_zone(handle, -new Date().getTimezoneOffset())
  const step = ui.step.bind(ui)
  return Object.defineProperties({}, {
    dead: { get: () => ui.dead },
    edit: { value: ui.edit.bind(ui) },
    close: { value: ui.close.bind(ui) },
    step: { value: (...a) => {
      e.app_width(handle, document.getElementById('surface').clientWidth)
      let frame = step(...a)
      // The drawing asks how wide some texts are. Answer, and draw again before anything is shown.
      for (let round = 0; round < 12 && !frame.quit; round++) {
        const asked = frame.runs.filter(r => r.face & ASKING)
        if (!asked.length) break
        for (const r of asked) send(r.text, (p, n) => e.app_measured(handle, p, n, r.size, r.face & ~ASKING, textWidth(r.text, r.size, r.face & ~ASKING)))
        frame = step(a[0])
      }
      place(frame); drain()
      return frame
    } },
  })
}
