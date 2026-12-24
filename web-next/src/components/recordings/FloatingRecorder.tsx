import { useRef } from 'react'
import { Loader, Square } from 'lucide-react'
import {
  fmtTime,
  useRecordingsClock,
  useRecordingsInjected,
} from '../../composables/useRecordings'
import { useWatch } from '../../composables/useWatch'
import Transition from '../common/Transition'
import { startMeter } from './recordingMeter'
import './FloatingRecorder.css'

export default function FloatingRecorder() {
  const recs = useRecordingsInjected()
  const elapsed = useRecordingsClock(recs, (c) => c.elapsed)
  const canvas = useRef<HTMLCanvasElement>(null)

  useWatch(recs.recording, (rec) => {
    if (rec && canvas.current) return startMeter(canvas.current)
  })

  return (
    <div className="absolute bottom-20 right-4 z-30 flex items-center gap-2">
      {/* Recording-in-progress pill: live meter + timer + Stop */}
      <Transition name="rec-pop" show={recs.recording}>
        <div className="flex items-center gap-2 pl-2.5 pr-1.5 py-1.5 rounded-full bg-surface border border-danger/40 shadow-lg">
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full rounded-full bg-danger opacity-60 animate-ping" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
          </span>
          <canvas ref={canvas} width="96" height="28" className="shrink-0" />
          <span className="text-xs font-mono text-text-primary tabular-nums">
            {fmtTime(elapsed)}
          </span>
          <button
            className="flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium bg-danger/20 text-danger hover:bg-danger/30 cursor-pointer transition-colors"
            title="Stop recording"
            onClick={() => void recs.toggleRecord()}
          >
            <Square size={10} /> Stop
          </button>
        </div>
      </Transition>

      {/* Saving state pill */}
      <Transition name="rec-pop" show={recs.uploading}>
        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-surface border border-border shadow-lg">
          <Loader size={12} className="animate-spin text-accent" />
          <span className="text-[11px] text-text-secondary">Saving…</span>
        </div>
      </Transition>
    </div>
  )
}
