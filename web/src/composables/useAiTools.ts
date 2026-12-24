import { useState, type RefObject } from 'react'
import { callAiTool } from '../api/ai'
import {
  AI_TOOL_BY_ID,
  currentEntryContext,
  truncateForAi,
  type AiTruncation,
} from './aiToolRegistry'
import type { EditorBuffer } from './editorBuffer'
import { useStateRef } from './useStateRef'
import { errorMessage } from '../utils/errorMessage'
import { useToastStore } from '../stores/toast'

// Re-exported so existing imports from this module keep resolving.
export type { AiTruncation } from './aiToolRegistry'

export interface AiToolsOptions extends EditorBuffer {
  getSelection: () => string
  applyToSelection: (text: string) => void
  cachedSelStart: Readonly<RefObject<number>>
  cachedSelEnd: Readonly<RefObject<number>>
  pushHistory: () => void
  markDirty: () => void
}

/** The callbacks must be stable or read refs only: the first ones are kept. */
export function useAiTools(opts: AiToolsOptions) {
  const [aiLoading, setAiLoading] = useState(false)
  const [aiToolActive, setAiToolActive] = useState<string | null>(null)
  const [aiResult, setAiResult, aiResultRef] = useStateRef<string | null>(null)
  const [aiResultMode, setAiResultMode, aiResultModeRef] = useStateRef<string | null>(null)
  /** Current parameter value for the active tool (mode / language…). */
  const [aiParamValue, setAiParamValue, aiParamValueRef] = useStateRef('')
  /** Non-null when the selection was cut to the backend limit (spec AI3). */
  const [aiTruncation, setAiTruncation] = useState<AiTruncation | null>(null)

  const [engine] = useState(() => {
    const {
      body,
      setBody,
      textarea,
      getSelection,
      applyToSelection,
      cachedSelStart,
      cachedSelEnd,
      pushHistory,
      markDirty,
    } = opts
    let aiOriginalText = ''
    let aiOriginalStart = 0
    let aiOriginalEnd = 0
    /** 0-based retry attempt; each retry bumps backend temperature (spec AI5). */
    let aiAttempt = 0

    async function runAiTool(mode: string, paramOverride?: string, attempt = 0) {
      const def = AI_TOOL_BY_ID[mode]
      if (!def) return

      const selectedText = getSelection()
      if (!selectedText.trim()) {
        useToastStore.getState().error('Select some text in the editor first.')
        return
      }
      // The AI schemas cap text at 50k — an over-long selection would come back
      // as a raw 422 validation toast; fail soft with a clear message instead.
      if (selectedText.length > 50_000) {
        useToastStore.getState().error(
          'AI tools work on selections up to 50,000 characters — shorten the selection and try again.',
        )
        return
      }

      const el = textarea.current
      if (el) {
        const focused = document.activeElement === el
        aiOriginalStart = focused ? el.selectionStart : cachedSelStart.current
        aiOriginalEnd = focused ? el.selectionEnd : cachedSelEnd.current
      } else {
        aiOriginalStart = cachedSelStart.current
        aiOriginalEnd = cachedSelEnd.current
      }
      aiOriginalText = selectedText

      if (paramOverride !== undefined) {
        setAiParamValue(paramOverride)
      } else if (def.param) {
        setAiParamValue(def.param.default)
      }

      // Non-silent truncation (spec AI3): the notice is set BEFORE the request so
      // it is visible while the tool runs, not only with the result.
      const sent = truncateForAi(selectedText)
      setAiTruncation(sent.truncation)
      aiAttempt = attempt

      setAiLoading(true)
      setAiResultMode(mode)
      setAiToolActive(mode)

      try {
        const { text } = await callAiTool(def, sent.text, aiParamValueRef.current, {
          attempt,
          entryContext: currentEntryContext(),
        })
        if (text) {
          setAiResult(text)
        } else {
          // A 200 with empty text used to just stop the spinner with nothing
          // shown — say so instead (the drawer has no result to render).
          useToastStore.getState().error('The model returned no text.')
        }
      } catch (e: unknown) {
        useToastStore.getState().error(`AI tool failed: ${errorMessage(e)}`)
        setAiResultMode(null)
      } finally {
        setAiLoading(false)
        setAiToolActive(null)
      }
    }

    /** The request can run for minutes on a local model; typing while it runs
     *  shifts the captured offsets. Splicing into a stale span would silently
     *  mangle unrelated text, so both apply paths re-validate the anchor first
     *  and bail out (result stays up for Copy) when it has moved. */
    function aiAnchorIsStale(atEnd = false): boolean {
      const original = aiOriginalText
      // runAiTool always captures a non-empty selection, so the empty case is
      // only the legacy append-at-end flow — there is no anchor to invalidate.
      if (!original) return atEnd && aiOriginalEnd > body.current.length
      return atEnd
        ? body.current.slice(aiOriginalEnd - original.length, aiOriginalEnd) !== original
        : body.current.slice(aiOriginalStart, aiOriginalEnd) !== original
    }

    function aiResultReplace() {
      if (!aiResultRef.current) return
      if (aiAnchorIsStale()) {
        useToastStore.getState().error(
          'The text changed while the AI tool ran — reselect and try again.',
        )
        return
      }
      if (aiOriginalText) {
        const el = textarea.current
        if (el) {
          el.focus()
          el.selectionStart = aiOriginalStart
          el.selectionEnd = aiOriginalEnd
        }
        applyToSelection(aiResultRef.current)
      } else {
        setBody(body.current + aiResultRef.current)
        pushHistory()
        markDirty()
      }
      clearAiResult()
    }

    function aiResultInsert() {
      if (!aiResultRef.current) return
      const end = aiOriginalEnd
      // Insert lands right after the original selection — verifying the text
      // just before `end` still matches confirms the point hasn't moved.
      if (aiAnchorIsStale(true)) {
        useToastStore.getState().error(
          'The text changed while the AI tool ran — reselect and try again.',
        )
        return
      }
      setBody(
        body.current.slice(0, end) + '\n' + aiResultRef.current + body.current.slice(end),
      )
      pushHistory()
      markDirty()
      clearAiResult()
    }

    function aiResultRetry() {
      const mode = aiResultModeRef.current
      if (!mode) return
      // Vary the request (spec AI5): next attempt raises the temperature.
      runAiTool(mode, undefined, aiAttempt + 1)
    }

    async function aiResultCopy() {
      if (!aiResultRef.current) return
      // A rejected clipboard permission must not become an unhandled rejection
      // (the copy button would look like it worked) — surface it and keep the
      // result up so the user can retry or copy it manually (EntryEditor's
      // copyToClipboard/cutToClipboard guard pattern).
      try {
        await navigator.clipboard.writeText(aiResultRef.current)
        clearAiResult()
      } catch {
        useToastStore.getState().error(
          'Clipboard unavailable — copy was blocked by the browser.',
        )
      }
    }

    function clearAiResult() {
      setAiResult(null)
      setAiResultMode(null)
      aiOriginalText = ''
      setAiTruncation(null)
    }

    function applyToolParam(value: string) {
      const mode = aiResultModeRef.current
      if (!mode) return
      // A param change is a fresh request, not a retry — reset the attempt.
      runAiTool(mode, value, 0)
    }

    return {
      runAiTool,
      aiResultReplace,
      aiResultInsert,
      aiResultRetry,
      aiResultCopy,
      applyToolParam,
      clearAiResult,
    }
  })

  return {
    aiLoading,
    aiToolActive,
    aiResult,
    aiResultMode,
    aiParamValue,
    aiTruncation,
    ...engine,
  }
}
