/**
 * The app's single markdown → sanitized-HTML pipeline.
 *
 * Every render site (editor preview, entry detail, scribble pad, changelog)
 * used to configure `marked` + `DOMPurify` itself; this module owns that setup
 * so the allowlist, GFM/breaks flags and the encrypted-block substitution can't
 * drift between them.
 *
 * ENC blocks (`<!--ENC{…}-->` — AES-encrypted text embedded in a body) are
 * replaced with a non-executable "🔒 Decrypt selection" chip. Encrypted blobs
 * are opaque ciphertext, so rendering them as a chip (instead of letting
 * DOMPurify drop the comment and the text silently vanish) is the readable
 * choice everywhere, including read-only surfaces that have no decrypt handler.
 */
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { API_ORIGIN } from '../api/client'
import { isMobile } from './runtime'

/**
 * Entry and note media have a cached ≤640 px thumbnail endpoint (desktop
 * backend). Preview images are decoded at intrinsic size otherwise, and a
 * long media-heavy entry can push WebKitWebProcess into the gigabytes (a
 * blank window on the desktop build). An explicit `?w=` above the thumbnail
 * size opts out — the user asked for a larger rendering, so the full source
 * is what they get. Sizes at or below 640 still use the thumbnail (that is
 * what new inserts get).
 */
/** `/api/v1/media/u/<uuid>/file` — the body form for photos taken on the
 *  phone. Neither device knows the other's integer ids when it writes the
 *  body, so the shared sync uuid is the address; the desktop backend and
 *  the phone's media:// protocol both resolve it. */
export function portableMediaUrl(uuid: string | null | undefined): string | null {
  return uuid && /^[0-9a-f]{32}$/i.test(uuid) ? `/api/v1/media/u/${uuid.toLowerCase()}/file` : null
}

const PORTABLE_RE = /^\/api\/v1\/media\/u\/([0-9a-f]{32})\/(?:file|thumb)(\?.*)?$/i

/** Entry media `/api/v1/media/<id>/file` and note media
 *  `/api/v1/notes/<noteId>/media/<id>/file` — both have a `/thumb` twin on
 *  the desktop backend. */
const THUMBNAIL_RE = /(\/api\/v1\/(?:notes\/\d+\/)?media\/\d+)\/file(\?.*)?$/

function previewImageSrc(href: string): string {
  const requested = /[?&]w=(\d+)/.exec(href)
  const portable = PORTABLE_RE.exec(href)
  if (portable) {
    const [, uuid, query = ''] = portable
    if (isMobile) return `http://media.localhost/u/${uuid}${query}`
    const kind = requested && Number(requested[1]) > 640 ? 'file' : 'thumb'
    return `${API_ORIGIN}/api/v1/media/u/${uuid}/${kind}${query}`
  }
  if (requested && Number(requested[1]) > 640) return href
  // Keep the query: the resize composable reads the wrapper's encoded size
  // from the DOM src, and applyMediaSize resolves the body's /file token
  // through it (the backend serve routes ignore query params).
  // Note media has no thumbnail form on the phone — its media:// protocol only
  // knows http://media.localhost/note/<id> — so those URLs stay as written.
  if (isMobile && /\/api\/v1\/notes\/\d+\/media\/\d+\/file/.test(href)) return href
  return href.replace(THUMBNAIL_RE, '$1/thumb$2')
}

function escAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

marked.use({
  gfm: true,
  breaks: true,
  renderer: {
    image({ href, title, text }) {
      const attrs = [
        `src="${escAttr(previewImageSrc(href))}"`,
        `alt="${escAttr(text ?? '')}"`,
        'loading="lazy"',
        'decoding="async"',
      ]
      if (title) attrs.push(`title="${escAttr(title)}"`)
      return `<img ${attrs.join(' ')}>`
    },
  },
})

function encChip(enc: string): string {
  return `<span class="enc-block cursor-pointer bg-accent/10 text-accent px-1.5 py-0.5 rounded border border-accent/20 text-[11px] font-medium" data-enc="${enc}">🔒 Decrypt selection</span>`
}

/** Render untrusted markdown to HTML that is safe to inject with v-html. */
export function renderMarkdown(src: string): string {
  let html = marked(src) as string
  // Marked escapes HTML comments into entities; raw comments survive as-is.
  // Both forms must become the chip.
  html = html.replace(/&lt;!--ENC\{([^}]+)\}--&gt;/g, (_, enc) => encChip(enc))
  html = html.replace(/<!--ENC\{([^}]+)\}-->/g, (_, enc) => encChip(enc))
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ['data-enc', 'loading', 'decoding'],
  })
}
