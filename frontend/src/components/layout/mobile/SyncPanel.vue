<script setup lang="ts">
// The mobile Sync panel (Phase E, E6) — Settings' real sync surface: pair
// with the desktop, run a cycle, watch activity, resolve merge markers.
// The engine lives in the Rust core (mobile/src-tauri/core/src/sync/);
// this component only drives it through api/mobile/sync.ts.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  RefreshCw,
  Smartphone,
  Trash2,
  CloudDownload,
  AlertTriangle,
  Check,
} from 'lucide-vue-next'
import {
  pair,
  status,
  forget,
  log,
  conflicts,
  resolveConflict,
  mediaStatus,
  mediaSyncFiles,
  type SyncStatus,
  type SyncLogRow,
  type MergeMarker,
  type MediaStatus,
} from '../../../api/mobile/sync'
import {
  syncNow,
  syncing,
  lastError,
  runExclusive,
  LOCAL_CHANGE_EVENT,
  autoSyncEnabled,
  autoSyncInterval,
  INTERVAL_CHOICES,
  SYNC_DONE_EVENT,
  rescheduleAutoSync,
} from '../../../composables/useMobileAutoSync'
import { useToastStore } from '../../../stores/toast'
import { errorMessage } from '../../../utils/errorMessage'

const toast = useToastStore()
const st = ref<SyncStatus | null>(null)
const media = ref<MediaStatus | null>(null)
const rows = ref<SyncLogRow[]>([])
const markers = ref<MergeMarker[]>([])
const running = ref(false)
const showLog = ref(false)

const host = ref('')
const port = ref(18766)
const code = ref('')
const deviceName = ref('phone')

const paired = computed(() => st.value?.paired === true)

async function refresh() {
  try {
    st.value = await status()
    media.value = await mediaStatus()
    markers.value = await conflicts()
    rows.value = await log(20)
  } catch (e) {
    toast.error(`Sync status failed: ${errorMessage(e)}`)
  }
}

// Auto-sync runs in the background; keep this panel's status current.
const onSyncDone = () => void refresh()
onMounted(() => {
  void refresh()
  window.addEventListener(SYNC_DONE_EVENT, onSyncDone)
})
onUnmounted(() => window.removeEventListener(SYNC_DONE_EVENT, onSyncDone))
watch([autoSyncEnabled, autoSyncInterval], rescheduleAutoSync)

function intervalLabel(s: number): string {
  return s < 60 ? `${s} sec` : `${s / 60} min`
}

async function doPair() {
  running.value = true
  try {
    const r = await pair({
      host: host.value.trim(),
      port: port.value,
      code: code.value.trim(),
      deviceName: deviceName.value.trim() || 'phone',
    })
    toast.success(`Paired as device ${r.device_id}`)
    await doSync()
  } catch (e) {
    toast.error(`Pair failed: ${errorMessage(e)}`)
  } finally {
    running.value = false
  }
}

async function doSync() {
  running.value = true
  try {
    const r = await syncNow()
    if (!r) {
      // Joined a background run that failed (it stays silent on its own).
      toast.error('Sync failed: is the desktop app open on the same network?')
      return
    }
    toast.success(
      `Sync: pulled ${r.pulled}, pushed ${r.pushed}, tombstones ${r.tombstones}`,
    )
    await refresh()
  } catch (e) {
    toast.error(`Sync failed: ${errorMessage(e)}`)
    await refresh()
  } finally {
    running.value = false
  }
}

async function doForget() {
  running.value = true
  try {
    // Never under a running cycle: it could re-create the pairing state.
    await runExclusive(forget)
    toast.success('Device unpaired — local data kept')
    await refresh()
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    running.value = false
  }
}

async function doMedia() {
  running.value = true
  try {
    const r = await mediaSyncFiles()
    if (r.failed) {
      // Partial: say what landed and why the rest didn't (they retry next time).
      toast.error(
        `Downloaded ${r.pulled} media file(s); ${r.failed} couldn't be downloaded` +
          (r.errors.length ? ` (${r.errors[0]})` : ''),
      )
    } else {
      toast.success(`Downloaded ${r.pulled} media file(s)`)
    }
    await refresh()
  } catch (e) {
    toast.error(`Media download failed: ${errorMessage(e)}`)
  } finally {
    running.value = false
  }
}

async function resolve(id: number, keep: 'local' | 'phone') {
  try {
    await resolveConflict(id, keep)
    // The chosen version is a local change: let auto-sync push it soon.
    window.dispatchEvent(new CustomEvent(LOCAL_CHANGE_EVENT))
    toast.success(keep === 'local' ? 'Kept this device' : 'Kept the phone version')
    await refresh()
  } catch (e) {
    toast.error(errorMessage(e))
  }
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

const lastSync = computed(() => {
  const at = st.value?.last_sync_at
  if (!at) return 'never'
  return at.replace('T', ' ').slice(0, 16)
})
</script>

<template>
  <section
    v-if="st"
    class="border-b border-border bg-surface/40"
    aria-label="Device sync"
  >
    <div v-if="paired" class="px-4 py-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <Smartphone :size="14" class="text-accent shrink-0" aria-hidden="true" />
          <div class="min-w-0">
            <p class="text-[12px] font-medium text-text-primary truncate">
              {{ st.device_name }} · {{ st.host }}:{{ st.port }}
            </p>
            <p class="text-[10px] text-text-muted">
              last sync {{ lastSync }}
              <template v-if="st.pending_outbox"> · {{ st.pending_outbox }} queued</template>
              <template v-if="st.conflicts"> · {{ st.conflicts }} conflict(s)</template>
            </p>
            <p v-if="lastError" class="text-[10px] text-amber-500 truncate" :title="lastError">
              last auto sync failed: {{ lastError }}
            </p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            class="flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-accent text-white cursor-pointer disabled:opacity-50"
            :disabled="running"
            @click="doSync"
          >
            <RefreshCw :size="12" :class="{ 'animate-spin': running || syncing }" aria-hidden="true" />
            Sync
          </button>
          <button
            class="p-1.5 rounded-md text-text-muted hover:text-red-400 cursor-pointer"
            :disabled="running"
            title="Unpair (local data is kept)"
            :aria-label="`Unpair ${st.device_name}`"
            @click="doForget"
          >
            <Trash2 :size="13" aria-hidden="true" />
          </button>
        </div>
      </div>

      <!-- Auto sync: on by default; runs on open/resume, on a timer while
           the app is open, and a few seconds after each local edit. -->
      <div class="flex items-center justify-between gap-2">
        <label class="flex items-center gap-2 text-[11px] text-text-secondary cursor-pointer">
          <input v-model="autoSyncEnabled" type="checkbox" class="accent-accent" />
          Auto sync
        </label>
        <select
          v-model.number="autoSyncInterval"
          :disabled="!autoSyncEnabled"
          aria-label="Auto sync interval"
          class="px-2 py-1 rounded-md bg-surface border border-border text-[11px] text-text-primary disabled:opacity-50"
        >
          <option v-for="s in INTERVAL_CHOICES" :key="s" :value="s">
            every {{ intervalLabel(s) }}
          </option>
        </select>
      </div>

      <!-- Conflicts: merge markers with keep-local / keep-phone. -->
      <div
        v-for="m in markers"
        :key="m.id"
        class="flex items-start gap-2 px-2.5 py-2 rounded-md bg-amber-500/10 border border-amber-500/30"
      >
        <AlertTriangle :size="13" class="text-amber-500 mt-0.5 shrink-0" aria-hidden="true" />
        <div class="min-w-0 flex-1 text-[10px] text-text-secondary space-y-1">
          <p class="font-medium text-[11px] text-text-primary">
            {{ m.entity }} · {{ m.field_group }} edited on both devices
          </p>
          <p class="break-all line-clamp-2">
            phone: {{ JSON.stringify(m.loser).slice(0, 160) }}
          </p>
          <div class="flex gap-1.5">
            <button
              class="px-2 py-1 rounded bg-surface border border-border text-[10px] font-medium cursor-pointer flex items-center gap-1"
              @click="resolve(m.id, 'local')"
            >
              <Check :size="10" aria-hidden="true" /> Keep desktop
            </button>
            <button
              class="px-2 py-1 rounded bg-surface border border-border text-[10px] font-medium cursor-pointer"
              @click="resolve(m.id, 'phone')"
            >
              Keep phone
            </button>
          </div>
        </div>
      </div>

      <!-- Media transfer: lazy pull under a byte budget. -->
      <div v-if="media && media.missing > 0" class="flex items-center justify-between gap-2">
        <p class="text-[10px] text-text-muted">
          {{ media.ready }}/{{ media.total }} media files on device
          ({{ fmtBytes(media.missing_bytes) }} pending)
        </p>
        <button
          class="flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-medium border border-border bg-surface cursor-pointer disabled:opacity-50"
          :disabled="running"
          @click="doMedia"
        >
          <CloudDownload :size="11" aria-hidden="true" />
          Download
        </button>
      </div>

      <button
        class="text-[10px] text-text-muted hover:text-text-primary cursor-pointer"
        @click="showLog = !showLog"
      >
        {{ showLog ? 'Hide' : 'Show' }} sync activity
      </button>
      <ul v-if="showLog" class="space-y-0.5 max-h-40 overflow-y-auto">
        <li
          v-for="(row, i) in rows"
          :key="i"
          class="text-[9px] text-text-muted font-mono flex gap-1.5"
        >
          <span class="text-text-secondary shrink-0">{{ row.at.slice(11, 19) }}</span>
          <span class="shrink-0 w-14">{{ row.direction }}{{ row.entity ? ` ${row.entity}` : '' }}</span>
          <span class="truncate">{{ row.detail }}</span>
        </li>
      </ul>
    </div>

    <!-- Not paired: the pairing form (the code shows on the desktop's
         Settings → Data → Devices). -->
    <div v-else class="px-4 py-3 space-y-2">
      <div class="flex items-center gap-2">
        <Smartphone :size="14" class="text-text-muted" aria-hidden="true" />
        <p class="text-[12px] font-medium text-text-primary">Pair with your desktop</p>
      </div>
      <p class="text-[10px] text-text-muted">
        On the desktop: Settings → Data → Devices → “Pair a device”, then type
        the 6-digit code and its LAN address here. Everything travels
        end-to-end encrypted.
      </p>
      <div class="grid grid-cols-[1fr_88px] gap-2">
        <input
          v-model="host"
          placeholder="Desktop IP (e.g. 192.168.1.50)"
          inputmode="url"
          class="px-2.5 py-1.5 rounded-md bg-surface border border-border text-[11px] text-text-primary outline-none focus:border-accent"
        />
        <input
          v-model.number="port"
          type="number"
          placeholder="18766"
          class="px-2.5 py-1.5 rounded-md bg-surface border border-border text-[11px] text-text-primary outline-none focus:border-accent"
        />
      </div>
      <input
        v-model="code"
        placeholder="6-digit code from the desktop"
        inputmode="numeric"
        maxlength="6"
        class="w-full px-2.5 py-1.5 rounded-md bg-surface border border-border text-[11px] text-text-primary outline-none focus:border-accent tracking-[0.3em]"
      />
      <input
        v-model="deviceName"
        placeholder="Device name (shown on the desktop)"
        maxlength="40"
        class="w-full px-2.5 py-1.5 rounded-md bg-surface border border-border text-[11px] text-text-primary outline-none focus:border-accent"
      />
      <button
        class="w-full px-3 py-2 rounded-md text-[12px] font-medium bg-accent text-white cursor-pointer disabled:opacity-50"
        :disabled="running || !host.trim() || code.trim().length !== 6"
        @click="doPair"
      >
        Pair &amp; sync
      </button>
    </div>
  </section>
</template>
