// Writes view/icons.blood from the Lucide icons the main app uses, and the logo from its SVG.
// Usage: node scripts/gen-icons.mjs   (needs ../frontend/node_modules)
import fs from 'node:fs'
import path from 'node:path'
const root = path.join(import.meta.dirname, '..'), pkg = path.join(root, '../frontend/node_modules/lucide-vue-next/dist/esm')
const NAMES = `text-align-start arrow-down-up bold book-open calendar calendar-days camera check chevron-down chevron-left chevron-right chevron-up
chevrons-left chevrons-right clock cloud code columns-2 copy database download ellipsis external-link eye file-text film folder folder-cog folder-input folder-open folder-plus
gallery-vertical-end globe grip-vertical hash heading-1 heading-2 heading-3 heart history image image-plus images inbox info italic keyboard layout-template link link-2 list
list-checks list-ordered list-tree lock lock-open maximize-2 merge mic minimize-2 minus moon music notebook-pen palette paperclip pen-line pencil pin pin-off plus quote
redo-2 refresh-cw rotate-ccw rows-3 save scan-text search settings shield sliders-vertical smartphone sparkles square sticky-note strikethrough sun table tag tags target
trash trash-2 triangle-alert type undo-2 upload video x circle-check circle-question-mark arrow-right brain cloud-sun file-down file-up focus hard-drive heading-4 highlighter map-pin panels-top-left pilcrow play shield-check smile square-check-big wifi wrench zoom-in zoom-out github newspaper radio scissors wifi-off file-plus-corner file-braces file-spreadsheet log-out`.split(/\s+/)

// Every shape becomes straight lines (4 numbers) and cubic curves (8), on Lucide's 24 by 24 grid.
function arc(x1, y1, rx, ry, turn, large, sweep, x2, y2) {
  if (!rx || !ry) return [[x1, y1, x2, y2]]
  const f = turn * Math.PI / 180, c = Math.cos(f), s = Math.sin(f)
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, px = c * dx + s * dy, py = -s * dx + c * dy
  const k = Math.max(1, Math.sqrt(px * px / (rx * rx) + py * py / (ry * ry))); rx *= k; ry *= k
  const top = rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px
  const q = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, top / (rx * rx * py * py + ry * ry * px * px)))
  const cx = q * rx * py / ry, cy = -q * ry * px / rx, mx = c * cx - s * cy + (x1 + x2) / 2, my = s * cx + c * cy + (y1 + y2) / 2
  const a0 = Math.atan2((py - cy) / ry, (px - cx) / rx); let d = Math.atan2((-py - cy) / ry, (-px - cx) / rx) - a0
  if (sweep && d < 0) d += 2 * Math.PI; if (!sweep && d > 0) d -= 2 * Math.PI
  const n = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 2) - 1e-6)), step = d / n, h = 4 / 3 * Math.tan(step / 4), out = []
  const at = (x, y) => [c * rx * x - s * ry * y + mx, s * rx * x + c * ry * y + my]
  for (let i = 0; i < n; i++) {
    const a = a0 + i * step, b = a + step, [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)]
    out.push([...at(ca, sa), ...at(ca - h * sa, sa + h * ca), ...at(cb + h * sb, sb - h * cb), ...at(cb, sb)])
  }
  return out
}
export function segments(d) {
  const tok = d.match(/[a-zA-Z]|-?(?:\d+\.\d*|\.\d+|\d+)(?:e-?\d+)?/g); const out = []
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, cmd = '', lx = null, ly = null
  const num = () => parseFloat(tok[i++])
  // Arc flags may be written with no space after them.
  const flag = () => { const t = tok[i]; if (t.length > 1) { tok[i] = t.slice(1); return +t[0] } i++; return +t }
  while (i < tok.length) {
    if (/[a-zA-Z]/.test(tok[i])) cmd = tok[i++]
    const r = cmd === cmd.toLowerCase(), C = cmd.toUpperCase(), ox = r ? x : 0, oy = r ? y : 0
    let keep = false
    if (C === 'Z') { if (x !== sx || y !== sy) out.push([x, y, sx, sy]); x = sx; y = sy; lx = null; continue }
    if (C === 'M') { x = ox + num(); y = oy + num(); sx = x; sy = y; cmd = r ? 'l' : 'L' }
    else if (C === 'L' || C === 'H' || C === 'V') { const nx = C === 'V' ? x : ox + num(), ny = C === 'H' ? y : oy + num(); out.push([x, y, nx, ny]); x = nx; y = ny }
    else if (C === 'C' || C === 'S') {
      const a = C === 'S' ? (lx === null ? [x, y] : [2 * x - lx, 2 * y - ly]) : [ox + num(), oy + num()]
      const b = [ox + num(), oy + num()], e = [ox + num(), oy + num()]; out.push([x, y, ...a, ...b, ...e]); [lx, ly] = b; [x, y] = e; keep = true
    } else if (C === 'Q') {
      const q = [ox + num(), oy + num()], e = [ox + num(), oy + num()]
      out.push([x, y, x + 2 / 3 * (q[0] - x), y + 2 / 3 * (q[1] - y), e[0] + 2 / 3 * (q[0] - e[0]), e[1] + 2 / 3 * (q[1] - e[1]), ...e]); [x, y] = e
    } else if (C === 'A') { const rx = num(), ry = num(), t = num(), l = flag(), s = flag(), ex = ox + num(), ey = oy + num(); out.push(...arc(x, y, rx, ry, t, l, s, ex, ey)); x = ex; y = ey }
    else throw Error('path command ' + cmd)
    if (!keep) lx = null
  }
  return out
}
function shape([tag, a]) {
  const n = k => parseFloat(a[k] ?? 0)
  if (tag === 'path') return segments(a.d)
  if (tag === 'line') return [[n('x1'), n('y1'), n('x2'), n('y2')]]
  if (tag === 'circle') { const [x, y, r] = [n('cx'), n('cy'), n('r')]; return segments(`M${x - r} ${y}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0`) }
  if (tag === 'ellipse') { const [x, y, r, q] = [n('cx'), n('cy'), n('rx'), n('ry')]; return segments(`M${x - r} ${y}a${r} ${q} 0 1 1 ${2 * r} 0a${r} ${q} 0 1 1 ${-2 * r} 0`) }
  if (tag === 'rect') { const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')], r = n('rx') || n('ry'); return segments(`M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`) }
  if (tag === 'polyline' || tag === 'polygon') return segments('M' + a.points + (tag === 'polygon' ? 'z' : ''))
  throw Error('shape ' + tag)
}
const node = name => {
  const file = path.join(pkg, 'icons', `${name}.js`)
  if (!fs.existsSync(file)) throw Error('no icon ' + name)
  const src = fs.readFileSync(file, 'utf8'), again = /export \{ default \} from '\.\/(.+)\.js'/.exec(src)
  if (again) return node(again[1])
  return Function(`return ${/createLucideIcon\("[^"]+", (\[[\s\S]*\])\);/.exec(src)[1]}`)()
}
const all = [], names = []
for (const name of NAMES) {
  const at = all.length
  for (const part of node(name)) for (const s of shape(part)) all.push(s.length, ...s)
  names.push([name.toUpperCase().replaceAll('-', '_'), at, all.length])
}
const f = x => { const s = (+x.toFixed(3)).toString(); return s.includes('.') ? s : s + '.0' }
const lines = []
for (let i = 0; i < all.length; i += 24) lines.push('    ' + all.slice(i, i + 24).map(f).join(', '))
fs.writeFileSync(path.join(root, 'view/icons.blood'), `/// Generated by scripts/gen-icons.mjs from Lucide (lucide.dev, ISC licence). Do not edit.
namespace lifelogr.view

/// Where an icon's shapes sit in SHAPES.
@derive(Copy, Eq)
pub struct Icon { from: u32, to: u32 }

${names.map(([n, a, b]) => `const I_${n}: Icon = Icon { from: ${a}, to: ${b} }`).join('\n')}

/// Lines (4, x, y, x, y) and cubic curves (8, then four points) on a 24 by 24 grid.
const SHAPES: [f32; ${all.length}] = [
${lines.join('\n')}
]
`)
console.log(names.length, 'icons,', all.length, 'numbers')
