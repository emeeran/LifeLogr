import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { recordingsApi } from '../api/recordings'
import { useToastStore } from '../stores/toast'
import { resetStores } from '../test/stores'
import type { VoiceRecordingResponse } from '../types'
import { useRecordings } from './useRecordings'
import { useStateRef } from './useStateRef'

vi.mock('../api/recordings', async () => {
  const { makeRecordingsApiMock } = await import('../test/apiMocks')
  return { recordingsApi: makeRecordingsApiMock() }
})

const memo = (id: number) =>
  ({ id, media_id: id + 100, duration_seconds: 7 }) as unknown as VoiceRecordingResponse

/** The host an editor is: an entry id that `ensureSaved` may turn from -1 into a real one. */
function setup(initial: number, savedAs: number | null = null) {
  return renderHook(() => {
    const [, setId, idRef] = useStateRef<number | null>(initial)
    const recs = useRecordings(
      () => idRef.current,
      async () => {
        if (savedAs === null) return false
        setId(savedAs)
        return true
      },
    )
    return { recs, setId }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resetStores(useToastStore)
})

describe('useRecordings', () => {
  it('records, then appends the saved memo', async () => {
    vi.mocked(recordingsApi.stop).mockResolvedValueOnce(memo(3))
    const { result } = setup(5)
    await act(() => result.current.recs.toggleRecord())
    expect(recordingsApi.start).toHaveBeenCalledWith(5)
    expect(result.current.recs.recording).toBe(true)
    await act(() => result.current.recs.toggleRecord())
    expect(result.current.recs.recording).toBe(false)
    expect(result.current.recs.uploading).toBe(false)
    expect(result.current.recs.recordings.map((r) => r.id)).toEqual([3])
  })

  it('keeps recording when the first save gives the entry its id', async () => {
    const { result } = setup(-1, 8)
    expect(result.current.recs.hasEntry).toBe(false)
    await act(() => result.current.recs.toggleRecord())
    expect(recordingsApi.start).toHaveBeenCalledWith(8)
    expect(recordingsApi.stop).not.toHaveBeenCalled()
    expect(result.current.recs.recording).toBe(true)
    expect(result.current.recs.hasEntry).toBe(true)
  })

  it('asks to save first when the entry cannot be saved', async () => {
    const { result } = setup(-1)
    await act(() => result.current.recs.toggleRecord())
    expect(recordingsApi.start).not.toHaveBeenCalled()
    expect(result.current.recs.recording).toBe(false)
    expect(useToastStore.getState().toasts[0].message).toContain('save this entry first')
  })

  it('stops the capture on entry switch and on unmount', async () => {
    const { result, unmount } = setup(5)
    await act(() => result.current.recs.toggleRecord())
    await act(async () => result.current.setId(6))
    expect(recordingsApi.stop).toHaveBeenCalledTimes(1)
    expect(result.current.recs.recording).toBe(false)
    expect(recordingsApi.listByEntry).toHaveBeenLastCalledWith(6)
    await act(() => result.current.recs.toggleRecord())
    unmount()
    expect(recordingsApi.stop).toHaveBeenCalledTimes(2)
  })

  it('ignores the error an <audio> fires when its player is closed', async () => {
    const players: HTMLAudioElement[] = []
    vi.stubGlobal('Audio', function () {
      const a = document.createElement('audio')
      a.play = async () => {}
      a.pause = () => {}
      players.push(a)
      return a
    })
    vi.mocked(recordingsApi.listByEntry).mockResolvedValueOnce([memo(1), memo(2)])
    const { result } = setup(5)
    await act(async () => {})
    act(() => result.current.recs.togglePlay(memo(1)))
    act(() => result.current.recs.togglePlay(memo(2)))
    act(() => players[0].dispatchEvent(new Event('error')) as unknown as void)
    expect(result.current.recs.activeId).toBe(2)
    expect(useToastStore.getState().toasts).toHaveLength(0)
    // The live player's error is reported and closes it.
    act(() => players[1].dispatchEvent(new Event('error')) as unknown as void)
    expect(result.current.recs.activeId).toBeNull()
    expect(useToastStore.getState().toasts[0].message).toContain('Playback failed')
    vi.unstubAllGlobals()
  })
})
