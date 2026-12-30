// Stands in for ui.web's window.js: same API, plus the LifeSuvadi bridge (requests, replies, and
// the real <textarea> placed over the "body" portal slot).
import { openWindow as openBase } from './window_base.js'
export { ABI_VERSION, HEADER_WORDS, MAX_EDIT_BYTES } from './window_base.js'

const API = '/api/v1/'
const BODY_SLOT = 1
const enc = new TextEncoder(), dec = new TextDecoder()

const page = a => `offset=${a.offset}&limit=${a.limit}`
// Command names are "<kind>_<action>", with kind being the URL segment ("entries" or "notes").
const ROUTES = {
  list: a => ['GET', `?${page(a)}`],
  search: a => ['GET', `/search?q=${encodeURIComponent(a.q)}&${page(a)}`],
  trash: a => ['GET', `/trash?${page(a)}`],
  get: a => ['GET', `/${a.id}`],
  create: a => ['POST', '', a.payload],
  update: a => ['PATCH', `/${a.id}`, a.payload],
  delete: a => ['DELETE', `/${a.id}`],
  restore: a => ['POST', `/${a.id}/restore`],
}

async function run({ command, args }) {
  try {
    const [kind, action] = command.split('_')
    const [method, path, body] = ROUTES[action](args)
    const res = await fetch(API + kind + path, {
      method, body: body && JSON.stringify(body),
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
    })
    return [res.ok, (await res.text()) || 'null']
  } catch {
    return [false, JSON.stringify({ detail: 'Cannot reach LifeSuvadi. Your text is still here.' })]
  }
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

  const area = document.getElementById('body')
  let shownRev = -1n
  const redraw = () => window.dispatchEvent(new Event('lifelogr-redraw'))
  area.addEventListener('input', () => {
    if (ui.dead) return
    send(area.value, (p, n) => e.app_set_body(handle, p, n)); redraw()
  })
  window.addEventListener('beforeunload', ev => { if (!ui.dead && e.app_dirty(handle)) ev.preventDefault() })

  const drain = () => {
    for (let text; (text = receive((p, n) => e.app_request(handle, p, n)));) {
      const req = JSON.parse(text)
      run(req).then(([ok, body]) => {
        if (ui.dead) return
        send(body, (p, n) => e.app_reply(handle, BigInt(req.tag), ok ? 1 : 0, p, n)); redraw()
      })
    }
  }
  const place = frame => {
    const slot = frame.surfaces.find(s => s.slotId === BODY_SLOT && s.visible)
    area.hidden = !slot
    if (slot) {
      const [x, y, w, h] = slot.rect
      Object.assign(area.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` })
    }
    const rev = e.app_body_rev(handle)
    if (rev !== shownRev) { shownRev = rev; area.value = receive((p, n) => e.app_body(handle, p, n)) }
  }

  send(localDate(), (p, n) => e.app_start(handle, p, n))
  const step = ui.step.bind(ui)
  return Object.defineProperties({}, {
    dead: { get: () => ui.dead },
    edit: { value: ui.edit.bind(ui) },
    close: { value: ui.close.bind(ui) },
    step: { value: (...a) => {
      e.app_width(handle, document.getElementById('surface').clientWidth)
      const frame = step(...a)
      place(frame); drain()
      return frame
    } },
  })
}
