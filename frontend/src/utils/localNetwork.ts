// Android 17 blocks local network connections until the user allows them, and
// a blocked sync only ever looks like a timeout. Ask before connecting. The
// bridge is LocalNetworkBridge.kt; without it (web, desktop) this is a no-op.

interface LocalNetworkBridge {
  granted(): boolean
  request(): void
}

declare global {
  interface Window {
    LifeSuvadiLocalNetwork?: LocalNetworkBridge
  }
}

const RESULT_EVENT = 'lifelogr-local-network'

export const LOCAL_NETWORK_DENIED =
  'Android is blocking local network access. Allow "Nearby devices" for LifeSuvadi in Android Settings → Apps → LifeSuvadi → Permissions, then try again.'

let pending: Promise<void> | null = null
let asked = false

/**
 * Resolve once the app may reach the desktop; throw if the user refuses.
 * `auto` callers (background sync) prompt at most once per launch.
 */
export async function ensureLocalNetwork(opts: { auto?: boolean } = {}): Promise<void> {
  const bridge = window.LifeSuvadiLocalNetwork
  if (!bridge || bridge.granted()) return
  if (!pending && !(opts.auto && asked)) {
    asked = true
    pending = new Promise<void>((resolve) => {
      window.addEventListener(RESULT_EVENT, () => resolve(), { once: true })
      bridge.request()
    }).finally(() => {
      pending = null
    })
  }
  if (pending) await pending
  if (!bridge.granted()) throw new Error(LOCAL_NETWORK_DENIED)
}

/** Test hook: reset module state between cases. */
export function _resetLocalNetworkForTests() {
  pending = null
  asked = false
}
