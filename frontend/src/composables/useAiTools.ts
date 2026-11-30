import { ref, type Ref } from 'vue'
import { callAiTool } from '../api/ai'
import {
  AI_TOOL_BY_ID,
  currentEntryContext,
  truncateForAi,
  type AiTruncation,
} from './aiToolRegistry'
import { errorMessage } from '../utils/errorMessage'
import { useToastStore } from '../stores/toast'

// Re-exported so existing imports from this module keep resolving.
export type { AiToolMode, AiTruncation } from './aiToolRegistry'

export function useAiTools(
  body: Ref<string>,
  getSelection: () => string,
  applyToSelection: (text: string) => void,
  cachedSelStart: Ref<number>,
  cachedSelEnd: Ref<number>,
  textarea: Ref<HTMLTextAreaElement | null>,
  pushHistory: () => void,
  markDirty: () => void,
) {
  const aiLoading = ref(false)
  const aiToolActive = ref<string | null>(null)
  const aiResult = ref<string | null>(null)
  const aiResultMode = ref<string | null>(null)
  const aiOriginalText = ref('')
  const aiOriginalStart = ref(0)
  const aiOriginalEnd = ref(0)
  /** Current parameter value for the active tool (mode / language…). */
  const aiParamValue = ref<string>('')
  /** Non-null when the selection was cut to the backend limit (spec AI3). */
  const aiTruncation = ref<AiTruncation | null>(null)
  /** 0-based retry attempt; each retry bumps backend temperature (spec AI5). */
  const aiAttempt = ref(0)

  async function runAiTool(mode: string, paramOverride?: string, attempt = 0) {
    const def = AI_TOOL_BY_ID[mode]
    if (!def) return

    const selectedText = getSelection()
    if (!selectedText.trim()) {
      useToastStore().error('Select some text in the editor first.')
      return
    }
    // The AI schemas cap text at 50k — an over-long selection would come back
    // as a raw 422 validation toast; fail soft with a clear message instead.
    if (selectedText.length > 50_000) {
      useToastStore().error(
        'AI tools work on selections up to 50,000 characters — shorten the selection and try again.',
      )
      return
    }

    const el = textarea.value
    if (el) {
      const focused = document.activeElement === el
      aiOriginalStart.value = focused ? el.selectionStart : cachedSelStart.value
      aiOriginalEnd.value = focused ? el.selectionEnd : cachedSelEnd.value
    } else {
      aiOriginalStart.value = cachedSelStart.value
      aiOriginalEnd.value = cachedSelEnd.value
    }
    aiOriginalText.value = selectedText

    if (paramOverride !== undefined) {
      aiParamValue.value = paramOverride
    } else if (def.param) {
      aiParamValue.value = def.param.default
    }

    // Non-silent truncation (spec AI3): the notice is set BEFORE the request so
    // it is visible while the tool runs, not only with the result.
    const sent = truncateForAi(selectedText)
    aiTruncation.value = sent.truncation
    aiAttempt.value = attempt

    aiLoading.value = true
    aiResultMode.value = mode
    aiToolActive.value = mode

    try {
      const { text } = await callAiTool(def, sent.text, aiParamValue.value, {
        attempt,
        entryContext: currentEntryContext(),
      })
      if (text) {
        aiResult.value = text
      } else {
        // A 200 with empty text used to just stop the spinner with nothing
        // shown — say so instead (the drawer has no result to render).
        useToastStore().error('The model returned no text.')
      }
    } catch (e: unknown) {
      useToastStore().error(`AI tool failed: ${errorMessage(e)}`)
      aiResultMode.value = null
    } finally {
      aiLoading.value = false
      aiToolActive.value = null
    }
  }

  /** The request can run for minutes on a local model; typing while it runs
   *  shifts the captured offsets. Splicing into a stale span would silently
   *  mangle unrelated text, so both apply paths re-validate the anchor first
   *  and bail out (result stays up for Copy) when it has moved. */
  function aiAnchorIsStale(atEnd = false): boolean {
    const original = aiOriginalText.value
    // runAiTool always captures a non-empty selection, so the empty case is
    // only the legacy append-at-end flow — there is no anchor to invalidate.
    if (!original) return atEnd && aiOriginalEnd.value > body.value.length
    return atEnd
      ? body.value.slice(aiOriginalEnd.value - original.length, aiOriginalEnd.value) !== original
      : body.value.slice(aiOriginalStart.value, aiOriginalEnd.value) !== original
  }

  function aiResultReplace() {
    if (!aiResult.value) return
    if (aiAnchorIsStale()) {
      useToastStore().error(
        'The text changed while the AI tool ran — reselect and try again.',
      )
      return
    }
    if (aiOriginalText.value) {
      const el = textarea.value
      if (el) {
        el.focus()
        el.selectionStart = aiOriginalStart.value
        el.selectionEnd = aiOriginalEnd.value
      }
      applyToSelection(aiResult.value)
    } else {
      body.value += aiResult.value
      pushHistory()
      markDirty()
    }
    clearAiResult()
  }

  function aiResultInsert() {
    if (!aiResult.value) return
    const end = aiOriginalEnd.value
    // Insert lands right after the original selection — verifying the text
    // just before `end` still matches confirms the point hasn't moved.
    if (aiAnchorIsStale(true)) {
      useToastStore().error(
        'The text changed while the AI tool ran — reselect and try again.',
      )
      return
    }
    body.value =
      body.value.slice(0, end) + '\n' + aiResult.value + body.value.slice(end)
    pushHistory()
    markDirty()
    clearAiResult()
  }

  function aiResultRetry() {
    const mode = aiResultMode.value
    if (!mode) return
    // Vary the request (spec AI5): next attempt raises the temperature.
    runAiTool(mode, undefined, aiAttempt.value + 1)
  }

  async function aiResultCopy() {
    if (!aiResult.value) return
    // A rejected clipboard permission must not become an unhandled rejection
    // (the copy button would look like it worked) — surface it and keep the
    // result up so the user can retry or copy it manually (EntryEditor's
    // copyToClipboard/cutToClipboard guard pattern).
    try {
      await navigator.clipboard.writeText(aiResult.value)
      clearAiResult()
    } catch {
      useToastStore().error(
        'Clipboard unavailable — copy was blocked by the browser.',
      )
    }
  }

  function clearAiResult() {
    aiResult.value = null
    aiResultMode.value = null
    aiOriginalText.value = ''
    aiTruncation.value = null
  }

  function applyToolParam(value: string) {
    const mode = aiResultMode.value
    if (!mode) return
    // A param change is a fresh request, not a retry — reset the attempt.
    runAiTool(mode, value, 0)
  }

  return {
    aiLoading,
    aiToolActive,
    aiResult,
    aiResultMode,
    aiOriginalText,
    aiOriginalStart,
    aiOriginalEnd,
    aiParamValue,
    aiTruncation,
    aiAttempt,
    runAiTool,
    aiResultReplace,
    aiResultInsert,
    aiResultRetry,
    aiResultCopy,
    applyToolParam,
    clearAiResult,
  }
}
