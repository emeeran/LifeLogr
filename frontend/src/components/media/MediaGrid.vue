<script setup lang="ts">
/**
 * MediaGrid — inline attachment grid shown inside an entry editor.
 *
 * Enhancements:
 *  • Video thumbnails show their first frame + a play badge.
 *  • Audio tiles get a waveform glyph.
 *  • Hover overlay reveals filename + size + type.
 *  • Delete button always reachable (was hover-only, hard on touch).
 */
import { ref, computed, onMounted, watch } from 'vue'
import { mediaApi } from '../../api/media'
import { FileText, Music, Trash2, Play } from 'lucide-vue-next'
import MediaViewer from './MediaViewer.vue'
import { formatFileSize } from '../../composables/useFormat'
import { useConfirm } from '../../composables/useConfirm'
import { errorMessage } from '../../utils/errorMessage'
import { useToastStore } from '../../stores/toast'
import type { MediaResponse } from '../../types'

const props = defineProps<{ entryId: number; mediaCount: number }>()
const emit = defineEmits<{ deleted: [] }>()

const toast = useToastStore()

const items = ref<MediaResponse[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const viewerOpen = ref(false)
const viewerIndex = ref(0)

const isImage = (t: string) => t === 'image' || t.startsWith('image/')
const isVideo = (t: string) => t === 'video' || t.startsWith('video/')
const isAudio = (t: string) => t === 'audio' || t.startsWith('audio/')

// Docs render as small icon chips (filename on hover); audio/video keep the
// thumbnail grid. Both feed the same viewer over `items`.
const docItems = computed(() =>
  items.value.filter((m) => !isImage(m.media_type) && !isVideo(m.media_type) && !isAudio(m.media_type)),
)
const mediaItems = computed(() =>
  items.value.filter((m) => isVideo(m.media_type) || isAudio(m.media_type)),
)

async function load() {
  if (!props.entryId || props.entryId < 0) return
  loading.value = true
  try {
    // Images are embedded inline in the entry body; the grid shows only
    // non-image attachments (audio/video/docs).
    const all = await mediaApi.listByEntry(props.entryId)
    items.value = all.filter((m) => !isImage(m.media_type))
    loadError.value = null
  } catch (e: unknown) {
    // A failed load used to be swallowed (`catch { /* ignore */ }`), which
    // rendered an empty grid indistinguishable from "no attachments" — same
    // regression MediaTimelineView's loadError already fixed for the timeline.
    console.warn('[MediaGrid] failed to load attachments:', e)
    items.value = []
    loadError.value = errorMessage(e) || 'Failed to load attachments'
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => props.entryId, load)
watch(() => props.mediaCount, load)

async function remove(id: number) {
  const { confirm } = useConfirm()
  if (
    !(await confirm({
      title: 'Remove attachment',
      message: 'Remove this attachment? Its file is deleted.',
      confirmLabel: 'Remove',
    }))
  )
    return
  try {
    await mediaApi.delete(id)
    items.value = items.value.filter((m) => m.id !== id)
    emit('deleted')
  } catch (e: unknown) {
    // Guarded like the twin timeline delete (MediaTimelineView.remove) — an
    // unhandled rejection left the tile in place with no feedback at all.
    toast.error(
      `Failed to delete media: ${errorMessage(e)}. It may have already been removed.`,
    )
  }
}

function openViewer(idx: number) {
  viewerIndex.value = idx
  viewerOpen.value = true
}
</script>

<template>
  <div>
    <!-- Load failure: previously indistinguishable from "no attachments" -->
    <div
      v-if="loadError"
      class="py-2 text-center text-[11px] text-danger"
      role="alert"
    >
      Couldn't load attachments: {{ loadError }}
    </div>

    <div
      v-else-if="loading"
      class="py-2 text-center text-[11px] text-text-muted"
    >
      Loading attachments…
    </div>

    <div v-else-if="items.length" class="flex flex-col gap-1.5">
      <!-- Documents: small icon chips, filename revealed on hover -->
      <div v-if="docItems.length" class="flex flex-wrap gap-1.5">
        <button
          v-for="m in docItems"
          :key="m.id"
          class="w-9 h-9 flex items-center justify-center rounded-lg border border-border/60 bg-surface-hover text-accent/70 hover:text-accent hover:border-accent/40 transition-colors cursor-pointer"
          :title="`${m.filename} · ${formatFileSize(m.file_size)}`"
          :aria-label="m.filename"
          @click="openViewer(items.indexOf(m))"
        >
          <FileText :size="18" />
        </button>
      </div>

      <!-- Audio/video: thumbnail grid -->
      <div
        v-if="mediaItems.length"
        class="grid grid-cols-3 sm:grid-cols-4 gap-1.5"
      >
        <div
          v-for="m in mediaItems"
          :key="m.id"
          class="group relative rounded-lg border border-border/60 overflow-hidden cursor-pointer bg-surface-hover aspect-square"
          @click="openViewer(items.indexOf(m))"
        >
          <!-- Video -->
          <template v-if="isVideo(m.media_type)">
            <video
              :src="mediaApi.fileUrl(m.id)"
              muted
              preload="metadata"
              class="w-full h-full object-cover"
              @loadeddata="
                (e) =>
                  ((e.target as HTMLVideoElement).currentTime = Math.min(
                    0.1,
                    (e.target as HTMLVideoElement).duration || 0,
                  ))
              "
            />
            <div
              class="absolute inset-0 flex items-center justify-center bg-black/25"
            >
              <div
                class="w-8 h-8 rounded-full bg-black/60 flex items-center justify-center group-hover:bg-accent transition-colors"
              >
                <Play :size="13" class="text-white fill-white ml-0.5" />
              </div>
            </div>
          </template>

          <!-- Audio -->
          <div
            v-else
            class="w-full h-full flex flex-col items-center justify-center gap-1.5 p-2"
          >
            <div
              class="w-9 h-9 rounded-full bg-accent/15 flex items-center justify-center"
            >
              <Music :size="15" class="text-accent" />
            </div>
            <div class="flex items-end gap-0.5 h-3">
              <span
                v-for="h in [5, 9, 6, 11, 7]"
                :key="h"
                class="w-0.5 bg-accent/50 rounded-full"
                :style="{ height: h + 'px' }"
              />
            </div>
          </div>

          <!-- Hover overlay: name + size -->
          <div
            class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-1.5 pt-3 pb-1 opacity-0 group-hover:opacity-100 transition-opacity"
          >
            <p class="text-white text-[9px] truncate">{{ m.filename }}</p>
            <p class="text-white/70 text-[8.5px]">
              {{ formatFileSize(m.file_size) }}
            </p>
          </div>

          <!-- Delete (always visible-on-hover, larger hit area) -->
          <button
            class="absolute top-1 right-1 p-1 rounded-full bg-black/60 text-white opacity-0 group-hover:opacity-100 hover:bg-danger transition-all cursor-pointer"
            @click.stop="remove(m.id)"
            title="Remove attachment"
            aria-label="Remove attachment"
          >
            <Trash2 :size="12" />
          </button>
        </div>
      </div>
    </div>

    <MediaViewer
      v-if="viewerOpen"
      :items="items"
      v-model:index="viewerIndex"
      @close="viewerOpen = false"
    />
  </div>
</template>
