import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useAutoSave, type AutoSaveOptions as Opts } from './useAutoSave'

/**
 * Autosave engine for the journal EntryEditor.
 *
 * Two things matter here and both are timing-shaped, so the suite runs on fake
 * timers: the debounce (a re-trigger must re-arm, not stack a second save) and
 * the in-flight guard (a debounced save that fires while a manual/slow save is
 * still in flight must bail out instead of racing it with a stale snapshot —
 * that race used to be last-write-wins data loss).
 */

/** `{ current }` — what useStateRef gives the editor. */
const ref = <T>(current: T) => ({ current })

/** Render the hook and read its latest return value through one object. */
function mountAutoSave(opts: Opts) {
  const { result } = renderHook(() => useAutoSave(opts))
  return {
    get state() {
      return result.current
    },
    triggerAutosave: () => act(() => result.current.triggerAutosave()),
    cancelSave: () => act(() => result.current.cancelSave()),
    whenIdle: () => result.current.whenIdle(),
  }
}
/** The user edits the body. */
const type = (opts: Opts, body: string) => {
  ;(opts.body as { current: string }).current = body
}
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeOpts(overrides: Partial<Opts> = {}): Opts {
  return {
    isNew: ref(false),
    body: ref('draft body'),
    title: ref('My title'),
    entryDate: ref('2026-10-24'),
    tagIds: ref([3]),
    templateId: () => null,
    editingEntryId: ref(42),
    snapshot: vi.fn(),
    createEntry: vi.fn(async () => ({ id: 7 })),
    updateEntry: vi.fn(async () => undefined),
    setEditingEntryId: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
})

describe('useAutoSave', () => {
  it('defaults to a 2s debounce and follows the Settings interval', () => {
    expect(mountAutoSave(makeOpts()).state.autosaveMs).toBe(2000)

    localStorage.setItem('lifelogr-autosave-interval', '5')
    expect(mountAutoSave(makeOpts()).state.autosaveMs).toBe(5000)

    // Garbage / non-positive values fall back to the 2s default.
    localStorage.setItem('lifelogr-autosave-interval', 'nope')
    expect(mountAutoSave(makeOpts()).state.autosaveMs).toBe(2000)
    localStorage.setItem('lifelogr-autosave-interval', '0')
    expect(mountAutoSave(makeOpts()).state.autosaveMs).toBe(2000)
  })

  it('skips an empty body and title while creating (no blank entries)', async () => {
    const opts = makeOpts({ isNew: ref(true), body: ref('   '), title: ref(' ') })
    const auto = mountAutoSave(opts)

    auto.triggerAutosave()
    expect(auto.state.saveState).toBe('idle')
    await advance(60_000)
    expect(opts.createEntry).not.toHaveBeenCalled()
  })

  it('creates a title-only entry (the Save button used to be the only way)', async () => {
    const opts = makeOpts({ isNew: ref(true), body: ref(''), title: ref('Just a title') })
    const auto = mountAutoSave(opts)

    auto.triggerAutosave()
    expect(auto.state.saveState).toBe('pending')
    await advance(2000)
    expect(opts.createEntry).toHaveBeenCalledTimes(1)
    expect(vi.mocked(opts.createEntry).mock.calls[0][0]).toMatchObject({
      title: 'Just a title',
      body: '',
    })
  })

  it('creates a new entry after the debounce and reports saved → idle', async () => {
    const opts = makeOpts({
      isNew: ref(true),
      editingEntryId: ref(null),
      templateId: () => 5,
    })
    const auto = mountAutoSave(opts)

    auto.triggerAutosave()
    expect(auto.state.saveState).toBe('pending')
    expect(opts.createEntry).not.toHaveBeenCalled()

    await advance(2000)
    expect(opts.createEntry).toHaveBeenCalledTimes(1)
    expect(opts.createEntry).toHaveBeenCalledWith({
      entry_date: '2026-10-24',
      title: 'My title',
      body: 'draft body',
      tag_ids: [3],
      template_id: 5,
    })
    expect(opts.setEditingEntryId).toHaveBeenCalledWith(7)
    expect(opts.snapshot).toHaveBeenCalledTimes(1)
    expect(auto.state.saveError).toBeNull()
    expect(auto.state.saveState).toBe('saved')

    // The "saved" badge reverts to idle after 3s.
    await advance(3000)
    expect(auto.state.saveState).toBe('idle')
  })

  it('updates the existing entry with the current title/body/tags', async () => {
    const opts = makeOpts()
    const auto = mountAutoSave(opts)
    auto.triggerAutosave()
    await advance(2000)

    expect(opts.updateEntry).toHaveBeenCalledTimes(1)
    expect(opts.updateEntry).toHaveBeenCalledWith(42, {
      entry_date: '2026-10-24',
      title: 'My title',
      body: 'draft body',
      tag_ids: [3],
    })
    // The create path (and only it) claims a new id / snapshots.
    expect(opts.createEntry).not.toHaveBeenCalled()
    expect(opts.setEditingEntryId).not.toHaveBeenCalled()
    expect(auto.state.saveState).toBe('saved')
  })

  it('debounces: re-triggering re-arms the timer instead of saving twice', async () => {
    const opts = makeOpts()
    const auto = mountAutoSave(opts)

    auto.triggerAutosave()
    await advance(1500)
    auto.triggerAutosave() // inside the window → cancels the first arm
    await advance(1500) // t=3000, but the second arm is only 1500 in
    expect(opts.updateEntry).not.toHaveBeenCalled()

    await advance(500) // second arm now past 2000ms
    expect(opts.updateEntry).toHaveBeenCalledTimes(1)
  })

  it('cancelSave drops the pending save without touching the API', async () => {
    const opts = makeOpts()
    const auto = mountAutoSave(opts)
    auto.triggerAutosave()
    expect(auto.state.saveState).toBe('pending')
    auto.cancelSave()
    await advance(60_000)
    expect(opts.updateEntry).not.toHaveBeenCalled()
  })

  it('re-arms when the debounce fires while a save is already in flight', async () => {
    const gate = deferred<void>()
    const opts = makeOpts({ updateEntry: vi.fn(() => gate.promise) })
    const auto = mountAutoSave(opts)

    // 1. Debounced save starts and hangs (slow network).
    auto.triggerAutosave()
    await advance(2000)
    expect(opts.updateEntry).toHaveBeenCalledTimes(1)
    expect(auto.state.saveState).toBe('saving')

    // 2. The user keeps typing and the debounce fires again mid-flight.
    type(opts, 'draft body v2')
    auto.triggerAutosave()
    await advance(2000)
    // The in-flight guard must not race it: still only one request.
    expect(opts.updateEntry).toHaveBeenCalledTimes(1)

    // 3. The slow save lands; the re-armed tick then persists the v2 body —
    // without the re-arm those keystrokes would wait for a further edit that
    // may never come before close() discards them.
    gate.resolve()
    await advance(0)
    expect(auto.state.saveState).toBe('saved')
    expect(auto.state.saveError).toBeNull()
    await advance(2000)
    expect(opts.updateEntry).toHaveBeenCalledTimes(2)
    expect(opts.updateEntry).toHaveBeenLastCalledWith(42, {
      entry_date: '2026-10-24',
      title: 'My title',
      body: 'draft body v2',
      tag_ids: [3],
    })
  })

  it('snapshots the sent payload, not keystrokes typed mid-flight', async () => {
    const gate = deferred<void>()
    const opts = makeOpts({
      isNew: ref(true),
      createEntry: vi.fn(() => gate.promise.then(() => ({ id: 7 }))),
    })
    const auto = mountAutoSave(opts)

    auto.triggerAutosave()
    await advance(2000)
    // Keystrokes land while the request carrying 'draft body' is in flight.
    type(opts, 'draft body v2')
    gate.resolve()
    await advance(0)
    // The snapshot must claim only what the request actually carried.
    expect(opts.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'draft body' }),
    )
    expect(opts.snapshot).toHaveBeenCalledWith({
      body: 'draft body',
      title: 'My title',
      tagIds: [3],
    })
    expect(auto.state.saveState).toBe('saved')
  })

  it('whenIdle resolves after the in-flight save finishes', async () => {
    const gate = deferred<void>()
    const opts = makeOpts({ updateEntry: vi.fn(() => gate.promise) })
    const auto = mountAutoSave(opts)

    auto.triggerAutosave()
    await advance(2000)
    let manualDone = false
    void auto.whenIdle().then(() => {
      manualDone = true
    })
    await advance(0)
    expect(manualDone).toBe(false)
    gate.resolve()
    await advance(0)
    expect(manualDone).toBe(true)
  })

  it('persists an emptied body once something was saved, but not for a pristine editor', async () => {
    const opts = makeOpts()
    const auto = mountAutoSave(opts)

    // Nothing saved yet and the body is whitespace → nothing to write.
    type(opts, '')
    auto.triggerAutosave()
    expect(auto.state.saveState).toBe('idle')
    await advance(60_000)
    expect(opts.updateEntry).not.toHaveBeenCalled()

    // Save real content first…
    type(opts, 'real content')
    auto.triggerAutosave()
    await advance(2000)
    expect(opts.updateEntry).toHaveBeenCalledTimes(1)

    // …then empty it: that deletion is a legitimate edit and must persist.
    type(opts, '')
    auto.triggerAutosave()
    expect(auto.state.saveState).toBe('pending')
    await advance(2000)
    expect(opts.updateEntry).toHaveBeenCalledTimes(2)
    expect(opts.updateEntry).toHaveBeenLastCalledWith(
      42,
      expect.objectContaining({ body: '' }),
    )
  })

  it('surfaces a failed save as an error state, then recovers on the next save', async () => {
    let fail = true
    const opts = makeOpts({
      updateEntry: vi.fn(() =>
        fail ? Promise.reject(new Error('network down')) : Promise.resolve(),
      ),
    })
    const auto = mountAutoSave(opts)

    auto.triggerAutosave()
    await advance(2000)
    expect(auto.state.saveState).toBe('error')
    expect(auto.state.saveError).toBe('network down')
    expect(auto.state.saveState).not.toBe('idle') // the failure must be visible

    // The latch is released: the next edit saves normally.
    fail = false
    auto.triggerAutosave()
    await advance(2000)
    expect(opts.updateEntry).toHaveBeenCalledTimes(2)
    expect(auto.state.saveState).toBe('saved')
    expect(auto.state.saveError).toBeNull()
  })

  it('reports an unknown failure when the error has no usable message', async () => {
    const opts = makeOpts({
      updateEntry: vi.fn(async () => {
        throw { status: 500 }
      }),
    })
    const auto = mountAutoSave(opts)
    auto.triggerAutosave()
    await advance(2000)
    await advance(0)
    expect(auto.state.saveState).toBe('error')
    expect(typeof auto.state.saveError).toBe('string')
    expect(auto.state.saveError).not.toBe('')
  })
})
