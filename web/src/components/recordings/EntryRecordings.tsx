import { FileAudio, Pause, Play, Trash2 } from 'lucide-react'
import { fmtTime, useRecordingsInjected } from '../../composables/useRecordings'
import { cx } from '../../utils/cx'

export default function EntryRecordings() {
  const recs = useRecordingsInjected()
  if (!recs.recordings.length) return null

  return (
    <div className="border-t border-border bg-surface/60 px-3 py-1.5 space-y-0.5">
      <div className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-text-muted mb-0.5">
        <FileAudio size={10} /> Voice memos{' '}
        <span className="normal-case text-text-muted/70">· {recs.recordings.length}</span>
      </div>
      {recs.recordings.map((rec) => {
        // A memo is "active" if it's loaded in the player (playing or paused).
        const isActive = recs.activeId === rec.id
        return (
          <div
            key={rec.id}
            className={cx(
              'group flex items-center gap-2 px-1.5 py-1 rounded hover:bg-surface-hover transition-colors',
              isActive && 'bg-accent/10',
            )}
          >
            <button
              className={cx(
                'p-1 rounded-full cursor-pointer transition-colors shrink-0',
                isActive
                  ? 'bg-accent/20 text-accent'
                  : 'text-text-secondary hover:text-accent hover:bg-accent/10',
              )}
              title={isActive ? (recs.isPlaying ? 'Pause' : 'Resume') : 'Play'}
              onClick={() => recs.togglePlay(rec)}
            >
              {isActive && recs.isPlaying ? <Pause size={12} /> : <Play size={12} />}
            </button>
            <FileAudio size={12} className="text-accent shrink-0" />
            <span className="text-xs text-text-secondary flex-1 truncate">Voice memo</span>
            <span className="text-[10px] font-mono text-text-muted tabular-nums">
              {fmtTime(rec.duration_seconds)}
            </span>
            <button
              className="p-1 rounded text-text-muted hover:text-danger hover:bg-danger/10 cursor-pointer transition-colors opacity-0 group-hover:opacity-100"
              title="Delete recording"
              onClick={() => void recs.remove(rec)}
            >
              <Trash2 size={12} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
