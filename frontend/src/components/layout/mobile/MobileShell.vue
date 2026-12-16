<script setup lang="ts">
// Mobile layout profile shell (PRD §8): routed view + bottom tab bar +
// compose FAB + full-screen sheet host. Desktop chrome (sidebar, tool
// drawer, splitter) is intentionally absent — capability flags hide the
// desktop-only features inside the shared views themselves.
import { computed, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import { useUiStore } from '../../../stores/ui'
import { Plus } from 'lucide-vue-next'
import { todayIsoKey } from '../../../composables/useFormat'
import { isDateKey } from './mobileJournal'
import MobileTabBar from './MobileTabBar.vue'
import MobileSheetHost from './MobileSheetHost.vue'
import SearchPalette from '../../search/SearchPalette.vue'
import ErrorBoundary from '../../common/ErrorBoundary.vue'
import LockGate from './LockGate.vue'
import { startAutoSync, stopAutoSync } from '../../../composables/useMobileAutoSync'

const ui = useUiStore()
const route = useRoute()

// Keep the phone and the paired desktop in step on its own (open, resume,
// a timer while open, and shortly after each local edit).
onMounted(startAutoSync)
onUnmounted(stopAutoSync)

// FAB only on the Journal tab (G1: ≤2 taps from open to writing) — the
// journal surface is the calendar grid.
// Since the Diarium-style revamp the journal has three surfaces (day page,
// timeline, month grid) and each carries the FAB.
const JOURNAL_ROUTES = new Set(['today', 'timeline', 'calendar'])
const showCompose = computed(
  () => JOURNAL_ROUTES.has(String(route.name)) && !ui.showEditor,
)

/** New entry on the day being viewed (the Today page's `?date=`), else today
 *  in LOCAL time — `toISOString()` is UTC and wrote to yesterday after
 *  midnight east of UTC. */
function compose() {
  const viewed = route.name === 'today' ? route.query.date : undefined
  ui.requestNewEntry(isDateKey(viewed) ? viewed : todayIsoKey())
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
  background: var(--color-surface);
  color: var(--color-text-primary);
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
  bottom: calc(84px + env(safe-area-inset-bottom));
  width: 56px;
  height: 56px;
  border-radius: 18px;
  border: none;
  background: var(--color-sidebar);
  color: var(--color-sidebar-text);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.28);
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
