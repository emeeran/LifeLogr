/** URL prompt for the web-page clip (the page's text is extracted server-side). */
import { useState } from 'react'
import { onSelf } from '../../utils/events'
import './WebClipModal.css'

export interface WebClipModalProps {
  onClip?: (url: string) => void
  onCancel?: () => void
}

export default function WebClipModal({ onClip, onCancel }: WebClipModalProps) {
  const [url, setUrl] = useState('')

  function submit() {
    const u = url.trim()
    if (!u) return
    onClip?.(/^https?:\/\//i.test(u) ? u : 'https://' + u)
  }

  return (
    <div className="wc-mask" onClick={onSelf(() => onCancel?.())}>
      <div className="wc-modal">
        <div className="wc-title">Clip web page</div>
        <p className="wc-sub">
          On desktop the page is captured as a picture and OCR'd; otherwise its text is extracted.
        </p>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          type="url"
          placeholder="https://example.com/article"
          className="wc-input"
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
            else if (e.key === 'Escape') onCancel?.()
          }}
        />
        <div className="wc-actions">
          <button className="wc-btn wc-cancel" onClick={() => onCancel?.()}>
            Cancel
          </button>
          <button className="wc-btn wc-go" disabled={!url.trim()} onClick={submit}>
            Clip
          </button>
        </div>
      </div>
    </div>
  )
}
