<script setup lang="ts">
// "More" tab: the phone's home for everything that is not a daily surface —
// search, the media gallery, trash, settings — plus a quick theme switch.
import type { Component } from 'vue'
import { Search, Images, Trash2, Settings, Moon, ChevronRight } from 'lucide-vue-next'
import { useUiStore, type ViewType } from '../../../stores/ui'
import { APP_VERSION } from '../../../version'

const ui = useUiStore()

interface Row {
  id: string
  label: string
  hint: string
  icon: Component
  view?: ViewType
}

const rows: Row[] = [
  { id: 'search', label: 'Search', hint: 'Entries and notes', icon: Search },
  { id: 'media', label: 'Media', hint: 'Every photo and clip', icon: Images, view: 'media' },
  { id: 'trash', label: 'Trash', hint: 'Restore deleted entries', icon: Trash2, view: 'trash' },
  { id: 'settings', label: 'Settings', hint: 'Sync, security, appearance', icon: Settings, view: 'settings' },
]

function activate(row: Row) {
  if (row.view) ui.setView(row.view)
  else ui.openSearchPalette()
}
</script>

<template>
  <div class="more-view">
    <header class="brand-card">
      <img src="/logo-teal.png" alt="" class="brand-logo" />
      <div>
        <p class="brand-name">LifeSuvadi</p>
        <p class="brand-version">Version {{ APP_VERSION }}</p>
      </div>
    </header>

    <nav class="row-group" aria-label="More">
      <button v-for="row in rows" :key="row.id" class="row" @click="activate(row)">
        <span class="row-icon"><component :is="row.icon" :size="20" /></span>
        <span class="row-text">
          <span class="row-label">{{ row.label }}</span>
          <span class="row-hint">{{ row.hint }}</span>
        </span>
        <ChevronRight :size="18" class="row-chevron" />
      </button>
    </nav>

    <div class="row-group">
      <label class="row">
        <span class="row-icon"><Moon :size="20" /></span>
        <span class="row-text">
          <span class="row-label">Dark mode</span>
        </span>
        <input type="checkbox" class="switch" :checked="ui.darkMode" @change="ui.toggleTheme()" />
      </label>
    </div>
  </div>
</template>

<style scoped>
.more-view {
  min-height: 100%;
  padding: 16px 14px 32px;
  background: var(--color-surface);
  color: var(--color-text-primary);
}
.brand-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px;
  border-radius: 20px;
  background: var(--color-sidebar);
  color: var(--color-sidebar-text);
}
.brand-logo {
  width: 52px;
  height: 52px;
  border-radius: 14px;
  background: #fff;
  padding: 6px;
}
.brand-name {
  font-size: 20px;
  font-weight: 750;
}
.brand-version {
  font-size: 12px;
  color: var(--color-sidebar-text-secondary);
}
.row-group {
  margin-top: 16px;
  border-radius: 18px;
  overflow: hidden;
  background: var(--color-editor);
  border: 1px solid var(--color-border);
}
.row {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-height: 60px;
  padding: 10px 14px;
  text-align: left;
}
.row + .row {
  border-top: 1px solid var(--color-border);
}
.row:active {
  background: var(--color-surface-hover);
}
.row-icon {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-sidebar);
  background: color-mix(in srgb, var(--color-sidebar) 14%, transparent);
}
.dark .row-icon {
  color: var(--color-sidebar-text-secondary);
  background: color-mix(in srgb, var(--color-sidebar) 40%, transparent);
}
.row-text {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.row-label {
  font-size: 15px;
  font-weight: 600;
}
.row-hint {
  font-size: 12px;
  color: var(--color-text-muted);
}
.row-chevron {
  color: var(--color-text-muted);
}
.switch {
  width: 20px;
  height: 20px;
  accent-color: var(--color-sidebar);
}
</style>
