import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import type { RichTextEditor } from '../../composables/useRichTextEditor'

const FIELD =
  'flex-1 bg-transparent border-b border-border focus:border-accent px-1 py-0.5 text-xs text-text-primary outline-none'
const STEP = 'p-0.5 rounded hover:bg-surface-hover text-text-secondary cursor-pointer'
const ACTION =
  'px-1.5 py-0.5 rounded text-[10px] bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer'

/** Find & Replace bar of the journal editor. */
export default function EntryFindBar({ core }: { core: RichTextEditor }) {
  return (
    <div className="flex items-center gap-1.5 px-2 py-1 border-b border-border bg-surface">
      <Search size={12} className="text-text-muted shrink-0" />
      <input
        value={core.findQuery}
        className={FIELD}
        placeholder="Find..."
        onChange={(e) => core.setFindQuery(e.target.value)}
        onKeyDown={core.onShortcutKeydown}
      />
      <span className="text-[10px] text-text-muted whitespace-nowrap">
        {`${core.findIndex >= 0 ? core.findIndex + 1 : 0}/${core.findCount}`}
      </span>
      <button
        className={STEP}
        title="Previous match"
        aria-label="Previous match"
        onClick={() => core.jumpToMatch(-1)}
      >
        <ChevronUp size={12} />
      </button>
      <button
        className={STEP}
        title="Next match"
        aria-label="Next match"
        onClick={() => core.jumpToMatch(1)}
      >
        <ChevronDown size={12} />
      </button>
      <span className="w-px h-3 bg-border" />
      <input
        value={core.replaceQuery}
        className={FIELD}
        placeholder="Replace..."
        onChange={(e) => core.setReplaceQuery(e.target.value)}
      />
      <button className={ACTION} onClick={() => core.replaceOne()}>
        Replace
      </button>
      <button className={ACTION} onClick={() => core.replaceAll()}>
        All
      </button>
      <button
        className="p-0.5 rounded hover:bg-surface-hover text-text-muted cursor-pointer"
        title="Close find and replace"
        aria-label="Close find and replace"
        onClick={() => core.setShowFind(false)}
      >
        <X size={12} />
      </button>
    </div>
  )
}
