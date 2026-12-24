import { useCallback } from 'react'
import { useStateRef } from './useStateRef'

/** Offset pagination. The `*Ref`s are current right after a setter or
 *  `nextPage()`, so `pagination.nextPage(); void load()` can read the new
 *  offset from `pagination.offsetRef.current`. */
export function usePagination(defaultLimit = 20) {
  const [offset, setOffset, offsetRef] = useStateRef(0)
  const [limit, setLimit, limitRef] = useStateRef(defaultLimit)
  const [total, setTotal, totalRef] = useStateRef(0)

  const nextPage = useCallback(() => {
    if (offsetRef.current + limitRef.current < totalRef.current) {
      setOffset(offsetRef.current + limitRef.current)
    }
  }, [offsetRef, limitRef, totalRef, setOffset])

  const prevPage = useCallback(() => {
    if (offsetRef.current > 0) {
      setOffset(Math.max(0, offsetRef.current - limitRef.current))
    }
  }, [offsetRef, limitRef, setOffset])

  return {
    offset,
    setOffset,
    offsetRef,
    limit,
    setLimit,
    limitRef,
    total,
    setTotal,
    totalRef,
    page: Math.floor(offset / limit) + 1,
    totalPages: Math.ceil(total / limit),
    hasNext: offset + limit < total,
    hasPrev: offset > 0,
    nextPage,
    prevPage,
  }
}
