import { useMemo, useRef, useState } from 'react'
import { Activity, CloudSun, FileAudio, Pause, Pencil, Play } from 'lucide-react'
import { mediaApi } from '../../api/media'
import { recordingsApi } from '../../api/recordings'
import { useMounted } from '../../composables/useMounted'
import { useEntriesStore } from '../../stores/entries'
import { useToastStore } from '../../stores/toast'
import { useUiStore } from '../../stores/ui'
import type { VoiceRecordingResponse } from '../../types'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'
import { renderMarkdown } from '../../utils/markdown'
import MediaGrid from '../media/MediaGrid'
import EntryHeader from './EntryHeader'

export interface EntryDetailProps {
  /** The host supplies its own header and edit action, so the date bar and
   *  bottom Edit bar are dropped. */
  bare?: boolean
}

export default function EntryDetail({ bare = false }: EntryDetailProps) {
  const entry = useEntriesStore((s) => s.currentEntry)

  // Shared pipeline (incl. ENC-block chips) — encrypted bodies used to render as
  // nothing here because DOMPurify stripped the raw HTML comment.
  const body = entry?.body
  const html = useMemo(() => ({ __html: body ? renderMarkdown(body) : '' }), [body])

  // ── Recordings ──
  const [recordings, setRecordings] = useState<VoiceRecordingResponse[]>([])
  const [playingId, setPlayingId] = useState<number | null>(null)
  const currentAudio = useRef<HTMLAudioElement | null>(null)

  useMounted(() => {
    void loadRecordings()
    return stopPlayback
  })

  async function loadRecordings() {
    if (!entry?.has_recording) return
    try {
      setRecordings(await recordingsApi.listByEntry(entry.id))
    } catch (e: unknown) {
      // Best-effort (voice memos are optional), but never silent — an empty
      // recordings list should be traceable in the console.
      console.warn('[EntryDetail] failed to load recordings:', e)
    }
  }

  function togglePlayback(rec: VoiceRecordingResponse) {
    const wasPlaying = playingId === rec.id
    stopPlayback()
    if (wasPlaying) return
    const audio = new Audio(mediaApi.fileUrl(rec.media_id))
    audio.addEventListener('ended', () => setPlayingId(null))
    currentAudio.current = audio
    setPlayingId(rec.id)
    // Autoplay can be rejected (no user gesture yet) — never leave it unhandled.
    audio.play().catch((e: unknown) => {
      setPlayingId(null)
      currentAudio.current = null
      useToastStore.getState().error(`Couldn't start playback: ${errorMessage(e)}`)
    })
  }

  function stopPlayback() {
    currentAudio.current?.pause()
    currentAudio.current = null
    setPlayingId(null)
  }

  if (!entry) return null
  const edit = () => useUiStore.getState().startEditing(entry.id)

  return (
    <div className="flex flex-col h-full">
      {!bare && (
        <EntryHeader
          dateStr={entry.entry_date}
          onClose={() => useUiStore.setState({ detailPanelOpen: false })}
          onEdit={edit}
        />
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Title */}
        {entry.title && <h2 className="text-lg font-semibold text-text-primary">{entry.title}</h2>}

        {/* Events (weather etc., imported from Diarium) */}
        {entry.events?.length > 0 && (
          <div className="flex flex-wrap gap-1.5" data-testid="entry-events">
            {entry.events.map((ev) => (
              <span
                key={ev.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-surface-hover text-text-secondary"
                title={ev.kind !== 'weather' ? `Imported event (${ev.kind})` : 'Weather'}
              >
                {ev.kind === 'weather' ? (
                  <CloudSun size={12} className="text-accent shrink-0" />
                ) : (
                  <Activity size={12} className="text-text-muted shrink-0" />
                )}
                <span>{ev.content}</span>
                {ev.label && <span className="text-text-muted">· {ev.label}</span>}
              </span>
            ))}
          </div>
        )}

        {/* Body (rendered markdown, sanitised by renderMarkdown) */}
        <div
          className="md-body max-w-none text-text-primary leading-relaxed"
          style={{ fontFamily: 'var(--editor-font)', fontSize: 'var(--editor-font-size)' }}
          dangerouslySetInnerHTML={html}
        />

        {/* Voice recordings */}
        {recordings.length > 0 && (
          <div className="space-y-1.5">
            {recordings.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-hover"
              >
                <button
                  className={cx(
                    'p-1 rounded-full cursor-pointer transition-colors',
                    playingId === rec.id
                      ? 'bg-accent/20 text-accent'
                      : 'text-text-secondary hover:text-accent hover:bg-accent/10',
                  )}
                  onClick={() => togglePlayback(rec)}
                >
                  {playingId === rec.id ? <Pause size={16} /> : <Play size={16} />}
                </button>
                <FileAudio size={14} className="text-accent shrink-0" />
                <span className="text-xs text-text-secondary flex-1"> Voice memo </span>
              </div>
            ))}
          </div>
        )}

        {/* Media grid */}
        {entry.media_count > 0 && <MediaGrid entryId={entry.id} mediaCount={entry.media_count} />}

        {/* Tags */}
        {entry.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-2">
            {entry.tags.map((tag) => (
              <span
                key={tag.id}
                className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-accent/15 text-accent"
                title={tag.is_tracker ? 'Tracked value (imported)' : undefined}
              >
                {/* Tracker readings render read-only: #tag then the verbatim value
                    imported from Diarium's TrackingValue. */}
                {tag.is_tracker && tag.tracking_value
                  ? `#${tag.name}: ${tag.tracking_value}`
                  : `#${tag.name}`}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Bottom bar */}
      {!bare && (
        <div className="p-3 border-t border-border flex items-center gap-2">
          <button
            className="flex items-center gap-2 px-3 py-2 rounded bg-accent text-white text-sm hover:bg-accent-hover transition-colors cursor-pointer"
            onClick={edit}
          >
            <Pencil size={14} />
            Edit
          </button>
        </div>
      )}
    </div>
  )
}
