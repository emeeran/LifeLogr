import { useState } from 'react'
import { Search, X } from 'lucide-react'
import { cx } from '../../utils/cx'

const CATEGORIES = [
  { name: 'Journal', emojis: ['📝', '💭', '✨', '🙏', '🩺', '💡'] },
  {
    name: 'Smileys',
    emojis: [
      '😀', '😃', '😄', '😁', '😅', '😂', '🤣', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘',
      '😗', '😙', '😚', '😋', '😛', '😝', '😜', '🤪', '🤨', '🧐', '🤓', '😎', '🤩', '🥳', '😏', '😒',
      '😞', '😔', '😟', '😕', '🙁', '☹️', '😣', '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡',
      '🤬', '🤯', '😳', '🥵', '🥶', '😱', '😨', '😰', '😥', '😓', '🤔', '🤭', '🤫', '🤥', '😶', '😐',
      '😑', '😬', '🙄', '😯', '😦', '😧', '😮', '😲', '🥱', '😴', '🤤', '😪', '😵', '🤐', '🥴', '🤢',
      '🤮', '🤧', '😷', '🤒', '🤕',
    ],
  },
  {
    name: 'Hearts & Emotions',
    emojis: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖',
      '💘', '💝', '💟', '✨', '⭐', '🌟', '💫', '🔥', '💥', '💢', '💦', '💨', '💤', '💬', '💭',
    ],
  },
  {
    name: 'Gestures',
    emojis: [
      '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '✋', '🤚', '🖐️', '🖖',
      '👋', '🤙', '💪', '🙏', '👏', '🙌', '👐', '🤲', '🤝',
    ],
  },
  {
    name: 'Nature',
    emojis: [
      '🌱', '🌿', '☘️', '🍀', '🍃', '🍂', '🍁', '🍄', '🐚', '🌹', '🌷', '🌼', '🌻', '🌞', '🌙', '⭐',
      '☁️', '🌧️', '⛈️', '❄️', '🌊', '🌈',
    ],
  },
  {
    name: 'Activities',
    emojis: [
      '☕', '🍵', '🥤', '🍺', '🍷', '🍹', '🍕', '🍔', '🍟', '🍦', '🍰', '🍫', '🍎', '🍓', '🥑', '🥦',
    ],
  },
]

export interface EmojiPickerProps {
  /** Extra classes for the root element. */
  className?: string
  onSelect?: (emoji: string) => void
  onClose?: () => void
}

export default function EmojiPicker({ className, onSelect, onClose }: EmojiPickerProps) {
  // The search box does not filter yet (it never did): emoji names are needed.
  const [searchQuery, setSearchQuery] = useState('')

  return (
    <div
      className={cx(
        'flex flex-col w-64 h-80 bg-surface border border-border rounded-lg shadow-xl overflow-hidden',
        className,
      )}
    >
      <div className="flex items-center gap-2 p-2 border-b border-border bg-surface-hover/50">
        <div className="relative flex-1">
          <Search
            size={12}
            className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted"
          />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            type="text"
            placeholder="Search emojis..."
            className="w-full bg-surface border border-border rounded px-7 py-1 text-xs text-text-primary outline-none focus:border-accent"
          />
        </div>
        <button
          onClick={() => onClose?.()}
          className="p-1 text-text-muted hover:text-text-primary transition-colors"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-3 custom-scrollbar">
        {CATEGORIES.map((cat) => (
          <div key={cat.name}>
            <div className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5 px-1">
              {cat.name}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {cat.emojis.map((emoji, i) => (
                <button
                  key={i}
                  onClick={() => onSelect?.(emoji)}
                  className="w-8 h-8 flex items-center justify-center text-lg hover:bg-surface-hover rounded transition-colors"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
