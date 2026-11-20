<script setup lang="ts">
// Debug sync panel (dev builds only) — pairs against the desktop LAN
// listener and runs the engine. The polished Sync settings screen is P5;
// this is the live-test harness for the P4 wire format.
import { onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { useToastStore } from '../../../stores/toast'
import { errorMessage } from '../../../utils/errorMessage'

const toast = useToastStore()
const host = ref('192.168.240.1')
const port = ref(18766)
const code = ref('')
const deviceName = ref('waydroid-test')
const status = ref('checking…')
const running = ref(false)

async function loadStatus() {
  try {
    const s = await invoke<{ paired: boolean; host: string | null; port: number | null; last_result: string | null }>(
      'sync_status',
    )
    status.value = s.paired
      ? `paired → ${s.host}:${s.port} · last: ${s.last_result ?? 'never'}`
      : 'not paired'
    if (s.host) host.value = s.host
    if (s.port) port.value = s.port
  } catch (e) {
    status.value = `status failed: ${errorMessage(e)}`
  }
}
onMounted(loadStatus)

async function pair() {
  running.value = true
  try {
    const id = await invoke<number>('sync_pair', {
      host: host.value,
      port: port.value,
      code: code.value,
      deviceName: deviceName.value,
    })
    toast.success(`Paired as device ${id}`)
    await loadStatus()
  } catch (e) {
    toast.error(`Pair failed: ${errorMessage(e)}`)
  } finally {
    running.value = false
  }
}

async function syncNow() {
  running.value = true
  try {
    const r = await invoke<{ pulled: number; pushed: number; tombstones: number }>('sync_run_now')
    toast.success(`Sync: pulled ${r.pulled}, pushed ${r.pushed}, tombstones ${r.tombstones}`)
    await loadStatus()
  } catch (e) {
    toast.error(`Sync failed: ${errorMessage(e)}`)
  } finally {
    running.value = false
  }
}
</script>

<template>
  <div class="sync-debug">
    <h3>Device sync (debug)</h3>
    <p class="status">{{ status }}</p>
    <label>
      Desktop IP
      <input v-model="host" />
    </label>
    <label>
      Port
      <input v-model="port" type="number" />
    </label>
    <label>
      Pairing code (from desktop Settings)
      <input v-model="code" inputmode="numeric" maxlength="6" placeholder="6-digit code" />
    </label>
    <div class="row">
      <button :disabled="running" @click="pair">Pair</button>
      <button :disabled="running" @click="syncNow">Sync now</button>
    </div>
  </div>
</template>

<style scoped>
.sync-debug {
  border: 1px dashed #888;
  border-radius: 8px;
  padding: 12px;
  margin: 12px;
  font-size: 13px;
}
.status {
  font-family: monospace;
  font-size: 11px;
  color: #666;
}
label {
  display: block;
  margin: 6px 0;
}
input {
  width: 100%;
  padding: 6px;
  border: 1px solid #ccc;
  border-radius: 4px;
}
.row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
button {
  padding: 8px 14px;
  border-radius: 6px;
  border: none;
  background: #2563eb;
  color: white;
}
button:disabled {
  opacity: 0.5;
}
</style>
