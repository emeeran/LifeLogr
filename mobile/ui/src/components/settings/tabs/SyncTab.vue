<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import {
  Smartphone,
  Radio,
  Link2,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Trash2,
  Copy,
} from 'lucide-vue-next'
import SettingsSection from '../shared/SettingsSection.vue'
import SettingRow from '../shared/SettingRow.vue'
import ToggleSwitch from '../shared/ToggleSwitch.vue'
import SkeletonCard from '../shared/SkeletonCard.vue'
import { getSettings } from '../../../api/settings'
import {
  setDeviceSync,
  initPairing,
  listSyncDevices,
  revokeSyncDevice,
  type DeviceSyncStatus,
  type SyncDevice,
} from '../../../api/sync'
import { errorMessage } from '../../../utils/errorMessage'

type ToastType = 'success' | 'error' | 'info'
const emit = defineEmits<{ toast: [type: ToastType, message: string] }>()

const status = ref<DeviceSyncStatus | null>(null)
const loading = ref(true)
const toggling = ref(false)
const errorMsg = ref('')

const devices = ref<SyncDevice[]>([])
const devicesLoading = ref(true)

interface ActivePairing {
  code: string
  pairingId: string
  secondsRemaining: number
}
const pairing = ref<ActivePairing | null>(null)
const pairingStarting = ref(false)
const pairingError = ref('')
let countdown: ReturnType<typeof setInterval> | null = null
let devicePoll: ReturnType<typeof setInterval> | null = null
const copied = ref(false)

const enabled = computed(() => status.value?.enabled ?? false)
const lanUrl = computed(() =>
  status.value ? `http://${status.value.host}:${status.value.port}` : '',
)
const groupedCode = computed(() => {
  const c = pairing.value?.code ?? ''
  return c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c
})

async function loadStatus() {
  try {
    const settings = await getSettings()
    status.value = settings.device_sync
  } catch (e: unknown) {
    errorMsg.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}

async function loadDevices() {
  try {
    devices.value = await listSyncDevices()
  } catch (e: unknown) {
    errorMsg.value = errorMessage(e)
  } finally {
    devicesLoading.value = false
  }
}

async function toggleSync(next: boolean) {
  toggling.value = true
  errorMsg.value = ''
  const previous = status.value
  if (status.value) status.value = { ...status.value, enabled: next }
  try {
    const result = await setDeviceSync(next)
    status.value = result
    if (next && !result.running && result.starting) {
      emit('toast', 'info', 'Sync is on; the listener is still starting.')
    } else if (next && !result.running) {
      emit(
        'toast',
        'info',
        'Sync is on, but no LAN address is available to listen on.',
      )
    }
  } catch (e: unknown) {
    status.value = previous
    errorMsg.value = errorMessage(e)
  } finally {
    toggling.value = false
  }
}

function clearPairing() {
  if (countdown) clearInterval(countdown)
  if (devicePoll) clearInterval(devicePoll)
  countdown = null
  devicePoll = null
  pairing.value = null
}

async function startPairing() {
  if (!enabled.value) return
  pairingStarting.value = true
  pairingError.value = ''
  clearPairing()
  try {
    const info = await initPairing('phone')
    if (!info.code) throw new Error('The desktop did not receive a pairing code.')
    pairing.value = {
      code: info.code,
      pairingId: info.pairing_id,
      secondsRemaining: 300,
    }
    countdown = setInterval(() => {
      const p = pairing.value
      if (!p) return
      p.secondsRemaining = Math.max(0, p.secondsRemaining - 1)
      if (p.secondsRemaining === 0) clearPairing()
    }, 1000)
    // A paired device appears once the phone confirms — refresh while waiting.
    devicePoll = setInterval(loadDevices, 4000)
  } catch (e: unknown) {
    pairingError.value = errorMessage(e)
  } finally {
    pairingStarting.value = false
  }
}

async function copyUrl() {
  if (!lanUrl.value) return
  try {
    await navigator.clipboard.writeText(lanUrl.value)
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch {
    emit('toast', 'error', 'Could not copy the address to the clipboard.')
  }
}

const confirmingId = ref<number | null>(null)
async function revoke(device: SyncDevice) {
  if (confirmingId.value !== device.id) {
    confirmingId.value = device.id
    return
  }
  confirmingId.value = null
  try {
    await revokeSyncDevice(device.id)
    emit('toast', 'success', `Revoked ${device.name}.`)
    await loadDevices()
  } catch (e: unknown) {
    emit('toast', 'error', errorMessage(e))
  }
}

function formatDate(value: string | null): string {
  if (!value) return 'never'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString()
}

onMounted(async () => {
  await loadStatus()
  await loadDevices()
})
onUnmounted(clearPairing)
</script>

<template>
  <SettingsSection
    title="Sync with mobile"
    :icon="Smartphone"
    description="Pair a phone directly over your local network. Entries and attachments travel encrypted end-to-end — nothing passes through a cloud server."
    setting-key="Sync with mobile"
  >
    <template v-if="loading"><SkeletonCard :lines="3" /></template>
    <template v-else>
      <!-- Enable / listener status -->
      <div class="mb-3 rounded-md border border-border bg-surface-hover p-2.5">
        <SettingRow
          :icon="Radio"
          label="Allow device sync"
          description="Opens a dedicated listener on your LAN that serves only the encrypted sync protocol. Off by default."
        >
          <ToggleSwitch
            :model-value="enabled"
            :disabled="toggling"
            label="Allow device sync"
            @update:model-value="toggleSync"
          />
        </SettingRow>
        <div v-if="enabled" class="mt-2 flex items-center gap-1.5 text-[11px]">
          <span
            v-if="status?.running"
            class="inline-flex items-center gap-1 rounded border border-green-500/40 bg-green-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-green-700 dark:text-green-300"
          >
            <CheckCircle2 :size="10" /> listening on
            <code class="font-mono">{{ lanUrl }}</code>
          </span>
          <span
            v-else
            class="inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
          >
            <AlertTriangle :size="10" /> not listening — check that this machine
            is on a network
          </span>
        </div>
        <p
          v-if="errorMsg"
          class="mt-1.5 flex items-center gap-1 text-[10.5px] text-red-400"
        >
          <AlertTriangle :size="11" /> {{ errorMsg }}
        </p>
      </div>

      <!-- Pairing -->
      <div class="mb-3 rounded-md border border-border bg-surface-hover p-2.5">
        <div class="flex items-start gap-2">
          <Link2 :size="13" class="mt-0.5 shrink-0 text-text-muted" />
          <div class="min-w-0 flex-1">
            <div class="text-[13px] text-text-secondary">Pair a phone</div>
            <p class="mt-0.5 text-[10.5px] leading-snug text-text-muted">
              On your phone, open the LifeSuvadi mobile app, choose
              <em>Pair with desktop</em>, enter the address below, then type the
              six-digit code. The window stays open for five minutes.
            </p>
          </div>
          <button
            class="shrink-0 rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] text-text-secondary transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="!enabled || pairingStarting || !status?.running"
            @click="startPairing"
          >
            {{ pairing ? 'New code' : 'Start pairing' }}
          </button>
        </div>

        <div
          v-if="pairing"
          class="mt-2.5 rounded-md border border-accent/40 bg-surface p-3 text-center"
        >
          <div class="text-[10.5px] uppercase tracking-wide text-text-muted">
            Pairing code
          </div>
          <div class="mt-1 font-mono text-3xl font-semibold tracking-[0.15em] text-text-primary">
            {{ groupedCode }}
          </div>
          <div class="mt-2 flex items-center justify-center gap-1.5 text-[11px] text-text-secondary">
            <span>Address</span>
            <code class="rounded bg-surface-hover px-1.5 py-0.5 font-mono text-[11px]">{{ lanUrl }}</code>
            <button
              class="cursor-pointer text-text-muted transition-colors hover:text-accent"
              :aria-label="copied ? 'Copied' : 'Copy address'"
              @click="copyUrl"
            >
              <CheckCircle2 v-if="copied" :size="12" class="text-green-400" />
              <Copy v-else :size="12" />
            </button>
          </div>
          <div class="mt-1.5 text-[10.5px] text-text-muted">
            Expires in {{ pairing.secondsRemaining }}s
          </div>
        </div>
        <p
          v-if="pairingError"
          class="mt-1.5 flex items-center gap-1 text-[10.5px] text-red-400"
        >
          <AlertTriangle :size="11" /> {{ pairingError }}
        </p>
        <p
          v-else-if="!enabled"
          class="mt-1.5 text-[10.5px] text-text-muted"
        >
          Turn on device sync to pair a phone.
        </p>
      </div>

      <!-- Paired devices -->
      <div class="mb-3 rounded-md border border-border bg-surface-hover p-2.5">
        <div class="mb-1.5 flex items-center gap-1.5">
          <Smartphone :size="13" class="text-text-muted" />
          <span class="text-[12px] font-medium text-text-primary">Paired devices</span>
        </div>
        <div v-if="devicesLoading" class="text-[11px] text-text-muted">Loading…</div>
        <div
          v-else-if="!devices.length"
          class="text-[11px] leading-snug text-text-muted"
        >
          No devices paired yet.
        </div>
        <ul v-else class="divide-y divide-border">
          <li
            v-for="device in devices"
            :key="device.id"
            class="flex items-center gap-2 py-1.5"
            :class="{ 'opacity-50': device.revoked }"
          >
            <div class="min-w-0 flex-1">
              <div class="truncate text-[12px] text-text-primary">
                {{ device.name }}
                <span
                  v-if="device.revoked"
                  class="ml-1 rounded bg-border px-1 py-0.5 text-[9px] uppercase text-text-muted"
                  >revoked</span
                >
              </div>
              <div class="text-[10px] text-text-muted">
                Paired {{ formatDate(device.paired_at) }} · Last seen
                {{ formatDate(device.last_seen_at) }}
              </div>
            </div>
            <button
              v-if="!device.revoked"
              class="shrink-0 rounded border px-2 py-0.5 text-[10.5px] transition-colors"
              :class="
                confirmingId === device.id
                  ? 'border-red-500/60 bg-red-500/15 text-red-500'
                  : 'border-border text-text-muted hover:border-red-500/50 hover:text-red-400'
              "
              @click="revoke(device)"
            >
              <Trash2 :size="10" class="mr-0.5 inline" />
              {{ confirmingId === device.id ? 'Confirm' : 'Revoke' }}
            </button>
          </li>
        </ul>
      </div>

      <p class="flex items-start gap-1.5 text-[10.5px] leading-snug text-text-muted">
        <ShieldCheck :size="12" class="mt-px shrink-0" />
        Only the encrypted sync endpoints are exposed, and every request needs an
        authenticated session. The pairing code never leaves this device —
        scanning or typing it on the phone is how trust is established.
      </p>
    </template>
  </SettingsSection>
</template>
