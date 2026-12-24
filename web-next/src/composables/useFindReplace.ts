import { useState } from 'react'
import type { EditorBuffer } from './editorBuffer'
import { useNextTick } from './useNextTick'
import { useStateRef } from './useStateRef'

export function useFindReplace(buffer: EditorBuffer, pushHistory: () => void) {
  const [showFind, setShowFind, showFindRef] = useStateRef(false)
  const [findQuery, setFindQuery, findQueryRef] = useStateRef('')
  const [replaceQuery, setReplaceQuery, replaceQueryRef] = useStateRef('')
  const [findIndex, setFindIndex, findIndexRef] = useStateRef(-1)
  const [findCount, setFindCount] = useState(0)
  const nextTick = useNextTick()

  const [engine] = useState(() => {
    const { body, setBody, textarea } = buffer

    /** Searched on demand (jump / replace), not per keystroke: the count in
     *  the find bar therefore updates when a match is visited. */
    function findMatches(): number[] {
      if (!findQueryRef.current) {
        setFindIndex(-1)
        setFindCount(0)
        return []
      }
      const matches: number[] = []
      const q = findQueryRef.current.toLowerCase()
      const txt = body.current.toLowerCase()
      let i = -1
      while ((i = txt.indexOf(q, i + 1)) !== -1) matches.push(i)
      setFindCount(matches.length)
      return matches
    }

    function jumpToMatch(dir: 1 | -1 = 1) {
      const matches = findMatches()
      if (!matches.length) {
        setFindIndex(-1)
        return
      }
      if (findIndexRef.current === -1) {
        setFindIndex(0)
      } else {
        setFindIndex((findIndexRef.current + dir + matches.length) % matches.length)
      }
      const pos = matches[findIndexRef.current]
      nextTick(() => {
        const el = textarea.current
        if (!el) return
        el.focus()
        el.selectionStart = pos
        el.selectionEnd = pos + findQueryRef.current.length
      })
    }

    function replaceOne() {
      if (findIndexRef.current < 0) return
      const matches = findMatches()
      if (!matches.length) return
      const pos = matches[findIndexRef.current]
      setBody(
        body.current.slice(0, pos) +
          replaceQueryRef.current +
          body.current.slice(pos + findQueryRef.current.length),
      )
      pushHistory()
      nextTick(() => jumpToMatch(1))
    }

    function replaceAll() {
      if (!findQueryRef.current) return
      setBody(body.current.split(findQueryRef.current).join(replaceQueryRef.current))
      pushHistory()
      setFindIndex(-1)
    }

    return { jumpToMatch, replaceOne, replaceAll }
  })

  return {
    showFind,
    setShowFind,
    showFindRef,
    findQuery,
    setFindQuery,
    findQueryRef,
    replaceQuery,
    setReplaceQuery,
    findIndex,
    setFindIndex,
    findCount,
    ...engine,
  }
}
