import { AlertCircle, AlignLeft, Check, Loader, Pencil, Target } from 'lucide-react'
import type { SaveState } from '../../composables/useAutoSave'
import { cx } from '../../utils/cx'

/**
 * EditorStatusBar — spec §9 ED7: word count, daily-goal progress (journal)
 * and save state. Character / line / paragraph / read-time counts are
 * deliberately not shown.
 */
export interface EditorStatusBarProps {
  words: number
  saveState: SaveState
  hasContent: boolean
  /** A never-saved draft (no entry in the DB yet, no edits made). Shows
   *  "Unsaved draft" instead of the misleading "All changes saved" a
   *  pristine buffer used to get — e.g. the prefilled template on a fresh
   *  day, which nothing has persisted. */
  isDraft?: boolean
  /** Today's running total vs the daily goal — the chip only shows when a
   *  goal is set (goal > 0); it turns green once the goal is met. */
  daily?: {
    words: number
    goal: number
  }
}

/** Save status with clear visual feedback. */
function SaveStatus({
  saveState,
  hasContent,
  isDraft,
}: Pick<EditorStatusBarProps, 'saveState' | 'hasContent' | 'isDraft'>) {
  switch (saveState) {
    case 'saving':
      return (
        <span className="flex items-center gap-1 text-accent">
          <Loader size={10} className="animate-spin" /> Saving…
        </span>
      )
    case 'pending':
      return (
        <span className="flex items-center gap-1 text-amber-500">
          <Pencil size={10} /> Editing…
        </span>
      )
    case 'saved':
      return (
        <span className="flex items-center gap-1 text-green-500">
          <Check size={10} /> Saved
        </span>
      )
    case 'error':
      return (
        <span className="flex items-center gap-1 text-red-400">
          <AlertCircle size={10} /> Save failed — retry
        </span>
      )
  }
  if (isDraft)
    return (
      <span className="flex items-center gap-1 text-text-muted/70">
        <Pencil size={10} /> Unsaved draft
      </span>
    )
  if (hasContent)
    return (
      <span className="flex items-center gap-1 text-text-muted/70">
        <Check size={10} /> All changes saved
      </span>
    )
  return null
}

export default function EditorStatusBar({
  words,
  saveState,
  hasContent,
  isDraft,
  daily,
}: EditorStatusBarProps) {
  return (
    <div className="flex items-center gap-3 px-3 py-0.5 text-[10px] text-text-muted bg-editor/30">
      <span className="flex items-center gap-0.5">
        <AlignLeft size={10} /> {`${words} words`}
      </span>
      {daily && daily.goal > 0 && (
        <span
          className={cx(
            'flex items-center gap-0.5 font-medium',
            daily.words >= daily.goal && 'text-green-500',
          )}
          title={`Goal: ${daily.goal} words today`}
        >
          <Target size={10} />
          {`today: ${daily.words} / ${daily.goal}`}
          {daily.words >= daily.goal && <Check size={10} />}
        </span>
      )}
      <span className="flex-1" />
      <SaveStatus saveState={saveState} hasContent={hasContent} isDraft={isDraft} />
    </div>
  )
}
