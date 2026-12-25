import { useState } from 'react'
import { AlertCircle, Check, CheckCircle, Cloud, Copy, Eraser, Loader, Sparkles } from 'lucide-react'
import { aiStatus, callAiTool } from '../../api/ai'
import { getEgressReport } from '../../api/system'
import {
  AI_TOOLS,
  AI_TOOL_BY_ID,
  currentEntryContext,
  truncateForAi,
  type AiTruncation,
} from '../../composables/aiToolRegistry'
import { useMounted } from '../../composables/useMounted'
import { useStateRef } from '../../composables/useStateRef'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'

export interface AiDrawerPanelProps {
  /** The editor's selected text ('' when nothing is selected). */
  getSelection: () => string
  /** Replace the selection (or insert at the caret). */
  applyText: (text: string) => void
}

const SECONDARY =
  'px-2.5 py-1.5 bg-surface-hover text-text-secondary rounded text-[10px] font-medium hover:text-text-primary transition-colors'

export default function AiDrawerPanel({ getSelection, applyText }: AiDrawerPanelProps) {
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState('')
  const [originalText, setOriginalText] = useState('')
  const [mode, setMode] = useState('grammar')
  const [error, setError] = useState('')
  const [available, setAvailable] = useState<boolean | null>(null)
  const [selectedParam, setSelectedParam, selectedParamRef] = useStateRef('')
  /** Non-null when the selection was cut to the backend limit (spec AI3). */
  const [truncation, setTruncation] = useState<AiTruncation | null>(null)
  /** 0-based retry attempt; each retry bumps backend temperature (spec AI5). */
  const [attempt, setAttempt] = useState(0)
  // Per-invocation transparency: if the active AI provider is in the cloud, the
  // selected text leaves the device. Surfaced as a badge in the drawer header.
  const [leavesDevice, setLeavesDevice] = useState(false)
  const [copied, setCopied] = useState(false)

  const param = AI_TOOL_BY_ID[mode]?.param

  useMounted(() => {
    aiStatus()
      .then((s) => setAvailable(s.ollama_available && s.model_loaded))
      .catch(() => setAvailable(false))
    getEgressReport()
      .then((report) => setLeavesDevice(report.cloud_ai.leaves_device))
      .catch(() => setLeavesDevice(false))
  })

  async function runTool(toolId: string, nextAttempt = 0) {
    const def = AI_TOOL_BY_ID[toolId]
    if (!def) return
    const selected = getSelection()
    if (!selected.trim()) {
      setError('Please select some text in the editor first.')
      return
    }

    setMode(toolId)
    if (def.param) setSelectedParam(def.param.default)
    // Non-silent truncation (spec AI3): visible while the tool runs, before the
    // result renders.
    const sent = truncateForAi(selected)
    setTruncation(sent.truncation)
    setAttempt(nextAttempt)
    setLoading(true)
    setError('')
    setResult('')
    setOriginalText(selected)

    try {
      const { text } = await callAiTool(def, sent.text, selectedParamRef.current, {
        attempt: nextAttempt,
        entryContext: currentEntryContext(),
      })
      setResult(text)
    } catch (e: unknown) {
      setError(errorMessage(e) || 'AI service unavailable')
    } finally {
      setLoading(false)
    }
  }

  function applyResult() {
    applyText(result)
    setResult('')
    setOriginalText('')
  }

  function clearResult() {
    setResult('')
    setOriginalText('')
    setError('')
    setTruncation(null)
  }

  function copyResult() {
    void navigator.clipboard.writeText(result).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div className="flex flex-col h-full bg-surface">
      {/* Status */}
      <div className="px-3 py-2 border-b border-border space-y-1.5">
        <div className="flex items-center justify-between">
          {available === false ? (
            <span className="text-[10px] text-red-400 flex items-center gap-1">
              <AlertCircle size={11} /> Offline
            </span>
          ) : available ? (
            <span className="text-[10px] text-green-400 flex items-center gap-1">
              <CheckCircle size={11} /> Ready
            </span>
          ) : (
            <span className="text-[10px] text-text-muted animate-pulse">...</span>
          )}
          {leavesDevice && (
            <span
              className="inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
              title="The active AI provider is in the cloud — the selected text leaves your device when you run a tool."
            >
              <Cloud size={10} /> leaves device
            </span>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        <div className="p-3 space-y-3">
          {/* Compact tool grid (data-driven from the registry) */}
          <div className="grid grid-cols-2 gap-1">
            {AI_TOOLS.map((tool) => (
              <button
                key={tool.id}
                onClick={() => void runTool(tool.id)}
                disabled={loading}
                className="flex items-center justify-center gap-1 px-2 py-1.5 rounded bg-surface-hover/50 hover:bg-accent/10 hover:text-accent transition-all text-[11px] text-text-secondary disabled:opacity-50"
              >
                <tool.icon size={12} /> {tool.label}
              </button>
            ))}
          </div>

          {/* Parameter pills for the active tool (tone / voice / language) */}
          {param && (
            <div className="flex gap-1 flex-wrap">
              {param.options.map((opt) => (
                <button
                  key={opt}
                  onClick={() => setSelectedParam(opt)}
                  className={cx(
                    'px-1.5 py-0.5 rounded text-[9px] cursor-pointer transition-colors capitalize',
                    selectedParam === opt
                      ? 'bg-accent text-white'
                      : 'bg-surface-hover text-text-muted hover:text-text-primary',
                  )}
                >
                  {opt}
                </button>
              ))}
            </div>
          )}

          {/* Processing State */}
          {loading && (
            <div className="flex flex-col items-center justify-center py-4 space-y-2">
              <Loader size={20} className="text-accent animate-spin" />
              <span className="text-[10px] text-text-muted">Thinking...</span>
            </div>
          )}

          {/* Error State */}
          {error && (
            <div className="p-2 bg-red-400/10 border border-red-400/20 rounded flex items-start gap-1.5">
              <AlertCircle size={12} className="text-red-400 shrink-0 mt-0.5" />
              <span className="text-[10px] text-red-400 leading-tight">{error}</span>
            </div>
          )}

          {/* Non-silent truncation notice (spec AI3) */}
          {truncation && (
            <div className="p-2 bg-amber-400/10 border border-amber-400/20 rounded">
              <span className="text-[10px] text-amber-700 dark:text-amber-300 leading-tight">
                {`Selection is ${truncation.total.toLocaleString()} characters — only the first ${truncation.sent.toLocaleString()} were sent to the model.`}
              </span>
            </div>
          )}

          {/* Result */}
          {result && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-text-muted uppercase tracking-wider">
                  Result
                </span>
                <button
                  onClick={clearResult}
                  className="p-0.5 hover:bg-surface-hover rounded transition-colors text-text-muted"
                >
                  <Eraser size={11} />
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="p-2 rounded bg-surface-hover border border-border">
                  <div className="text-[9px] text-text-muted uppercase font-bold mb-0.5 opacity-50">
                    Original
                  </div>
                  <div className="text-[10px] text-text-secondary line-through opacity-60 italic whitespace-pre-wrap">
                    {originalText}
                  </div>
                </div>

                <div className="p-2 rounded bg-accent/5 border border-accent/20">
                  <div className="text-[9px] text-accent uppercase font-bold mb-0.5">AI Result</div>
                  <div className="text-[10px] text-text-primary whitespace-pre-wrap">{result}</div>
                </div>
              </div>

              <div className="flex gap-1.5">
                <button
                  onClick={applyResult}
                  className="flex-1 py-1.5 bg-accent text-white rounded text-[10px] font-medium hover:bg-accent-hover transition-colors"
                >
                  Replace
                </button>
                <button onClick={copyResult} className={`${SECONDARY} flex items-center gap-0.5`}>
                  {copied ? <Check size={10} className="text-green-400" /> : <Copy size={10} />}
                  {copied ? 'Done' : 'Copy'}
                </button>
                <button onClick={() => void runTool(mode, attempt + 1)} className={SECONDARY}>
                  Retry
                </button>
                <button onClick={clearResult} className={SECONDARY}>
                  Discard
                </button>
              </div>
            </div>
          )}

          {/* Empty State */}
          {!loading && !result && !error && (
            <div className="flex flex-col items-center justify-center py-8 text-center space-y-2 opacity-40">
              <Sparkles size={24} className="text-text-muted" />
              <div className="text-[10px] text-text-muted leading-tight">
                Select text and choose a tool.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
