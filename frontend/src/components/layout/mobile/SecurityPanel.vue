<script setup lang="ts">
// Mobile security panel (G1 + G3): set the app-lock passcode, wipe this
// device's local data. Everything is device-local; the desktop keeps its
// copy.
import { onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { ShieldCheck, Trash2, HardDrive } from 'lucide-vue-next'
import { useToastStore } from '../../../stores/toast'
import { errorMessage } from '../../../utils/errorMessage'
import { mediaStatus } from '../../../api/mobile/sync'
import type { MediaStatus } from '../../../api/mobile/sync'

const toast = useToastStore()
const hasLock = ref(false)
const passcode = ref('')
const media = ref<MediaStatus | null>(null)
const confirmingWipe = ref(false)
const busy = ref(false)

async function refresh() {
  try {
    const st = await invoke<{ is_set: boolean }>('applock_is_set')
    hasLock.value = st.is_set
    media.value = await mediaStatus()
  } catch {
    // Best-effort panel.
  }
}
onMounted(refresh)

async function setLock() {
  if (busy.value || passcode.value.length < 4) return
  busy.value = true
  try {
    await invoke('applock_set', { passcode: passcode.value })
    toast.success('App lock set — it unlocks on next launch')
    passcode.value = ''
    await refresh()
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    busy.value = false
  }
}

async function wipe() {
  if (busy.value) return
  busy.value = true
  try {
    await invoke('wipe_device_data')
    toast.success('Device data wiped — pair again to restore from the desktop')
    await refresh()
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    confirmingWipe.value = false
    busy.value = false
  }
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}
</script>

<template>
  <section class="border-b border-border bg-surface/40" aria-label="Security">
    <div class="px-4 py-3 space-y-2.5">
      <div class="flex items-center gap-2">
        <ShieldCheck :size="14" :class="hasLock ? 'text-accent' : 'text-text-muted'" aria-hidden="true" />
        <p class="text-[12px] font-medium text-text-primary">
          {{ hasLock ? 'App lock enabled' : 'Set an app lock' }}
        </p>
      </div>
      <p v-if="!hasLock" class="text-[10px] text-text-muted">
        A passcode gate on launch — scrypt-hashed on this device only.
      </p>
      <div v-if="!hasLock" class="flex gap-2">
        <input
          v-model="passcode"
          type="password"
          inputmode="numeric"
          maxlength="12"
          placeholder="Passcode (min 4)"
          class="flex-1 px-2.5 py-1.5 rounded-md bg-surface border border-border text-[11px] text-text-primary outline-none focus:border-accent"
        />
        <button
          class="px-3 py-1.5 rounded-md text-[11px] font-medium bg-accent text-white cursor-pointer disabled:opacity-50"
          :disabled="busy || passcode.length < 4"
          @click="setLock"
        >
          Set
        </button>
      </div>

      <div v-if="media" class="flex items-center gap-2 text-[10px] text-text-muted">
        <HardDrive :size="12" aria-hidden="true" />
        {{ media.ready }}/{{ media.total }} media files on device
        ({{ fmtBytes(media.ready_bytes) }})
      </div>

      <button
        v-if="!confirmingWipe"
        class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[10px] font-medium border border-border bg-surface text-text-muted cursor-pointer"
        @click="confirmingWipe = true"
      >
        <Trash2 :size="11" aria-hidden="true" />
        Wipe this device
      </button>
      <div v-else class="flex items-center gap-1.5">
        <span class="text-[10px] text-red-500 flex-1">Erase all local data?</span>
        <button
          class="px-2 py-1 rounded bg-red-500 text-white text-[10px] font-medium cursor-pointer disabled:opacity-50"
          :disabled="busy"
          @click="wipe"
        >
          Erase
        </button>
        <button
          class="px-2 py-1 rounded bg-surface border border-border text-[10px] cursor-pointer"
          @click="confirmingWipe = false"
        >
          Cancel
        </button>
      </div>
    </div>
  </section>
</template>
