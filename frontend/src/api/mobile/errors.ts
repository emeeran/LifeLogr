// Error mapping between the Rust command surface's `{ status, detail }`
// wire errors and the frontend's `ApiError` — every existing toast /
// storeError path keeps working unchanged on mobile.

import { ApiError } from '../client'

interface WireError {
  status?: number
  detail?: string
}

export function toApiError(thrown: unknown): ApiError {
  if (thrown instanceof ApiError) return thrown
  if (thrown && typeof thrown === 'object' && 'status' in thrown) {
    const wire = thrown as WireError
    return new ApiError(wire.status ?? 500, wire.detail ?? '')
  }
  // Rust panics / invoke transport failures arrive as plain strings.
  const detail = typeof thrown === 'string' ? thrown : 'Mobile store error'
  return new ApiError(500, detail)
}

/** Desktop-only endpoints resolve to a friendly 404 — this is also the cheap
 *  capability gate: any api/* module path without a mobile route lands here. */
export function notAvailableOnMobile(path: string): ApiError {
  return new ApiError(404, `Not available on mobile: ${path} (desktop-only feature)`)
}
