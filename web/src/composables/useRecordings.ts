import { createContext, useContext, useMemo, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { mediaApi } from '../api/media'
import { recordingsApi } from '../api/recordings'
import { useToastStore } from '../stores/toast'
import type { VoiceRecordingResponse } from '../types'
import { errorMessage } from '../utils/errorMessage'
import { confirm } from './useConfirm'
import { useMounted, useUnmounted } from './useMounted'
import { useStableCallback } from './useStableCallback'
import { useStateRef } from './useStateRef'
import { useWatch } from './useWatch'

/** The values that tick while recording or playing. */
export interface RecordingsClock {
  /** Seconds since the capture started. */
  elapsed: number
  /** Playback position and length, in seconds. */
  current: number
  duration: number
}

export interface RecordingsApi {
  /** Persisted recordings for the active entry. */
  recordings: VoiceRecordingResponse[]
  loadRecordings: () => Promise<void>

  /** Capture lifecycle. */
  recording: boolean
  uploading: boolean
  hasEntry: boolean
  toggleRecord: () => Promise<void>

  /** Playback state (shared so the embedded list + floating player stay in sync). */
  activeId: number | null
  active: VoiceRecordingResponse | null
  isPlaying: boolean
  togglePlay: (rec: VoiceRecordingResponse) => void
  seek: (t: number) => void
  closePlayback: () => void
  remove: (rec: VoiceRecordingResponse) => Promise<void>

  /** Lives outside React state, so that a tick re-renders only the component
   *  that shows it (`useRecordingsClock`) and never the whole editor. */
  clock: StoreApi<RecordingsClock>
}

/**
 * Centralised recording + playback state for the active entry.
 *
 * Capture runs in the BACKEND (sounddevice → Ogg/Vorbis). We only drive the
 * capture remotely and keep a local timer + playback <audio> for the UI.
 *
 * `getEntryId` is read during render (to follow entry switches) and again
 * right after `ensureSaved()`, before React has re-rendered. So it must read
 * the `useStateRef` ref the save writes to, not a render variable:
 *
 *   const recs = useRecordings(() => entryIdRef.current, ensureSaved)
 *   return <RecordingsContext value={recs}>…</RecordingsContext>
 *
 * Entries are id `-1` (new/unsaved) until persisted, so every op guards on it.
 */
export function useRecordings(
  getEntryId: () => number | null,
  ensureSaved: () => Promise<boolean>,
): RecordingsApi {
  const [recordings, setRecordings, recordingsRef] = useStateRef<VoiceRecordingResponse[]>([])
  const [recording, setRecording, recordingRef] = useStateRef(false)
  const [uploading, setUploading, uploadingRef] = useStateRef(false)
  const [activeId, setActiveId, activeIdRef] = useStateRef<number | null>(null)
  const [isPlaying, setIsPlaying, isPlayingRef] = useStateRef(false)
  const [clock] = useState(() =>
    createStore<RecordingsClock>()(() => ({ elapsed: 0, current: 0, duration: 0 })),
  )
  const audio = useRef<HTMLAudioElement | null>(null)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  /** The entry the running capture was started for. */
  const captureEntryId = useRef<number | null>(null)

  const entryId = getEntryId()
  const hasEntry = entryId != null && entryId > 0
  const active = recordings.find((r) => r.id === activeId) ?? null

  const toastError = (msg: string) => useToastStore.getState().error(msg)

  function clearTimer() {
    if (timer.current) clearInterval(timer.current)
    timer.current = null
  }

  function dropAudio() {
    const a = audio.current
    if (!a) return
    // Forget it first: emptying `src` makes the element fire `error`, which
    // must not reach the handlers in bindAudio.
    audio.current = null
    a.pause()
    a.src = ''
  }

  const loadRecordings = useStableCallback(async () => {
    const id = getEntryId()
    if (!id || id <= 0) {
      setRecordings([])
      return
    }
    try {
      setRecordings(await recordingsApi.listByEntry(id))
    } catch {
      /* entry may have no recordings yet */
    }
  })
  /** The latest getter, for use after an await. */
  const currentEntryId = useStableCallback(getEntryId)

  const toggleRecord = useStableCallback(async () => {
    if (recordingRef.current || uploadingRef.current) {
      await stop()
      return
    }
    // A persisted entry is required before the backend can attach a recording.
    if (!((currentEntryId() ?? 0) > 0)) {
      const ok = await ensureSaved()
      if (!ok) {
        toastError('Please save this entry first, then record.')
        return
      }
    }
    captureEntryId.current = currentEntryId()
    setRecording(true)
    clock.setState({ elapsed: 0 })
    timer.current = setInterval(() => {
      clock.setState((s) => ({ elapsed: s.elapsed + 1 }))
    }, 1000)
    try {
      await recordingsApi.start(captureEntryId.current!)
    } catch (e: unknown) {
      clearTimer()
      setRecording(false)
      toastError(
        `Could not start recording: ${errorMessage(e)} — check that a microphone is connected.`,
      )
    }
  })

  async function stop() {
    clearTimer()
    const wasRecording = recordingRef.current
    setRecording(false)
    if (!wasRecording) return
    setUploading(true)
    try {
      const rec = await recordingsApi.stop()
      setRecordings([...recordingsRef.current, rec])
    } catch (e: unknown) {
      toastError(`Recording failed: ${errorMessage(e)}`)
    } finally {
      setUploading(false)
    }
  }

  const closePlayback = useStableCallback(() => {
    dropAudio()
    setActiveId(null)
    setIsPlaying(false)
    clock.setState({ current: 0, duration: 0 })
  })

  function bindAudio(a: HTMLAudioElement) {
    // Every handler ignores an element that was replaced or closed.
    const on = (type: string, fn: () => void) =>
      a.addEventListener(type, () => {
        if (audio.current === a) fn()
      })
    const syncDuration = () => {
      if (Number.isFinite(a.duration)) clock.setState({ duration: a.duration })
    }
    on('timeupdate', () => clock.setState({ current: a.currentTime }))
    on('loadedmetadata', syncDuration)
    on('durationchange', syncDuration)
    on('ended', () => {
      setIsPlaying(false)
      clock.setState({ current: 0 })
    })
    on('error', () => {
      // Network error (code 2) usually means the file is missing on disk.
      const msg =
        a.error?.code === 2
          ? 'This recording file is missing from disk.'
          : 'Playback failed for this recording.'
      closePlayback()
      toastError(msg)
    })
  }

  const togglePlay = useStableCallback((rec: VoiceRecordingResponse) => {
    // Same memo → toggle pause/play.
    const loaded = audio.current
    if (activeIdRef.current === rec.id && loaded) {
      if (isPlayingRef.current) {
        loaded.pause()
        setIsPlaying(false)
      } else {
        void loaded.play().catch(() => setIsPlaying(false))
        setIsPlaying(true)
      }
      return
    }
    // New memo — tear down any prior audio first.
    dropAudio()
    setActiveId(rec.id)
    clock.setState({ current: 0, duration: rec.duration_seconds || 0 })
    setIsPlaying(true)
    const a = new Audio(mediaApi.fileUrl(rec.media_id))
    a.preload = 'auto'
    audio.current = a
    bindAudio(a)
    a.play().catch((e: unknown) => {
      // Replaced or closed before it started: not this player's news any more.
      if (audio.current !== a) return
      setIsPlaying(false)
      const name = e instanceof Error ? e.name : ''
      if (name && name !== 'AbortError') {
        toastError(`Couldn't start playback: ${errorMessage(e)}`)
      }
    })
  })

  const seek = useStableCallback((t: number) => {
    if (!audio.current) return
    audio.current.currentTime = t
    clock.setState({ current: t })
  })

  const remove = useStableCallback(async (rec: VoiceRecordingResponse) => {
    if (
      !(await confirm({
        title: 'Delete recording',
        message: 'Delete this voice recording? This cannot be undone.',
        confirmLabel: 'Delete',
      }))
    )
      return
    if (activeIdRef.current === rec.id) closePlayback()
    try {
      await recordingsApi.delete(rec.id)
      setRecordings(recordingsRef.current.filter((r) => r.id !== rec.id))
    } catch (e: unknown) {
      toastError(`Delete failed: ${errorMessage(e)}`)
    }
  })

  // Stop the capture so the mic never stays hot after the user moves on.
  function teardownCapture(when: string) {
    setRecording(false)
    clearTimer()
    void recordingsApi.stop().catch((e: unknown) => {
      // Fire-and-forget by design, but never silently — a failed teardown
      // means the capture may still be live.
      console.warn(`[useRecordings] stop on ${when} failed:`, e)
    })
  }

  // Entry switch: reload the list + tear down playback/capture so the mic
  // doesn't keep recording into a stale entry. Recording into an unsaved entry
  // gives it its id (-1 → n) and this runs after the capture has started, so
  // compare with the entry being recorded rather than the previous id.
  useWatch(entryId, (id) => {
    closePlayback()
    if (recordingRef.current && captureEntryId.current !== id) teardownCapture('entry switch')
    void loadRecordings()
  })

  useMounted(() => {
    void loadRecordings()
  })
  useUnmounted(() => {
    clearTimer()
    dropAudio()
    if (recordingRef.current) teardownCapture('unmount')
  })

  return useMemo(
    () => ({
      recordings,
      loadRecordings,
      recording,
      uploading,
      hasEntry,
      toggleRecord,
      activeId,
      active,
      isPlaying,
      togglePlay,
      seek,
      closePlayback,
      remove,
      clock,
    }),
    [
      recordings,
      loadRecordings,
      recording,
      uploading,
      hasEntry,
      toggleRecord,
      activeId,
      active,
      isPlaying,
      togglePlay,
      seek,
      closePlayback,
      remove,
      clock,
    ],
  )
}

/** Shares one instance between the editor's three recording UI pieces. */
export const RecordingsContext = createContext<RecordingsApi | null>(null)

export function useRecordingsInjected(): RecordingsApi {
  const api = useContext(RecordingsContext)
  if (!api) throw new Error('useRecordingsInjected() must be used within <RecordingsContext>')
  return api
}

/** Subscribe to one ticking value: `useRecordingsClock(recs, (c) => c.elapsed)`. */
export function useRecordingsClock(
  recs: RecordingsApi,
  select: (clock: RecordingsClock) => number,
): number {
  return useStore(recs.clock, select)
}

/** Format seconds as m:ss. */
export function fmtTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}
