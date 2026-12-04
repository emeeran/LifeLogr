<script setup lang="ts">
// G1: the mobile app lock — a full-screen passcode gate over the shell.
// The passcode never leaves the device: the core stores a scrypt-derived
// verification token (the same KDF family as entry encryption); verify
// decrypts it. The gate locks on app start whenever a lock is set.
import { onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { Lock } from 'lucide-vue-next'
import { errorMessage } from '../../../utils/errorMessage'

// Closed until proven otherwise: the shell must never flash content while
// the lock check is in flight (or if it fails — fail closed, re-verifying).
const locked = ref(true)
const passcode = ref('')
const checking = ref(false)
const error = ref('')

onMounted(async () => {
  try {
    const st = await invoke<{ is_set: boolean }>('applock_is_set')
    locked.value = st.is_set
  } catch {
    // Fail CLOSED: leave the gate up; a correct passcode still unlocks.
  }
})

async function unlock() {
  if (checking.value || !passcode.value) return
  checking.value = true
  error.value = ''
  try {
    await invoke('applock_verify', { passcode: passcode.value })
    locked.value = false
    passcode.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    checking.value = false
  }
}
</script>

<template>
  <div v-if="locked" class="lock-gate" role="dialog" aria-label="App lock">
    <div class="lock-card">
      <div class="lock-icon">
        <Lock :size="28" aria-hidden="true" />
      </div>
      <p class="lock-title">LifeLogr is locked</p>
      <input
        v-model="passcode"
        type="password"
        inputmode="numeric"
        autocomplete="off"
        placeholder="Passcode"
        autofocus
        class="lock-input"
        @keydown.enter="unlock"
      />
      <p v-if="error" class="lock-error">{{ error }}</p>
      <button
        class="lock-button"
        :disabled="checking || !passcode"
        @click="unlock"
      >
        Unlock
      </button>
    </div>
  </div>
</template>

<style scoped>
.lock-gate {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: var(--bg-primary, #fff);
  display: flex;
  align-items: center;
  justify-content: center;
}
.lock-card {
  width: min(320px, 86vw);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 28px 24px;
  border: 1px solid var(--border, #e2e2e2);
  border-radius: 16px;
  background: var(--bg-secondary, #fafafa);
}
.lock-icon {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent, #2563eb);
  color: #fff;
}
.lock-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary, #111);
}
.lock-input {
  width: 100%;
  padding: 12px 14px;
  border: 1px solid var(--border, #e2e2e2);
  border-radius: 10px;
  font-size: 16px;
  text-align: center;
  letter-spacing: 0.2em;
  background: var(--bg-primary, #fff);
  color: var(--text-primary, #111);
  outline: none;
}
.lock-input:focus {
  border-color: var(--accent, #2563eb);
}
.lock-error {
  font-size: 12px;
  color: #dc2626;
}
.lock-button {
  width: 100%;
  padding: 12px;
  border: none;
  border-radius: 10px;
  background: var(--accent, #2563eb);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
.lock-button:disabled {
  opacity: 0.5;
}
</style>
