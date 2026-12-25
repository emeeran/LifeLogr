<script setup lang="ts">
// One journal entry as a phone card: optional date badge (timeline), headline,
// two-line snippet, tag chips, status icons and a cover thumbnail.
import { computed } from 'vue'
import { Lock, Mic, Image as ImageIcon } from 'lucide-vue-next'
import { dayLabel, entryHeadline, type CardEntry } from './mobileJournal'

const props = defineProps<{
  entry: CardEntry
  thumb?: string | null
  /** Show the day-number badge on the left (Timeline rows). */
  showDate?: boolean
  /** Small caption above the headline, e.g. "3 years ago". */
  caption?: string | null
}>()
defineEmits<{ open: [id: number] }>()

const label = computed(() => dayLabel(props.entry.entry_date))
// Diarium-style rows: a titled entry shows its title over the snippet; an
// untitled one leads with its own words instead of repeating them.
const body = computed(() =>
  props.entry.is_encrypted ? '' : (props.entry.body_snippet ?? '').replace(/\s+/g, ' ').trim(),
)
const headline = computed(() => {
  if (props.entry.is_encrypted) return 'Encrypted entry'
  const title = props.entry.title?.replace(/\\n/g, ' ').trim()
  if (title) return title
  return body.value ? null : entryHeadline(null, '')
})
/** The body without a leading copy of the title (auto-titles repeat it). */
const snippet = computed(() => {
  const h = headline.value
  return h && body.value.startsWith(h) ? body.value.slice(h.length).trim() : body.value
})
</script>

<template>
  <button class="entry-card" type="button" @click="$emit('open', entry.id)">
    <div v-if="showDate" class="date-badge" aria-hidden="true">
      <span class="badge-day">{{ label.day }}</span>
      <span class="badge-weekday">{{ label.weekdayShort }}</span>
    </div>
    <div class="card-main">
      <p v-if="caption" class="card-caption">{{ caption }}</p>
      <p v-if="headline" class="card-title">
        <Lock v-if="entry.is_encrypted" :size="13" class="inline-icon" />
        {{ headline }}
      </p>
      <p v-if="snippet" class="card-snippet" :class="{ lead: !headline }">{{ snippet }}</p>
      <div v-if="entry.tags.length || entry.has_recording || entry.media_count" class="card-meta">
        <span v-for="tag in entry.tags.slice(0, 3)" :key="tag.id" class="tag-chip">#{{ tag.name }}</span>
        <span v-if="entry.tags.length > 3" class="meta-more">+{{ entry.tags.length - 3 }}</span>
        <span v-if="entry.media_count" class="meta-icon" :aria-label="`${entry.media_count} attachments`">
          <ImageIcon :size="12" />{{ entry.media_count }}
        </span>
        <Mic v-if="entry.has_recording" :size="12" class="meta-icon" aria-label="Has a voice clip" />
      </div>
    </div>
    <img v-if="thumb" :src="thumb" alt="" class="card-thumb" loading="lazy" decoding="async" />
  </button>
</template>

<style scoped>
.entry-card {
  display: flex;
  align-items: stretch;
  gap: 12px;
  width: 100%;
  text-align: left;
  padding: 12px;
  border: 1px solid var(--color-border);
  border-radius: 16px;
  background: var(--color-editor);
  color: var(--color-text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
  transition: transform 0.12s ease;
}
.entry-card:active {
  transform: scale(0.985);
}
.date-badge {
  flex: none;
  width: 44px;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 2px;
  color: var(--color-sidebar);
}
.dark .date-badge {
  color: var(--color-sidebar-text-secondary);
}
.badge-day {
  font-size: 24px;
  font-weight: 700;
  line-height: 1;
}
.badge-weekday {
  margin-top: 3px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--color-text-muted);
}
.card-main {
  flex: 1;
  min-width: 0;
}
.card-caption {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-sidebar);
  margin-bottom: 2px;
}
.dark .card-caption {
  color: var(--color-sidebar-text-secondary);
}
.card-title {
  font-size: 15px;
  font-weight: 650;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inline-icon {
  display: inline;
  vertical-align: -1px;
  margin-right: 2px;
}
.card-snippet {
  margin-top: 3px;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.45;
  color: var(--color-text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card-snippet.lead {
  margin-top: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--color-text-primary);
  -webkit-line-clamp: 3;
}
.card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--color-text-muted);
}
.tag-chip {
  padding: 1px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-sidebar) 14%, transparent);
  color: var(--color-sidebar);
  font-weight: 600;
}
.dark .tag-chip {
  color: var(--color-sidebar-text-secondary);
  background: color-mix(in srgb, var(--color-sidebar) 40%, transparent);
}
.meta-icon {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.card-thumb {
  flex: none;
  width: 68px;
  height: 68px;
  border-radius: 12px;
  object-fit: cover;
  align-self: center;
  background: var(--color-surface-hover);
}
</style>
