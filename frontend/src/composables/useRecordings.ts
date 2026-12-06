import {
  ref,
  computed,
  watch,
  onUnmounted,
  inject,
  provide,
  type InjectionKey,
  type ComputedRef,
  type Ref,
} from 'vue'
import { recordingsApi } from '../api/recordings'
import { API_ORIGIN } from '../api/client'
import { urlOr, isMobile } from '../utils/runtime'
import type { VoiceRecordingResponse } from '../types'
import { errorMessage } from '../utils/errorMessage'
import { useToastStore } from '../stores/toast'
import { useConfirm } from './useConfirm'

// Mobile (WebView) capture: MediaRecorder runs locally, bytes upload via
// recordingsApi on stop. Module-level because the composable instance that
// starts the recorder is the one that stops it.
let mobileRecorder: MediaRecorder | null = null
let mobileChunks: Blob[] = []
let mobileStartAt = 0

async function stopMobileRecorder(entryId: number): Promise<VoiceRecordingResponse | null> {
  const recorder = mobileRecorder
  if (!recorder) return null
  const elapsedSeconds = (Date.now() - mobileStartAt) / 1000
  const mime = recorder.mimeType || 'audio/webm'
  const done = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve()
  })
  recorder.stop()
  await done
  recorder.stream.getTracks().forEach((t) => t.stop())
  mobileRecorder = null
  const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'webm'
  const blob = new Blob(mobileChunks, { type: mime })
  mobileChunks = []
  if (blob.size === 0) return null
  const file = new File([blob], `recording.${ext}`, { type: mime })
  return recordingsApi.upload(entryId, file, {
    duration_seconds: elapsedSeconds,
    audio_format: ext,
  })
}

export interface RecordingsApi {
  /** Persisted recordings for the active entry. */
  recordings: Ref<VoiceRecordingResponse[]>
  loadRecordings: () => Promise<void>

  /** Capture lifecycle. */
  recording: Ref<boolean>
  elapsed: Ref<number>
  uploading: Ref<boolean>
  hasEntry: ComputedRef<boolean>
  toggleRecord: () => Promise<void>

  /** Playback state (shared so the embedded list + floating player stay in sync). */
  activeId: Ref<number | null>
  active: ComputedRef<VoiceRecordingResponse | null>
  isPlaying: Ref<boolean>
  current: Ref<number>
  duration: Ref<number>
  togglePlay: (rec: VoiceRecordingResponse) => void
  seek: (t: number) => void
  closePlayback: () => void
  remove: (rec: VoiceRecordingResponse) => void
}

/**
 * Centralised recording + playback state for the active entry.
 *
 * Capture runs in the BACKEND (sounddevice → Ogg/Vorbis) — the webview's
 * MediaRecorder is unreliable in the packaged WebKit2GTK build. We only drive
 * the capture remotely and keep a local timer + playback <audio> for the UI.
 *
 * `entryIdRef` is a getter so the composable reacts to entry switches; entries
 * are id `-1` (new/unsaved) until persisted, so every op guards on `hasEntry`.
 */
export function useRecordings(
  entryIdRef: () => number | null,
  ensureSaved: () => Promise<boolean>,
): RecordingsApi {
  const recordings = ref<VoiceRecordingResponse[]>([])
  const recording = ref(false)
  const elapsed = ref(0)
  const uploading = ref(false)

  const activeId = ref<number | null>(null)
  const isPlaying = ref(false)
  const current = ref(0)
  const duration = ref(0)
  let audioEl: HTMLAudioElement | null = null

  let timer: ReturnType<typeof setInterval> | null = null
  function clearTimer() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  const hasEntry = computed(() => {
    const id = entryIdRef()
    return id != null && id > 0
  })

  const active = computed(
    () => recordings.value.find((r) => r.id === activeId.value) ?? null,
  )

  async function loadRecordings() {
    const id = entryIdRef()
    if (!id || id <= 0) {
      recordings.value = []
      return
    }
    try {
      recordings.value = await recordingsApi.listByEntry(id)
    } catch {
      /* entry may have no recordings yet */
    }
  }

  async function toggleRecord() {
    if (recording.value || uploading.value) {
      await stop()
      return
    }
    // A persisted entry is required before the backend can attach a recording.
    if (!hasEntry.value) {
      const ok = await ensureSaved()
      if (!ok) {
        useToastStore().error('Please save this entry first, then record.')
        return
      }
    }
    recording.value = true
    elapsed.value = 0
    timer = setInterval(() => {
      elapsed.value++
    }, 1000)
    try {
      if (isMobile) {
        // Mobile: no backend capture — record in the WebView via
        // MediaRecorder, upload on stop (D7; WebView codec support decides
        // the container, recorded from the actual stream).
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        mobileRecorder = new MediaRecorder(stream)
        mobileChunks = []
        mobileStartAt = Date.now()
        mobileRecorder.ondataavailable = (e) => {
          if (e.data.size > 0) mobileChunks.push(e.data)
        }
        mobileRecorder.start()
      } else {
        await recordingsApi.start(entryIdRef()!)
      }
    } catch (e: unknown) {
      clearTimer()
      recording.value = false
      useToastStore().error(
        `Could not start recording: ${errorMessage(e)} — check that a microphone is connected.`,
      )
    }
  }

  async function stop() {
    clearTimer()
    const wasRecording = recording.value
    recording.value = false
    if (!wasRecording) return
    uploading.value = true
    try {
      if (isMobile) {
        const rec = await stopMobileRecorder(entryIdRef()!)
        if (rec) recordings.value.push(rec)
      } else {
        const rec = await recordingsApi.stop()
        recordings.value.push(rec)
      }
    } catch (e: unknown) {
      useToastStore().error(`Recording failed: ${errorMessage(e)}`)
    } finally {
      uploading.value = false
    }
  }

  function closePlayback() {
    if (audioEl) {
      audioEl.pause()
      audioEl.src = ''
      audioEl = null
    }
    activeId.value = null
    isPlaying.value = false
    current.value = 0
    duration.value = 0
  }

  function bindAudio(a: HTMLAudioElement) {
    a.addEventListener('timeupdate', () => {
      current.value = a.currentTime
    })
    a.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(a.duration)) duration.value = a.duration
    })
    a.addEventListener('durationchange', () => {
      if (Number.isFinite(a.duration)) duration.value = a.duration
    })
    a.addEventListener('ended', () => {
      isPlaying.value = false
      current.value = 0
    })
    a.addEventListener('error', () => {
      const err = a.error
      // Network error (code 2) usually means the file is missing on disk.
      const msg =
        err && err.code === 2
          ? 'This recording file is missing from disk.'
          : 'Playback failed for this recording.'
      closePlayback()
      useToastStore().error(msg)
    })
  }

  function togglePlay(rec: VoiceRecordingResponse) {
    // Same memo → toggle pause/play.
    if (activeId.value === rec.id && audioEl) {
      if (isPlaying.value) {
        audioEl.pause()
        isPlaying.value = false
      } else {
        void audioEl.play().catch(() => {
          isPlaying.value = false
        })
        isPlaying.value = true
      }
      return
    }
    // New memo — tear down any prior audio first.
    if (audioEl) {
      audioEl.pause()
      audioEl.src = ''
      audioEl = null
    }
    activeId.value = rec.id
    current.value = 0
    duration.value = rec.duration_seconds || 0
    isPlaying.value = true
    const url = urlOr(
      `http://media.localhost/file/${rec.media_id}`,
      `${API_ORIGIN}/api/v1/media/${rec.media_id}/file`,
    )
    const a = new Audio(url)
    a.preload = 'auto'
    bindAudio(a)
    audioEl = a
    a.play().catch((e: unknown) => {
      isPlaying.value = false
      const name = e instanceof Error ? e.name : ''
      if (name && name !== 'AbortError') {
        useToastStore().error(`Couldn't start playback: ${errorMessage(e)}`)
      }
    })
  }

  function seek(t: number) {
    if (audioEl) {
      audioEl.currentTime = t
      current.value = t
    }
  }

  async function remove(rec: VoiceRecordingResponse) {
    const { confirm } = useConfirm()
    if (
      !(await confirm({
        title: 'Delete recording',
        message: 'Delete this voice recording? This cannot be undone.',
        confirmLabel: 'Delete',
      }))
    )
      return
    if (activeId.value === rec.id) closePlayback()
    try {
      await recordingsApi.delete(rec.id)
      recordings.value = recordings.value.filter((r) => r.id !== rec.id)
    } catch (e: unknown) {
      useToastStore().error(`Delete failed: ${errorMessage(e)}`)
    }
  }

  // Tear down capture so the mic never stays hot after the user moves on.
  // Desktop: the backend recorder is the only capture — stop it remotely.
  // Mobile: `recordingsApi.stop()` has no route here (it throws
  // notAvailableOnMobile) — stop the LOCAL MediaRecorder + release its
  // tracks, uploading the partial clip to `entryId`, the entry it was
  // recorded on (on entry switch that is the OLD id: this runs after
  // entryIdRef already changed). A clip with no saved entry is discarded.
  async function teardownCapture(entryId: number | null): Promise<void> {
    if (!isMobile) {
      await recordingsApi.stop()
      return
    }
    if (entryId != null && entryId > 0) {
      await stopMobileRecorder(entryId)
      return
    }
    const recorder = mobileRecorder
    if (!recorder) return
    const done = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve()
    })
    recorder.stop()
    await done
    recorder.stream.getTracks().forEach((t) => t.stop())
    mobileRecorder = null
    mobileChunks = []
  }

  // Entry switch (or unmount): reload the list + tear down playback/capture so
  // the mic doesn't keep recording into a stale entry.
  watch(entryIdRef, (_newId, oldId) => {
    closePlayback()
    if (recording.value) {
      recording.value = false
      clearTimer()
      void teardownCapture(oldId ?? null).catch((e: unknown) => {
        // Fire-and-forget by design (the entry is switching away), but never
        // silently — a failed teardown means the capture may still be live.
        console.warn('[useRecordings] stop on entry switch failed:', e)
      })
    }
    void loadRecordings()
  })

  onUnmounted(() => {
    clearTimer()
    if (audioEl) {
      audioEl.pause()
      audioEl = null
    }
    if (recording.value) {
      recording.value = false
      void teardownCapture(entryIdRef()).catch((e: unknown) => {
        // Fire-and-forget by design (the editor unmounted), but never
        // silently — a failed teardown means the capture may still be live.
        console.warn('[useRecordings] stop on unmount failed:', e)
      })
    }
  })

  void loadRecordings()

  return {
    recordings,
    loadRecordings,
    recording,
    elapsed,
    uploading,
    hasEntry,
    toggleRecord,
    activeId,
    active,
    isPlaying,
    current,
    duration,
    togglePlay,
    seek,
    closePlayback,
    remove,
  }
}

/** Provide/inject key so the editor's three recording UI pieces share one instance. */
export const RecordingsKey: InjectionKey<RecordingsApi> = Symbol('recordings')

export function useRecordingsInjected(): RecordingsApi {
  const api = inject(RecordingsKey)
  if (!api)
    throw new Error(
      'useRecordingsInjected() must be used within a component that provides RecordingsKey',
    )
  return api
}

export function provideRecordings(api: RecordingsApi) {
  provide(RecordingsKey, api)
}

/** Format seconds as m:ss. */
export function fmtTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}
