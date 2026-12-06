import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useRecordings } from './useRecordings'

/**
 * The mobile teardown contract: leaving an entry (switch or unmount) while a
 * WebView MediaRecorder is live must stop the recorder and RELEASE the mic
 * tracks. The old code called the desktop-only `recordingsApi.stop()`, which
 * has no mobile route — the throw was swallowed and the microphone kept
 * capturing until the app reload while the UI already showed "idle".
 */

const { stopSpy, uploadSpy, listByEntrySpy } = vi.hoisted(() => ({
  stopSpy: vi.fn(async () => ({ id: 1 })),
  uploadSpy: vi.fn(
    async (
      _entryId: number,
      _file: File,
      _extra?: { duration_seconds?: number; audio_format?: string },
    ) => ({ id: 9 }),
  ),
  listByEntrySpy: vi.fn(async () => []),
}))

vi.mock('../api/recordings', () => ({
  recordingsApi: {
    stop: stopSpy,
    upload: uploadSpy,
    listByEntry: listByEntrySpy,
    delete: vi.fn(async () => undefined),
  },
}))
// The suite pins the MOBILE teardown path.
vi.mock('../utils/runtime', () => ({
  isMobile: true,
  urlOr: (path: string) => path,
}))
vi.mock('../stores/toast', () => ({
  useToastStore: vi.fn(() => ({ error: vi.fn() })),
}))

class FakeTrack {
  stopped = false
  stop() {
    this.stopped = true
  }
}

class FakeStream {
  tracks: FakeTrack[] = [new FakeTrack(), new FakeTrack()]
  getTracks() {
    return this.tracks
  }
}

class FakeRecorder {
  static instances: FakeRecorder[] = []
  stream: FakeStream
  mimeType = 'audio/webm'
  stopped = false
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor(stream: FakeStream) {
    this.stream = stream
    FakeRecorder.instances.push(this)
  }
  start() {}
  stop() {
    this.stopped = true
    // A recorder that captured anything emits its final chunk before onstop
    // (an empty clip is legitimately NOT uploaded — that path is separate).
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['clip'], { type: 'audio/webm' }) })
      this.onstop?.()
    })
  }
}

const getUserMedia = vi.fn(async () => new FakeStream())

/** Host component so the composable's watch + onUnmounted run in a real
 *  setup scope; the per-test wiring is swapped in just before mounting. */
let hostSetup: () => void = () => {}
const Host = defineComponent({ setup: () => (hostSetup(), () => null) })

beforeEach(() => {
  vi.clearAllMocks()
  FakeRecorder.instances = []
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  ;(navigator as unknown as { mediaDevices: unknown }).mediaDevices = {
    getUserMedia,
  }
  document.body.innerHTML = ''
})

describe('useRecordings mobile teardown', () => {
  it('stops the local recorder + releases tracks on entry switch, uploading to the OLD entry', async () => {
    const entryId = ref(5)
    let handle: ReturnType<typeof useRecordings> | null = null
    hostSetup = () => {
      handle = useRecordings(() => entryId.value, async () => true)
    }
    mount(Host)
    hostSetup = () => {}
    const rec = handle!

    await rec.toggleRecord()
    expect(rec.recording.value).toBe(true)
    expect(FakeRecorder.instances).toHaveLength(1)
    expect(getUserMedia).toHaveBeenCalledTimes(1)

    // Switch entries: the recorder must stop, tracks release, and the
    // partial clip upload to the OLD entry (5) — never the new one (6).
    entryId.value = 6
    await new Promise((r) => setTimeout(r, 0))
    const recorder = FakeRecorder.instances[0]
    expect(recorder.stopped).toBe(true)
    expect(recorder.stream.tracks.every((t) => t.stopped)).toBe(true)
    expect(rec.recording.value).toBe(false)
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(uploadSpy.mock.calls[0][0]).toBe(5)
    // The desktop-only remote stop must NOT be called (no mobile route).
    expect(stopSpy).not.toHaveBeenCalled()
  })

  it('stops the recorder on unmount too', async () => {
    const entryId = ref(5)
    let handle: ReturnType<typeof useRecordings> | null = null
    hostSetup = () => {
      handle = useRecordings(() => entryId.value, async () => true)
    }
    const wrapper = mount(Host)
    hostSetup = () => {}

    await handle!.toggleRecord()
    expect(FakeRecorder.instances).toHaveLength(1)

    wrapper.unmount()
    await new Promise((r) => setTimeout(r, 0))
    const recorder = FakeRecorder.instances[0]
    expect(recorder.stopped).toBe(true)
    expect(recorder.stream.tracks.every((t) => t.stopped)).toBe(true)
  })
})
