import { FileAudio, Pause, Play, X } from 'lucide-react'
import {
  fmtTime,
  useRecordingsClock,
  useRecordingsInjected,
} from '../../composables/useRecordings'
import Transition from '../common/Transition'
import './FloatingPlayback.css'

export default function FloatingPlayback() {
  const recs = useRecordingsInjected()
  const current = useRecordingsClock(recs, (c) => c.current)
  const duration = useRecordingsClock(recs, (c) => c.duration)
  const { active, isPlaying } = recs
  const length = duration || active?.duration_seconds || 0

  return (
    <Transition name="player-pop" show={active !== null}>
      <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 w-[min(92%,360px)] flex items-center gap-2.5 px-3 py-2 rounded-xl bg-surface border border-border shadow-2xl">
        <button
          className="flex items-center justify-center h-8 w-8 rounded-full bg-accent text-white hover:bg-accent-hover cursor-pointer transition-colors shrink-0"
          title={isPlaying ? 'Pause' : 'Play'}
          onClick={() => active && recs.togglePlay(active)}
        >
          {isPlaying ? <Pause size={14} /> : <Play size={14} />}
        </button>

        <FileAudio size={14} className="text-accent shrink-0" />

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between text-[10px] text-text-muted font-mono tabular-nums mb-0.5">
            <span>Voice memo</span>
            <span>
              {fmtTime(current)} / {fmtTime(duration)}
            </span>
          </div>
          {/* Slider value bound to current time; writes seek back on input. */}
          <input
            type="range"
            className="w-full h-1 accent-accent cursor-pointer"
            min="0"
            max={Math.max(1, Math.floor(length))}
            value={Math.floor(current)}
            disabled={length === 0}
            onChange={(e) => recs.seek(Number(e.target.value))}
          />
        </div>

        <button
          className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors shrink-0"
          title="Close player"
          onClick={() => recs.closePlayback()}
        >
          <X size={14} />
        </button>
      </div>
    </Transition>
  )
}
