<script setup lang="ts">
// Mobile bottom navigation: Today · Timeline · Calendar · Notes · More.
// Same router/stores as the desktop Sidebar — a layout profile, not a fork.
// Journal gets three surfaces (a day page, a dated timeline, a month grid);
// everything that is not a daily surface (search, media, trash, settings)
// lives behind More, which stays highlighted while one of them is open.
import type { Component } from 'vue'
import { useUiStore, type ViewType } from '../../../stores/ui'
import { CalendarDays, Ellipsis, GalleryVerticalEnd, NotebookPen, Sun } from 'lucide-vue-next'

const ui = useUiStore()

interface Tab {
  view: ViewType
  icon: Component
  label: string
  /** Other views that keep this tab highlighted. */
  also?: ViewType[]
}

const tabs: Tab[] = [
  { view: 'today', icon: Sun, label: 'Today' },
  { view: 'timeline', icon: GalleryVerticalEnd, label: 'Timeline' },
  { view: 'calendar', icon: CalendarDays, label: 'Calendar' },
  { view: 'notes', icon: NotebookPen, label: 'Notes' },
  { view: 'more', icon: Ellipsis, label: 'More', also: ['media', 'trash', 'settings'] },
]

function isActive(tab: Tab): boolean {
  return ui.activeView === tab.view || !!tab.also?.includes(ui.activeView)
}
</script>

<template>
  <nav class="mobile-tab-bar" aria-label="Primary">
    <button
      v-for="tab in tabs"
      :key="tab.view"
      class="tab"
      :class="{ active: isActive(tab) }"
      :aria-current="isActive(tab) ? 'page' : undefined"
      @click="ui.setView(tab.view)"
    >
      <span class="tab-icon">
        <component :is="tab.icon" :size="22" :stroke-width="isActive(tab) ? 2.2 : 1.8" />
      </span>
      <span class="tab-label">{{ tab.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.mobile-tab-bar {
  display: flex;
  border-top: 1px solid var(--color-border);
  background: var(--color-editor);
  padding-bottom: env(safe-area-inset-bottom);
}
.tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 8px 0 8px;
  background: none;
  border: none;
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: 600;
  min-height: 56px; /* Android touch-target guidance */
}
.tab-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 30px;
  border-radius: 999px;
  transition: background-color 0.18s ease;
}
.tab.active {
  color: var(--color-sidebar);
}
.tab.active .tab-icon {
  background: color-mix(in srgb, var(--color-sidebar) 16%, transparent);
}
.dark .tab.active {
  color: var(--color-sidebar-text-secondary);
}
.dark .tab.active .tab-icon {
  background: color-mix(in srgb, var(--color-sidebar) 45%, transparent);
}
.tab-label {
  user-select: none;
}
</style>
