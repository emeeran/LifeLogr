<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { deviceSyncApi, type SyncDevice } from '../../../api/sync'
import { useConfirm } from '../../../composables/useConfirm'
import { Smartphone, Loader, Ban, RefreshCw, Radio } from 'lucide-vue-next'
import SettingsSection from '../shared/SettingsSection.vue'
import SettingRow from '../shared/SettingRow.vue'
import SButton from '../shared/SButton.vue'
import ToggleSwitch from '../shared/ToggleSwitch.vue'
import { errorMessage } from '../../../utils/errorMessage'

/**
 * Devices (mobile sync, docs/design/sync-protocol.md): the LAN listener
 * toggle, the pairing window (6-digit code the phone confirms with its
 * PBKDF2 proof), and the paired-device list with immediate revocation.
 * Desktop-only surface — the phone manages its side of the pairing.
 */

type ToastType = 'success' | 'error' | 'info'
const emit = defineEmits<{ toast: [type: ToastType, message: string] }>()

const { confirm } = useConfirm()

// The server expires an unconfirmed pairing window after 5 minutes
// (_pairing_state, PAIRING_WINDOW_MINUTES); the countdown mirrors that.
const PAIRING_WINDOW_MS = 5 * 60 * 1000
const POLL_INTERVAL_MS = 3000

const enabled = ref(false)
const loading = ref(true)
const toggling = ref(false)
const devices = ref<SyncDevice[]>([])
const deviceName = ref('')
const pairing = ref<{ code: string; expiresAt: number } | null>(null)
const pairingBusy = ref(false)
const revoking = ref<number | null>(null)

let pollTimer: ReturnType<typeof setInterval> | null = null
let pollUntil = 0
// Unmount guard: a pending pairInit that resolves after onBeforeUnmount
// must not arm new timers on a dead panel.
let disposed = false
// Generation counter: an in-flight listDevices from a CANCELLED pairing
// must not close a pairing window opened afterwards.
let pairingGeneration = 0

const activeDevices = computed(() => devices.value.filter((d) => !d.revoked))
const revokedDevices = computed(() => devices.value.filter((d) => d.revoked))

// A plain computed over Date.now() never re-evaluates (no reactive dep), so
// the countdown would freeze at its first value — tick it explicitly while
// a pairing window is open.
const nowMs = ref(Date.now())
let tickTimer: ReturnType<typeof setInterval> | null = null
const secondsLeft = computed(() =>
  pairing.value
    ? Math.max(0, Math.ceil((pairing.value.expiresAt - nowMs.value) / 1000))
    : 0,
)

async function load(): Promise<void> {
  loading.value = true
  try {
    const [state, list] = await Promise.all([
      deviceSyncApi.getState(),
      deviceSyncApi.listDevices(),
    ])
    enabled.value = state.enabled
    devices.value = list
    if (state.enabled && state.listener_running === false && !state.starting) {
      emit('toast', 'error', 'Device sync is enabled but the listener is not running — check the logs')
    }
  } catch (e: unknown) {
    if (!disposed) emit('toast', 'error', `Could not load device sync: ${errorMessage(e)}`)
  } finally {
    if (!disposed) loading.value = false
  }
}

async function toggle(next: boolean): Promise<void> {
  toggling.value = true
  try {
    const state = await deviceSyncApi.setState(next)
    enabled.value = state.enabled
    if (state.enabled && state.listener_running === false && state.starting) {
      emit('toast', 'info', 'Device sync listener is still starting')
    } else if (state.enabled && state.listener_running === false) {
      emit(
        'toast',
        'error',
        'Device sync is enabled but the listener failed to start — check the logs (LAN address/port bind failure)',
      )
    } else {
      emit(
        'toast',
        'success',
        state.enabled ? 'Device sync listener started on the LAN' : 'Device sync listener stopped',
      )
    }
  } catch (e: unknown) {
    if (!disposed) emit('toast', 'error', `Could not toggle device sync: ${errorMessage(e)}`)
  } finally {
    if (!disposed) toggling.value = false
  }
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (tickTimer !== null) {
    clearInterval(tickTimer)
    tickTimer = null
  }
}

async function startPairing(): Promise<void> {
  pairingBusy.value = true
  const generation = ++pairingGeneration
  try {
    const known = new Set(devices.value.map((d) => d.id))
    const name = deviceName.value.trim() || 'Phone'
    const init = await deviceSyncApi.pairInit(name)
    if (disposed || generation !== pairingGeneration) return
    if (!init.code) {
      emit('toast', 'error', 'Pairing refused the desktop caller — open Settings on this machine')
      return
    }
    pairing.value = { code: init.code, expiresAt: Date.now() + PAIRING_WINDOW_MS }
    pollUntil = pairing.value.expiresAt
    nowMs.value = Date.now()
    stopPolling()
    tickTimer = setInterval(() => {
      nowMs.value = Date.now()
    }, 1000)
    pollTimer = setInterval(async () => {
      if (generation !== pairingGeneration) return
      if (Date.now() > pollUntil) {
        stopPairing()
        return
      }
      try {
        const list = await deviceSyncApi.listDevices()
        if (generation !== pairingGeneration || disposed) return
        devices.value = list
        const fresh = list.find((d) => !known.has(d.id) && !d.revoked)
        if (fresh) {
          emit('toast', 'success', `Paired with “${fresh.name}”`)
          stopPairing()
        }
      } catch {
        // The listener restarts between polls — keep polling until the window closes.
      }
    }, POLL_INTERVAL_MS)
  } catch (e: unknown) {
    if (!disposed) emit('toast', 'error', `Could not start pairing: ${errorMessage(e)}`)
  } finally {
    if (!disposed) pairingBusy.value = false
  }
}

function stopPairing(): void {
  // Bump the generation so a poll already in flight from THIS window
  // cannot act on (or close) a pairing opened later.
  pairingGeneration += 1
  stopPolling()
  pairing.value = null
}

async function revoke(device: SyncDevice): Promise<void> {
  if (
    !(await confirm({
      title: 'Revoke device',
      message:
        `Revoke “${device.name}”? Its sync sessions end immediately; its local ` +
        'copy stays on the phone and your journal is untouched.',
      confirmLabel: 'Revoke',
    }))
  )
    return
  revoking.value = device.id
  try {
    await deviceSyncApi.revoke(device.id)
    devices.value = await deviceSyncApi.listDevices()
    emit('toast', 'success', `Revoked “${device.name}”`)
  } catch (e: unknown) {
    emit('toast', 'error', `Could not revoke: ${errorMessage(e)}`)
  } finally {
    revoking.value = null
  }
}

onMounted(load)
onBeforeUnmount(() => {
  disposed = true
  stopPairing()
})
</script>

<template>
  <SettingsSection
    title="Devices"
    :icon="Smartphone"
    description="Pair an Android phone over end-to-end-encrypted sync (LAN / Tailscale)"
    setting-key="Device sync"
    card-class="divide-y divide-border"
  >
    <div class="p-3">
      <SettingRow
        label="Allow device sync"
        description="Runs a LAN listener that serves only /api/v1/sync/* to paired phones. Applies immediately; stays on until the app restarts."
      >
        <ToggleSwitch
          :model-value="enabled"
          :disabled="toggling || loading"
          label="Allow device sync"
          @update:model-value="toggle"
        />
      </SettingRow>
    </div>

    <!-- Pairing window -->
    <div class="p-3 space-y-3">
      <div v-if="!pairing" class="flex items-center gap-2 flex-wrap">
        <input
          v-model="deviceName"
          type="text"
          placeholder="Phone name (optional)"
          maxlength="100"
          class="flex-1 min-w-40 px-2.5 py-1.5 text-[13px] bg-surface border border-border rounded focus:outline-none focus:ring-1 focus:ring-accent"
          aria-label="Device name"
        />
        <SButton variant="ghost" :disabled="pairingBusy || loading" @click="startPairing">
          <Loader v-if="pairingBusy" :size="12" class="animate-spin" />
          <Radio v-else :size="12" />
          Pair a device
        </SButton>
      </div>
      <div v-else class="rounded border border-border bg-surface p-3 space-y-2">
        <div class="flex items-center justify-between gap-3">
          <div class="text-[13px] text-text-primary font-medium">Enter this code on your phone</div>
          <SButton variant="ghost" size="xs" @click="stopPairing">Cancel</SButton>
        </div>
        <div
          class="font-mono text-2xl tracking-[0.3em] text-center py-2 select-all"
          aria-label="Pairing code"
        >
          {{ pairing.code }}
        </div>
        <div class="flex items-center justify-center gap-1.5 text-[12px] text-text-muted">
          <Loader :size="12" class="animate-spin" />
          Waiting for the phone to confirm… window closes in {{ secondsLeft }}s
        </div>
        <div class="text-[11px] text-text-muted leading-relaxed">
          The code is never stored — both devices derive the same session keys from it.
          Keep the listener toggle on while pairing.
        </div>
      </div>
    </div>

    <!-- Paired devices -->
    <div class="p-3">
      <div class="flex items-center justify-between mb-2">
        <div class="text-[13px] font-medium text-text-primary">
          Paired devices
          <span v-if="activeDevices.length" class="text-text-muted">({{ activeDevices.length }})</span>
        </div>
        <SButton variant="ghost" size="xs" :disabled="loading" @click="load">
          <RefreshCw :size="12" :class="{ 'animate-spin': loading }" />
          Refresh
        </SButton>
      </div>

      <div v-if="!loading && devices.length === 0" class="text-[12px] text-text-muted py-2">
        No phones paired yet.
      </div>

      <ul v-else class="divide-y divide-border">
        <li
          v-for="device in [...activeDevices, ...revokedDevices]"
          :key="device.id"
          class="flex items-center justify-between gap-3 py-2.5"
        >
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-[13px] text-text-primary truncate">{{ device.name }}</span>
              <span
                v-if="device.revoked"
                class="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-destructive/10 text-destructive"
              >
                Revoked
              </span>
            </div>
            <div class="text-[11px] text-text-muted truncate">
              Paired {{ new Date(device.paired_at).toLocaleDateString() }}
              <template v-if="device.last_seen_at">
                · last seen {{ new Date(device.last_seen_at).toLocaleString() }}
              </template>
            </div>
          </div>
          <SButton
            v-if="!device.revoked"
            variant="ghost"
            size="xs"
            :disabled="revoking === device.id"
            @click="revoke(device)"
          >
            <Loader v-if="revoking === device.id" :size="12" class="animate-spin" />
            <Ban v-else :size="12" />
            Revoke
          </SButton>
        </li>
      </ul>
    </div>
  </SettingsSection>
</template>
