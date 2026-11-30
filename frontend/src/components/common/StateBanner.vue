<script setup lang="ts">
import { AlertCircle, Loader } from 'lucide-vue-next'

/**
 * StateBanner — the shared presentation-state block (loading / error / empty)
 * for view content areas, replacing the per-view hand-rolled text-only
 * "Loading…" paragraphs. Styling follows the app's existing conventions: the
 * `Loader animate-spin` spinner (ShutdownOverlay / EncryptionBadge /
 * EditorContextMenu), MediaGrid's error banner (`role="alert"`, text-danger),
 * and the muted centred empties (TimelineView / StatsView).
 *
 * Exactly one state renders. Precedence: error — a failure must never be
 * masked by loading or empty — then loading, then empty. Each prop carries
 * that state's message; the matching named slot appends richer content
 * (actions, hints) beneath it.
 */
defineProps<{
  /** Loading message — spinner + muted text, `role="status"`. */
  loading?: string
  /** Error message — danger-coloured and announced, `role="alert"`. */
  error?: string
  /** Empty-state message — muted, centred. */
  empty?: string
}>()
</script>

<template>
  <div
    v-if="error"
    class="py-8 text-center text-sm text-danger"
    role="alert"
  >
    <AlertCircle :size="16" class="mx-auto mb-1.5" />
    <p>{{ error }}</p>
    <slot name="error" />
  </div>
  <div
    v-else-if="loading"
    class="py-8 text-center text-sm text-text-muted"
    role="status"
    aria-live="polite"
  >
    <Loader :size="16" class="mx-auto mb-1.5 animate-spin" />
    <p>{{ loading }}</p>
    <slot name="loading" />
  </div>
  <div v-else-if="empty" class="py-8 text-center text-sm text-text-muted">
    <p>{{ empty }}</p>
    <slot name="empty" />
  </div>
</template>
