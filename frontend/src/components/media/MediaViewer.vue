<script setup lang="ts">
/**
 * MediaViewer — full-screen lightbox for images / video / audio / docs.
 *
 * Enhancements:
 *  • Zoom toolbar (reset / in / out / fit) with percentage indicator.
 *  • Keyboard hints and a clean caption + filename + size footer.
 *  • Download action in the toolbar; caption shown beneath the media.
 *  • Drag-to-pan when zoomed in — images AND videos.
 *  • Double-click toggles zoom on both images and videos.
 *  • Video uses native controls (relies on backend range support).
 *  • `single` prop: open one inline-embedded media (editors' preview
 *    double-click) instead of navigating an attachment list.
 *  • Images render from the cached ≤640 px /thumb endpoint while the displayed
 *    size stays within ~2× the viewport (an upscaled WebP looks fine there);
 *    the full original is only fetched once the user zooms past that or hits
 *    download — decoding a 6000-px original for a fit-to-screen view was a
 *    multi-gigabyte renderer allocation.
 */
import { computed, ref, onMounted, onUnmounted } from 'vue'
import {
  X,
  ChevronLeft,
  ChevronRight,
  Download,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-vue-next'
import { mediaApi } from '../../api/media'
import { mediaSave } from '../../api/mobile/sync'
import { useToastStore } from '../../stores/toast'
import { errorMessage } from '../../utils/errorMessage'
import { isMobile } from '../../utils/runtime'
import { formatFileSize, isImageType } from '../../composables/useFormat'
import { useModalFocus } from '../../composables/useModalFocus'
import type { MediaResponse } from '../../types'

// Modal a11y: Tab trap + focus restore. Esc/arrows stay on the document
// listener below (they must work while focus sits on the media itself).
const modal = useModalFocus(() => true)

const props = defineProps<{
  items: MediaResponse[]
  startIndex?: number
  /** Open a single inline media (src + type) — no list navigation. */
  single?: { src: string; mediaType: string; filename?: string } | null
}>()
const emit = defineEmits<{ close: [] }>()

const index = defineModel<number>('index', { default: 0 })

const isVideo = (type: string) => type === 'video' || type.startsWith('video/')
const isAudio = (type: string) => type === 'audio' || type.startsWith('audio/')

const zoom = ref(1)
const panX = ref(0)
const panY = ref(0)
const dragging = ref(false)
let dragStart = { x: 0, y: 0, px: 0, py: 0 }

const current = computed(() => props.items[index.value])

// ── Download on the phone ──
// The Android webview has no download handler, so an <a download> to the
// media:// protocol does nothing: the shell copies the file into
// Download/LifeSuvadi instead.
const saving = ref(false)
const mobileMediaId = computed<number | null>(() => {
  if (!props.single) return current.value?.id ?? null
  const m = /\/(?:file|thumb)\/(\d+)/.exec(props.single.src)
  return m ? Number(m[1]) : null
})
async function saveToPhone() {
  const id = mobileMediaId.value
  if (id == null || saving.value) return
  const toast = useToastStore()
  saving.value = true
  try {
    const { path } = await mediaSave(id)
    toast.success(`Saved to ${path.replace(/^\/storage\/emulated\/0\//, '')}`)
  } catch (e) {
    toast.error(`Couldn't save: ${errorMessage(e)}`)
  } finally {
    saving.value = false
  }
}
const fileUrl = computed(() =>
  props.single
    ? props.single.src
    : current.value
      ? mediaApi.fileUrl(current.value.id)
      : '',
)

/** Zoom past which the full original is fetched (zoom 1 = fit to viewport). */
const FULL_RES_ZOOM = 2

/**
 * What the <img>/<video>/<audio> actually decode. Images stay on the cached
 * thumbnail until zoom exceeds FULL_RES_ZOOM (≈2× viewport); everything else
 * has no thumbnail endpoint and always streams the full file.
 */
const displayUrl = computed(() => {
  if (
    !props.single &&
    isImageType(activeType.value) &&
    zoom.value <= FULL_RES_ZOOM
  )
    return current.value ? mediaApi.thumbUrl(current.value.id) : ''
  return fileUrl.value
})
const activeType = computed(() =>
  props.single ? props.single.mediaType : (current.value?.media_type ?? ''),
)
const activeName = computed(() =>
  props.single
    ? (props.single.filename ?? 'media')
    : (current.value?.filename ?? ''),
)
const typeLabel = computed(() => {
  const t = activeType.value
  if (!t) return ''
  if (isImageType(t)) return 'Image'
  if (isVideo(t)) return 'Video'
  if (isAudio(t)) return 'Audio'
  return 'Document'
})

function prev() {
  if (index.value > 0) {
    index.value--
    resetZoom()
  }
}
function next() {
  if (index.value < props.items.length - 1) {
    index.value++
    resetZoom()
  }
}
function resetZoom() {
  zoom.value = 1
  panX.value = 0
  panY.value = 0
}
function zoomIn() {
  zoom.value = Math.min(8, +(zoom.value + 0.25).toFixed(2))
}
function zoomOut() {
  zoom.value = Math.max(0.25, +(zoom.value - 0.25).toFixed(2))
  if (zoom.value === 1) resetZoom()
}

/** Zoomable in the viewer: images and videos (audio/docs have no frame). */
const zoomable = computed(
  () => isImageType(activeType.value) || isVideo(activeType.value),
)

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
  else if (e.key === 'ArrowLeft' && !props.single) prev()
  else if (e.key === 'ArrowRight' && !props.single) next()
  else if (e.key === '+' || e.key === '=') zoomIn()
  else if (e.key === '-' || e.key === '_') zoomOut()
  else if (e.key === '0') resetZoom()
}

function onWheel(e: WheelEvent) {
  if (zoomable.value) {
    e.preventDefault()
    if (e.deltaY < 0) zoomIn()
    else zoomOut()
  }
}

// Drag-to-pan for zoomed media (image or video).
function onPointerDown(e: PointerEvent) {
  if (zoom.value <= 1) return
  dragging.value = true
  dragStart = { x: e.clientX, y: e.clientY, px: panX.value, py: panY.value }
  ;(e.target as Element).setPointerCapture?.(e.pointerId)
}
function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
  panX.value = dragStart.px + (e.clientX - dragStart.x)
  panY.value = dragStart.py + (e.clientY - dragStart.y)
}
function onPointerUp() {
  dragging.value = false
}

onMounted(() => {
  document.addEventListener('keydown', onKey)
  document.addEventListener('wheel', onWheel, { passive: false })
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('wheel', onWheel)
})
</script>

<template>
  <div
    ref="modal.container"
    class="fixed inset-0 z-50 bg-black/92 backdrop-blur-sm flex items-center justify-center select-none"
    role="dialog"
    aria-modal="true"
    aria-label="Media viewer"
    tabindex="-1"
    @click.self="emit('close')"
    @keydown="modal.onKeydown"
  >
    <!-- Top toolbar -->
    <div
      class="absolute top-0 inset-x-0 z-20 flex items-center justify-between px-4 py-3 bg-gradient-to-b from-black/70 to-transparent"
    >
      <span class="text-[12px] text-white/80 font-medium truncate max-w-[40%]">
        {{ activeName }}
      </span>

      <div class="flex items-center gap-1.5">
        <!-- Zoom controls (images + video) -->
        <template v-if="zoomable">
          <button
            class="toolbar-btn"
            title="Zoom out (−)"
            aria-label="Zoom out"
            @click="zoomOut"
          >
            <ZoomOut :size="16" />
          </button>
          <button
            class="toolbar-btn !px-2 min-w-[3rem]"
            title="Reset zoom (0)"
            aria-label="Reset zoom"
            @click="resetZoom"
          >
            {{ Math.round(zoom * 100) }}%
          </button>
          <button
            class="toolbar-btn"
            title="Zoom in (+)"
            aria-label="Zoom in"
            @click="zoomIn"
          >
            <ZoomIn :size="16" />
          </button>
        </template>

        <button
          v-if="isMobile && (current || single)"
          type="button"
          title="Save to phone"
          aria-label="Save to phone"
          class="toolbar-btn"
          :disabled="saving"
          @click="saveToPhone"
        >
          <Download :size="16" />
        </button>
        <a
          v-else-if="current || single"
          :href="fileUrl"
          :download="activeName"
          title="Download"
          aria-label="Download"
          class="toolbar-btn"
          ><Download :size="16"
        /></a>
        <button
          class="toolbar-btn"
          title="Close (Esc)"
          aria-label="Close viewer"
          @click="emit('close')"
        >
          <X :size="18" />
        </button>
      </div>
    </div>

    <!-- Nav arrows -->
    <button
      v-if="!single && index > 0"
      class="nav-btn left-4"
      aria-label="Previous item"
      @click="prev"
    >
      <ChevronLeft :size="26" />
    </button>
    <button
      v-if="!single && index < items.length - 1"
      class="nav-btn right-4"
      aria-label="Next item"
      @click="next"
    >
      <ChevronRight :size="26" />
    </button>

    <!-- Content -->
    <template v-if="current || single">
      <!-- Image (zoom + pan) -->
      <img
        v-if="isImageType(activeType)"
        :src="displayUrl"
        :alt="activeName"
        class="max-w-full max-h-[calc(100vh-7rem)] object-contain transition-transform duration-100"
        :class="{ 'cursor-grab': zoom > 1, 'cursor-grabbing': dragging }"
        :style="{ transform: `translate(${panX}px, ${panY}px) scale(${zoom})` }"
        draggable="false"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @dblclick="zoom === 1 ? zoomIn() : resetZoom()"
      />

      <!-- Video (native controls + zoom/pan via transform) -->
      <video
        v-else-if="isVideo(activeType)"
        :src="displayUrl"
        controls
        autoplay
        preload="metadata"
        class="max-w-full max-h-[calc(100vh-7rem)] rounded-lg shadow-2xl transition-transform duration-100"
        :class="{ 'cursor-grab': zoom > 1, 'cursor-grabbing': dragging }"
        :style="{ transform: `translate(${panX}px, ${panY}px) scale(${zoom})` }"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @dblclick="zoom === 1 ? zoomIn() : resetZoom()"
      >
        Your browser does not support video playback.
      </video>

      <!-- Audio -->
      <div
        v-else-if="isAudio(activeType)"
        class="flex flex-col items-center gap-5 px-6"
      >
        <div
          class="w-28 h-28 rounded-full bg-gradient-to-br from-accent/30 to-accent/10 flex items-center justify-center shadow-lg"
        >
          <svg
            viewBox="0 0 24 24"
            class="w-12 h-12 text-accent"
            fill="currentColor"
          >
            <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
          </svg>
        </div>
        <p
          class="text-sm text-white/90 font-medium text-center max-w-md truncate"
        >
          {{ activeName }}
        </p>
        <audio
          :src="displayUrl"
          controls
          autoplay
          preload="metadata"
          class="w-80 max-w-full"
        />
      </div>

      <!-- Document -->
      <div v-else class="flex flex-col items-center gap-4 text-white px-6">
        <div
          class="w-24 h-24 rounded-2xl bg-white/10 flex items-center justify-center"
        >
          <Maximize2 :size="36" class="text-white/60" />
        </div>
        <p class="text-sm text-white/80 text-center max-w-md">
          {{ activeName }}
        </p>
        <button
          v-if="isMobile"
          type="button"
          class="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors"
          :disabled="saving"
          @click="saveToPhone"
        >
          <Download :size="16" /> Save to phone
        </button>
        <a
          v-else
          :href="fileUrl"
          :download="activeName"
          class="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors"
        >
          <Download :size="16" /> Download
        </a>
      </div>

      <!-- Footer: caption + position + meta -->
      <div
        class="absolute bottom-0 inset-x-0 z-20 px-4 py-3 bg-gradient-to-t from-black/80 to-transparent"
      >
        <p
          v-if="current?.caption"
          class="text-center text-[13px] text-white/90 italic max-w-2xl mx-auto mb-1.5"
        >
          “{{ current.caption }}”
        </p>
        <div
          class="flex items-center justify-center gap-2 text-[11px] text-white/60"
        >
          <template v-if="single">
            <span>{{ typeLabel }}</span>
            <span>·</span>
            <span>double-click / +− to zoom · Esc to close</span>
          </template>
          <template v-else>
            <span class="font-medium text-white/80"
              >{{ index + 1 }} / {{ items.length }}</span
            >
            <span>·</span>
            <span>{{ typeLabel }}</span>
            <span>·</span>
            <span>{{ formatFileSize(current!.file_size) }}</span>
            <span v-if="items.length > 1" class="hidden sm:inline">·</span>
            <span v-if="items.length > 1" class="hidden sm:inline"
              >← → to navigate · Esc to close</span
            >
          </template>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.4rem;
  border-radius: 0.5rem;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  cursor: pointer;
  transition: background 0.15s;
}
.toolbar-btn:hover {
  background: rgba(255, 255, 255, 0.22);
}

.nav-btn {
  position: absolute;
  padding: 0.6rem;
  border-radius: 9999px;
  z-index: 10;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  cursor: pointer;
  transition: background 0.15s;
}
.nav-btn:hover {
  background: rgba(255, 255, 255, 0.25);
}
</style>
