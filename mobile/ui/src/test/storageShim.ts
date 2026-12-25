/**
 * Test-environment shim: provide `localStorage` when the DOM environment
 * doesn't. happy-dom on newer Node versions (26+) fails to register its
 * GlobalWindow storage in some module orders, leaving `localStorage`
 * undefined — every suite that touches persisted state (autosave interval,
 * theme, view) then fails with "Cannot read properties of undefined (reading
 * 'clear')" even though the same code runs fine in the browser, Tauri, and CI
 * (which pins an older Node). This shim restores parity locally without
 * touching production code: it only installs when the global is missing.
 */

class MemoryStorage implements Storage {
  private store = new Map<string, string>()

  get length(): number {
    return this.store.size
  }

  clear(): void {
    this.store.clear()
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null
  }

  removeItem(key: string): void {
    this.store.delete(key)
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value))
  }
}

if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = new MemoryStorage() satisfies Storage
}
