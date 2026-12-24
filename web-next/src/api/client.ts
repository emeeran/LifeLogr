/** Path prefix of every backend endpoint. The app is always served from the
 *  backend's own origin (or the Vite proxy), so URLs stay relative. */
export const API_BASE_PATH = '/api/v1'

/** Default request timeout. Generous, but no request hangs forever. */
const DEFAULT_TIMEOUT_MS = 30_000
/** Uploads (media / backup import / entry import) can be large and slow. */
export const UPLOAD_TIMEOUT_MS = 300_000

/** Extract the backend's `detail` field from an error body — parsed once, here,
 *  so callers never regex raw `API 500: {"detail": …}` strings again. */
async function parseDetail(res: Response): Promise<string> {
  let body: string
  try {
    body = await res.text()
  } catch {
    return ''
  }
  if (!body) return ''
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed === 'string') return parsed
    if (parsed && typeof parsed === 'object') {
      const detail = (parsed as { detail?: unknown }).detail
      if (typeof detail === 'string') return detail
      if (detail != null) return JSON.stringify(detail)
    }
  } catch {
    /* body wasn't JSON — fall through to the raw text */
  }
  return body
}

/** Typed error for every non-2xx response `request()` sees.
 *  `detail` is the backend's message (parsed from the JSON body when possible);
 *  `message` is the human-readable form components can show directly. */
export class ApiError extends Error {
  readonly status: number
  readonly detail: string
  constructor(status: number, detail: string) {
    super(ApiError.humanize(detail, status))
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }

  /** FastAPI 422 bodies arrive as a JSON array of validation objects — show
   *  just the human `msg` parts ("end_at must not be before start_at"),
   *  not the whole JSON wall. Non-validation shapes pass through untouched. */
  private static humanize(detail: string, status: number): string {
    if (!detail || detail[0] !== '[') return detail || `Request failed (${status})`
    try {
      const parsed: unknown = JSON.parse(detail)
      if (!Array.isArray(parsed)) return detail
      const msgs = parsed
        .map((item) =>
          typeof item === 'object' && item !== null && typeof (item as { msg?: unknown }).msg === 'string'
            ? (item as { msg: string }).msg.replace(/^Value error,\s*/i, '')
            : null,
        )
        .filter((m): m is string => m !== null)
      return msgs.length ? msgs.join('; ') : detail
    } catch {
      return detail
    }
  }
}

export interface RequestOptions extends RequestInit {
  /** Abort the request after this many ms (default 30s). Pass a larger value
   *  (or `UPLOAD_TIMEOUT_MS`) for big uploads. */
  timeoutMs?: number
}

/**
 * POST/GET/… JSON transport used by every api/* module. Throws `ApiError`
 * (never a bare string) on non-2xx responses.
 */
async function request<T>(
  path: string,
  options?: RequestOptions,
  config?: { signal?: AbortSignal },
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options?.headers as Record<string, string>),
  }
  // Don't set Content-Type if body is FormData — let the browser set multipart boundary
  if (!headers['Content-Type'] && !(options?.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
  }
  // Combine the caller's signal (if any) with the timeout into one controller.
  const controller = new AbortController()
  const external = config?.signal ?? options?.signal ?? null
  const onAbort = () => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', onAbort, { once: true })
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const timer =
    timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const res = await fetch(`${API_BASE_PATH}${path}`, {
      ...options,
      headers,
      signal: controller.signal,
    })
    if (!res.ok) throw new ApiError(res.status, await parseDetail(res))
    if (res.status === 204) return undefined as T
    return (await res.json()) as T
  } finally {
    if (timer) clearTimeout(timer)
    external?.removeEventListener('abort', onAbort)
  }
}

function formDataRequest<T>(path: string, formData: FormData): Promise<T> {
  // Multipart bodies are uploads — give them the long timeout by default.
  return request<T>(path, {
    method: 'POST',
    body: formData,
    timeoutMs: UPLOAD_TIMEOUT_MS,
  })
}

/** GET a binary payload (e.g. job results, note exports) with the same error contract
 *  as `request()` — throws `ApiError` carrying the backend's `detail` instead
 *  of handing the caller a non-ok response to interpret. */
export async function blobRequest(path: string): Promise<Blob> {
  const res = await fetch(`${API_BASE_PATH}${path}`, {
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  })
  if (!res.ok) throw new ApiError(res.status, await parseDetail(res))
  return await res.blob()
}

/** GET a text payload (HTML / Diarium exports) with the same error contract
 *  as `request()` — throws `ApiError` carrying the backend's `detail`. */
export async function textRequest(path: string): Promise<string> {
  const res = await fetch(`${API_BASE_PATH}${path}`, {
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  })
  if (!res.ok) throw new ApiError(res.status, await parseDetail(res))
  return await res.text()
}

export { request, formDataRequest }
