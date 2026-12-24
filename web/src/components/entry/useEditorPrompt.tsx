import { useRef, useState } from 'react'
import { useStableCallback } from '../../composables/useStableCallback'
import { onSelf } from '../../utils/events'

export interface PromptRequest {
  title: string
  message?: string
  placeholder?: string
  password?: boolean
}

/**
 * Modal prompt (spec §9 ED9 — native window.prompt is banned here).
 *
 * One small in-editor dialog serves the credential/title prompts: entry title
 * on create, encryption passphrases. `askPrompt` resolves null on cancel.
 */
export function useEditorPrompt(nextTick: (fn: () => void) => void) {
  const [request, setRequest] = useState<PromptRequest | null>(null)
  const [value, setValue] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const resolver = useRef<((value: string | null) => void) | null>(null)

  const askPrompt = useStableCallback((req: PromptRequest): Promise<string | null> => {
    setValue('')
    setRequest(req)
    nextTick(() => input.current?.focus())
    return new Promise((resolve) => {
      resolver.current = resolve
    })
  })

  const settle = useStableCallback((answer: string | null) => {
    setRequest(null)
    resolver.current?.(answer)
    resolver.current = null
  })
  const cancelPrompt = () => settle(null)

  const promptDialog = request && (
    <div
      className="fixed inset-0 z-[220] flex items-center justify-center bg-black/50"
      onClick={onSelf(cancelPrompt)}
    >
      <div className="bg-surface rounded-lg shadow-xl w-80 border border-border p-4">
        <h3 className="text-sm font-semibold text-text-primary mb-2">{request.title}</h3>
        {request.message && <p className="text-xs text-text-secondary mb-3">{request.message}</p>}
        <input
          ref={input}
          value={value}
          type={request.password ? 'password' : 'text'}
          placeholder={request.placeholder ?? ''}
          className="w-full bg-surface-hover border border-border rounded px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent mb-3"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            settle(value)
          }}
        />
        <div className="flex justify-end gap-2">
          <button
            className="px-3 py-1.5 rounded text-xs text-text-secondary hover:text-text-primary cursor-pointer"
            onClick={cancelPrompt}
          >
            Cancel
          </button>
          <button
            className="px-3 py-1.5 rounded bg-accent text-white text-xs cursor-pointer hover:bg-accent-hover transition-colors"
            onClick={() => settle(value)}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  )

  return { askPrompt, promptOpen: request !== null, cancelPrompt, promptDialog }
}
