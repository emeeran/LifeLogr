/**
 * True only for an ABSOLUTE http(s)/mailto/tel URL. Relative paths
 * ("/settings"), anchors ("#") and query-only links are in-app and must be
 * left to the router.
 *
 * Do NOT resolve via `new URL(href, window.location.href)`: that turns every
 * in-app link ("/notes" → "http://host/notes") into an "external" http URL,
 * and the capture-phase interceptor then `preventDefault()`s the click — which
 * makes react-router's Link bail, breaking all in-app navigation.
 */
export function isExternalHref(href: string): boolean {
  return /^(https?:|mailto:|tel:)/i.test(href ?? '')
}

/**
 * Open an external URL in a new tab. Only http(s)/mailto/tel are ever
 * dispatched — anything else is a no-op. Exported for call sites that open
 * URLs programmatically (e.g. the cloud-backup OAuth consent hand-off).
 */
export function openExternal(href: string): void {
  if (!isExternalHref(href)) return
  window.open(href, '_blank', 'noopener,noreferrer')
}

/**
 * Document-level delegated click handler: any `<a href>` pointing at an
 * external scheme opens in a new tab instead of replacing the app.
 * Internal/relative links (react-router) are left untouched. Returns a cleanup.
 */
export function installExternalLinkInterceptor(): () => void {
  const onClick = (e: MouseEvent) => {
    const target = e.target as Element | null
    const a = target?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a) return
    const href = a.getAttribute('href') || ''
    if (!isExternalHref(href)) return
    e.preventDefault()
    openExternal(href)
  }
  // Capture phase so we intercept before default navigation / router handling.
  document.addEventListener('click', onClick, true)
  return () => document.removeEventListener('click', onClick, true)
}
