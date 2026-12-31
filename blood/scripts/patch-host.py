"""Adapts the browser host files that ship with ui.web, checking that each place is still there.

Usage: python3 scripts/patch-host.py HOST_JS_DIR OUT_DIR
render.js  places text where a browser would place it on a page, and knows the extra text looks of view/kit.blood.
host.js    redraws when the app asks for it.
"""
import pathlib
import sys

source, out = map(pathlib.Path, sys.argv[1:3])

FACES = """
// The looks of view/kit.blood beyond the package's own: weight and slant, letter spacing, fixed width.
const LOOKS = { 1: ['500', 0], 16: ['650', 0], 17: ['750', 0], 18: ['italic 500', 0], 19: ['500', 0, 1], 20: ['700', -0.35], 21: ['600', 0.44], 22: ['700', 0.78], 23: ['600', -0.325], 24: ['600', 0.3],
  25: ['500', 0.25], 26: ['700', 0.45], 27: ['500', 3.3, 1], 28: ['750', -1.12], 29: ['700', 0.3], 30: ['600', -0.3], 31: ['700', 0.5], 32: ['700', -0.23], 33: ['600', -0.5], 34: ['700', 0.6], 35: ['500', 3.3] }
const SANS = "system-ui,-apple-system,'Segoe UI','Noto Sans',sans-serif", FIXED = "'JetBrains Mono','Fira Code',monospace"
const fontOf = (face, size) => LOOKS[face] ? `${LOOKS[face][0]} ${size}px ${LOOKS[face][2] ? FIXED : SANS}` : (FACES[face] ?? FACES[0]).replace('{s}', String(size))
const rises = new Map(), widths = new Map()
let ruler = null
const rule = font => { ruler ??= document.createElement('canvas').getContext('2d'); ruler.font = font; return ruler }
// Half the space left in a line goes above the text, as on a page.
function baseline(font, h) {
  let m = rises.get(font)
  if (!m) { const b = rule(font).measureText('x'); m = [Math.round(b.fontBoundingBoxAscent), Math.round(b.fontBoundingBoxDescent)]; rises.set(font, m) }
  return Math.floor((h - m[0] - m[1]) / 2) + m[0]
}
export function textWidth(text, size, face) {
  const key = `${face} ${size} ${text}`, had = widths.get(key)
  if (had !== undefined) return had
  if (widths.size > 20000) widths.clear()
  const w = rule(fontOf(face, size)).measureText(text).width + (LOOKS[face]?.[1] ?? 0) * [...text].length
  widths.set(key, w)
  return w
}
"""

RENDER = [
    ("  if (!hasRunBox(r)) return\n  const { text, face", "  if (!hasRunBox(r) || r.face & 64) return\n  const { text, face"),
    ("export const load = async path => {", FACES + "\nexport const load = async path => {"),
    ("""    if (
      clipState === 'none' ||
      bounds[0] < x || bounds[1] < y ||
      endExceeds(bounds[0], bounds[2], x, w) || endExceeds(bounds[1], bounds[3], y, h)
    ) {
      ink.beginPath()
      ink.rect(x, y, w, h)
      ink.clip()
    }
    ink.font = (FACES[face] ?? FACES[0]).replace('{s}', String(size))
""", """    ink.font = fontOf(face, size)
    ink.letterSpacing = `${LOOKS[face]?.[1] ?? 0}px`
"""),
    ("    const cy = Math.round((y + h / 2) * scale) / scale\n", "    const cy = Math.round((y + baseline(ink.font, h)) * scale) / scale\n"),
    ("  ink.textBaseline = 'middle'\n  for (const r of list) paintRun(ink, r, scale)", "  ink.textBaseline = 'alphabetic'\n  for (const r of list) paintRun(ink, r, scale)"),
]
# Text gets the screen's own smoothing only on a canvas that shows nothing behind it. So the page is one solid
# canvas, and what opens over it is painted twice: on a clear canvas, for its shadow and the dimming, and on a
# solid one cut to the panels.
RENDER += [
    ("  if (typeof navigator !== 'undefined' && navigator.gpu) {", "  if (false) {"),
    ("      const baseInterleave = needsInterleave(baseShapeCount, baseBandMax, baseRuns)\n      const ovInterleave = needsInterleave(ovShapeCount, ovBandMax, ovRuns)\n      if (showShapes && showLabels && baseInterleave) {",
     "      const baseInterleave = true, ovInterleave = true\n      if (showShapes && showLabels && baseInterleave) {"),
    ("        composite2dLayer(overlayInk, true, ovRuns, ovRunBuckets)\n", """        composite2dLayer(overlayInk, true, ovRuns, ovRunBuckets)
        const crisp = targets.crisp, cut = panelPath(frame.surfaces)
        crisp.canvas.style.visibility = cut ? 'visible' : 'hidden'
        if (cut) {
          crisp.canvas.style.clipPath = `path("${cut}")`
          crisp.setTransform(scale, 0, 0, scale, 0, 0)
          crisp.fillRect(0, 0, w, h)
          composite2dLayer(crisp, true, ovRuns, ovRunBuckets)
        }
"""),
]
FACES += """
// The outline of every panel that is open, from the slots view/over.blood marks them with.
const PANEL_SLOT = 100, PANEL_END = 1000
function panelPath(surfaces) {
  let path = ''
  for (const s of surfaces ?? []) {
    if (!s.visible || s.slotId < PANEL_SLOT || s.slotId >= PANEL_END) continue
    const [x, y, w, h] = s.rect, r = (s.slotId - PANEL_SLOT) % 20
    path += `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`
  }
  return path
}
"""
RENDER[RENDER.index(next(c for c in RENDER if c[0].startswith("export const load")))] = ("export const load = async path => {", FACES + "\nexport const load = async path => {")
# Boxes and icons go to whole pixels only when they are painted, as on a page, so text keeps its exact place.
RENDER += [
    ("""    const x = data.getFloat32(p + QUAD.rect, true)
    const y = data.getFloat32(p + QUAD.rect + 4, true)
    const w = data.getFloat32(p + QUAD.rect + 8, true)
    const h = data.getFloat32(p + QUAD.rect + 12, true)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || !(w > 0 && h > 0)) return
    const kind = data.getUint32(p + QUAD.kind, true)
    const radii = [""", """    const rx = data.getFloat32(p + QUAD.rect, true), ry = data.getFloat32(p + QUAD.rect + 4, true)
    const x = whole(rx, scale), y = whole(ry, scale)
    const w = whole(rx + data.getFloat32(p + QUAD.rect + 8, true), scale) - x
    const h = whole(ry + data.getFloat32(p + QUAD.rect + 12, true), scale) - y
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || !(w > 0 && h > 0)) return
    const kind = data.getUint32(p + QUAD.kind, true)
    const radii = ["""),
    ("function createStrokePainter(ctx, frame, data, fbClipCount) {\n", "function createStrokePainter(ctx, frame, data, fbClipCount) {\n  let ox = 0, oy = 0\n"),
    ("""    const x0 = data.getFloat32(p + STROKE.ctrl, true)
    const y0 = data.getFloat32(p + STROKE.ctrl + 4, true)
    const cx = data.getFloat32(p + STROKE.ctrl + 8, true)
    const cy = data.getFloat32(p + STROKE.ctrl + 12, true)
    const x1 = data.getFloat32(p + STROKE.endW, true)
    const y1 = data.getFloat32(p + STROKE.endW + 4, true)
    const hw = data.getFloat32(p + STROKE.endW + 8, true)
""", """    const hw = data.getFloat32(p + STROKE.endW + 8, true)
    if (hw === CORNER_WIDTH / 2) {
      const x = data.getFloat32(p + STROKE.ctrl, true), y = data.getFloat32(p + STROKE.ctrl + 4, true)
      ox = Math.round(x) - x
      oy = Math.round(y) - y
      return
    }
    const turns = kind === STROKE_KIND.arc
    const x0 = data.getFloat32(p + STROKE.ctrl, true) + ox
    const y0 = data.getFloat32(p + STROKE.ctrl + 4, true) + oy
    const cx = data.getFloat32(p + STROKE.ctrl + 8, true) + (turns ? 0 : ox)
    const cy = data.getFloat32(p + STROKE.ctrl + 12, true) + (turns ? 0 : oy)
    const x1 = data.getFloat32(p + STROKE.endW, true) + (turns ? 0 : ox)
    const y1 = data.getFloat32(p + STROKE.endW + 4, true) + (turns ? 0 : oy)
"""),
]
FACES += """
const whole = (n, scale) => Math.round(n * scale) / scale
// A line this wide is no line: it says where the next drawing's top left corner is (view/kit.blood).
const CORNER_WIDTH = 0.0078125
"""
RENDER[RENDER.index(next(c for c in RENDER if c[0].startswith("export const load")))] = ("export const load = async path => {", FACES + "\nexport const load = async path => {")
HOST = [
    ("listen(window, 'resize', resize)", "listen(window, 'resize', resize)\n    listen(window, 'lifelogr-redraw', () => send(0))"),
    ("  const ink = labelsEl.getContext('2d')\n", "  const ink = labelsEl.getContext('2d', { alpha: false })\n  const crisp = el('crisp').getContext('2d', { alpha: false })\n"),
    ("  const overlayInk = overlayLabels.getContext('2d')\n", "  const overlayInk = overlayLabels.getContext('2d')\n  surface.insertBefore(el('crisp'), accessOverlay)\n"),
    ("{ baseInk: ink, overlayInk, showShapes, showLabels }", "{ baseInk: ink, overlayInk, crisp, showShapes, showLabels }"),
    ("const placeholder = readOnly ? '' : (c.name ?? '')", "const placeholder = readOnly ? '' : (HINTS[c.name] ?? c.name ?? '')"),
    ("const HOST_STYLE_ID =", """// What an empty box shows, where that is not its name.
const HINTS = { 'Entry date': 'dd-mm-yyyy', 'Entry title': 'Untitled', 'Note title': 'Untitled note', 'Add tag': '+ tag', 'Search notes': 'Search notes…  (Ctrl+P to jump)', 'Search journals & notes': 'Search journals & notes… (Ctrl+K)', 'Find a setting': 'Find a setting…', 'Day of the month': '1' }
if (innerWidth < 760) Object.assign(HINTS, { 'Entry title': 'Title (optional)', 'Search notes': 'Search notes' })
const HOST_STYLE_ID ="""),
]


def patch(name, changes):
    text = (source / name).read_text()
    for old, new in changes:
        if text.count(old) != 1:
            sys.exit(f"ui.web {name} changed: update scripts/patch-host.py ({old.strip().splitlines()[0]})")
        text = text.replace(old, new)
    (out / name).write_text(text)


patch("render.js", RENDER)
patch("host.js", HOST)
