/**
 * localStorage with the exact on-disk format the app has always used (that of
 * vueuse's `useLocalStorage`): booleans as `true`/`false`, numbers and strings
 * bare, objects/arrays as JSON. Existing users' `lifelogr-*` keys keep working.
 *
 * Every reader of one key — the `useLocalStorage` hook, the persisted store
 * fields, other tabs — stays in sync through `subscribeStorage`.
 */
import { migrateLegacyKeys } from './settings'

// Rename legacy `diarium-*` keys before anything reads a value. Here rather
// than in main.tsx because the stores read theirs as soon as they are imported.
migrateLegacyKeys()

export type StorageKind = 'boolean' | 'number' | 'string' | 'json'

export function kindOf(defaultValue: unknown): StorageKind {
  switch (typeof defaultValue) {
    case 'boolean':
      return 'boolean'
    case 'number':
      return 'number'
    case 'string':
      return 'string'
    default:
      return 'json'
  }
}

function parse(raw: string, kind: StorageKind): unknown {
  switch (kind) {
    case 'boolean':
      return raw === 'true'
    case 'number':
      return Number.parseFloat(raw)
    case 'string':
      return raw
    case 'json':
      return JSON.parse(raw)
  }
}

function serialize(value: unknown, kind: StorageKind): string {
  return kind === 'json' ? JSON.stringify(value) : String(value)
}

interface CacheEntry {
  raw: string
  kind: StorageKind
  value: unknown
}
// Last parse per key, so repeated reads return the same object identity.
const cache = new Map<string, CacheEntry>()
const listeners = new Map<string, Set<() => void>>()

function rawItem(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null // storage blocked — defaults apply
  }
}

/** Current value of `key`, or `defaultValue` when unset or malformed. */
export function readStorage<T>(
  key: string,
  defaultValue: T,
  kind: StorageKind = kindOf(defaultValue),
): T {
  const raw = rawItem(key)
  if (raw === null) return defaultValue
  const hit = cache.get(key)
  if (hit && hit.raw === raw && hit.kind === kind) return hit.value as T
  try {
    const value = parse(raw, kind)
    cache.set(key, { raw, kind, value })
    return value as T
  } catch (e) {
    console.warn(`[storage] ignoring malformed value for ${key}`, e)
    return defaultValue
  }
}

/** Persist `value` (null/undefined removes the key) and notify subscribers. */
export function writeStorage<T>(key: string, value: T, kind: StorageKind = kindOf(value)): void {
  try {
    if (value === null || value === undefined) {
      localStorage.removeItem(key)
    } else {
      const raw = serialize(value, kind)
      if (localStorage.getItem(key) === raw) return
      localStorage.setItem(key, raw)
      cache.set(key, { raw, kind, value })
    }
  } catch (e) {
    console.warn(`[storage] could not persist ${key}`, e)
  }
  for (const fn of [...(listeners.get(key) ?? [])]) fn()
}

function onStorageEvent(e: StorageEvent) {
  const keys = e.key === null ? [...listeners.keys()] : [e.key]
  for (const key of keys) for (const fn of [...(listeners.get(key) ?? [])]) fn()
}
let listening = false

/** Run `fn` whenever `key` changes here or in another tab. Returns unsubscribe. */
export function subscribeStorage(key: string, fn: () => void): () => void {
  if (!listening) {
    window.addEventListener('storage', onStorageEvent)
    listening = true
  }
  let set = listeners.get(key)
  if (!set) listeners.set(key, (set = new Set()))
  set.add(fn)
  return () => {
    set.delete(fn)
    if (!set.size) listeners.delete(key)
  }
}
