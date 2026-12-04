<script setup lang="ts">
// Mobile bottom tab bar (PRD §8): Journal · Calendar · Notes · Search ·
// Tasks · Settings. Same router/stores as the desktop Sidebar — a layout
// profile, not a fork. Search is an action (opens the global palette
// overlay) rather than a route, matching the desktop's mod+k behavior.
// Calendar is the Phase F sixth tab (§10 decision): the shared
// CalendarGrid view over the on-device events commands.
import { useUiStore, type ViewType } from '../../../stores/ui'
import {
  BookOpen,
  CalendarDays,
  NotebookPen,
  Search,
  ListChecks,
  Settings,
} from 'lucide-vue-next'
import type { Component } from 'vue'

const ui = useUiStore()

interface Tab {
  id: string
  view: ViewType | null
  icon: Component
  label: string
}

const tabs: Tab[] = [
  { id: 'journal', view: 'timeline', icon: BookOpen, label: 'Journal' },
  { id: 'calendar', view: 'calendar', icon: CalendarDays, label: 'Calendar' },
  { id: 'notes', view: 'notes', icon: NotebookPen, label: 'Notes' },
  { id: 'search', view: null, icon: Search, label: 'Search' },
  { id: 'tasks', view: 'tasks', icon: ListChecks, label: 'Tasks' },
  { id: 'settings', view: 'settings', icon: Settings, label: 'Settings' },
]

function activate(tab: Tab) {
  if (tab.view === null) {
    ui.openSearchPalette()
    return
  }
  ui.setView(tab.view)
}

function isActive(tab: Tab): boolean {
  return tab.view !== null && ui.activeView === tab.view
}
</script>

<template>
  <nav class="mobile-tab-bar" aria-label="Primary">
    <button
      v-for="tab in tabs"
      :key="tab.id"
      class="tab"
      :class="{ active: isActive(tab) }"
      :aria-current="isActive(tab) ? 'page' : undefined"
      @click="activate(tab)"
    >
      <component :is="tab.icon" :size="22" :stroke-width="1.8" />
      <span class="tab-label">{{ tab.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.mobile-tab-bar {
  display: flex;
  border-top: 1px solid var(--border, #e2e2e2);
  background: var(--bg-primary, #fff);
  padding-bottom: env(safe-area-inset-bottom);
}
.tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 8px 0 6px;
  background: none;
  border: none;
  color: var(--text-secondary, #666);
  font-size: 10px;
  min-height: 44px; /* Android touch-target guidance */
}
.tab.active {
  color: var(--accent, #2563eb);
}
.tab-label {
  user-select: none;
}
</style>
