<script setup lang="ts">
// Mobile layout profile shell (PRD §8): routed view + bottom tab bar +
// compose FAB + full-screen sheet host. Desktop chrome (sidebar, tool
// drawer, splitter) is intentionally absent — capability flags hide the
// desktop-only features inside the shared views themselves.
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { useUiStore } from '../../../stores/ui'
import { Plus } from 'lucide-vue-next'
import MobileTabBar from './MobileTabBar.vue'
import MobileSheetHost from './MobileSheetHost.vue'
import SearchPalette from '../../search/SearchPalette.vue'
import ErrorBoundary from '../../common/ErrorBoundary.vue'
import LockGate from './LockGate.vue'
import { syncMobileNotifications } from '../../../composables/useMobileNotifications'

const ui = useUiStore()
const route = useRoute()

// FAB only on the Journal tab (G1: ≤2 taps from open to writing).
// F4: re-arm event reminders from the store on every app start AND on
// foreground focus (schedules die on reboot; edits made while the app
// stays open must rebuild them; the store is the source of truth).
onMounted(syncMobileNotifications)
onMounted(() => {
  window.addEventListener('focus', () => void syncMobileNotifications())
})

// FAB only on the Journal tab (G1: ≤2 taps from open to writing) — the
// journal surface is the calendar grid.
const showCompose = computed(() => route.name === 'calendar' && !ui.showEditor)

function compose() {
  const today = new Date().toISOString().slice(0, 10)
  ui.requestNewEntry(today)
}
</script>

<template>
  <div class="mobile-shell">
    <!-- G1: the passcode gate sits above everything when a lock is set. -->
    <LockGate />
    <main class="mobile-content">
      <ErrorBoundary>
        <router-view />
      </ErrorBoundary>
    </main>
    <Transition name="fab">
      <button v-if="showCompose" class="compose-fab" aria-label="New entry" @click="compose">
        <Plus :size="26" />
      </button>
    </Transition>
    <MobileSheetHost />
    <!-- Search tab opens the shared palette overlay (full-screen on mobile). -->
    <SearchPalette v-if="ui.searchPaletteOpen" />
    <MobileTabBar />
  </div>
</template>

<style scoped>
.mobile-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  /* dvh needs WebView 108+; the vh line above is the fallback (older
   * WebViews drop the dvh declaration, not the whole rule). */
  height: 100dvh;
  background: var(--bg-primary, #fff);
  color: var(--text-primary, #111);
}
.mobile-content {
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding-top: env(safe-area-inset-top);
}
.compose-fab {
  position: fixed;
  right: 20px;
  /* Sit above the tab bar, respecting its inset. */
  bottom: calc(72px + env(safe-area-inset-bottom));
  width: 56px;
  height: 56px;
  border-radius: 50%;
  border: none;
  background: var(--accent, #2563eb);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
  z-index: 50;
}
.fab-enter-active,
.fab-leave-active {
  transition: transform 0.18s ease, opacity 0.18s ease;
}
.fab-enter-from,
.fab-leave-to {
  transform: scale(0.6);
  opacity: 0;
}
</style>
