<script setup lang="ts">
/**
 * VideoThumb — thumbnail for a video attachment tile.
 *
 * The tile is a poster <img> (the backend's cached WebP frame): no media
 * element, so no decoder is pulled into the page process. Only when there is
 * no poster (ffmpeg missing on the backend, an older backend, or the phone,
 * where /thumb serves the video file itself) does a muted
 * `<video preload="metadata">` decode a frame inside the renderer instead —
 * the behaviour that once pushed WebKitWebProcess into the gigabytes when a
 * timeline of these decoded at once. That element is mounted only while the
 * tile is near the viewport (IntersectionObserver via @vueuse/core — the
 * first screenful fires immediately, everything else waits for scroll) and
 * unmounted again once the tile leaves. Until a frame is painted the poster /
 * video layer is transparent, and a static icon placeholder matching the
 * tile's icon styling shows through it.
 */
import { ref } from 'vue'
import { useIntersectionObserver } from '@vueuse/core'
import { Film } from 'lucide-vue-next'
import { isMobile } from '../../utils/runtime'

const props = defineProps<{ src: string; posterSrc: string }>()

// Sits on the wrapper, which never unmounts: the poster and the <video> swap
// inside it, and the observation has to survive those v-if switches.
const root = ref<HTMLElement | null>(null)
const visible = ref(false)
// The phone's media:// protocol has no poster route (/thumb/{id} serves the
// video itself), so an <img> there would only pull the whole file into the
// page to fail decoding it. Start on the <video> path instead.
const posterFailed = ref(isMobile)

// Two-way on purpose: as a one-way upgrade, every tile that ever came near
// the viewport kept its <video> (and decoder) alive for the page's lifetime.
useIntersectionObserver(
  root,
  ([entry]) => {
    visible.value = !!entry?.isIntersecting
  },
  { rootMargin: '300px' },
)
</script>

<template>
  <div
    ref="root"
    class="relative w-full h-full flex items-center justify-center bg-surface-hover text-text-muted"
  >
    <Film :size="20" class="text-accent/60" />
    <!-- Decorative tile inside a clickable parent: alt="" and no controls. -->
    <img
      v-if="!posterFailed"
      :src="props.posterSrc"
      alt=""
      loading="lazy"
      decoding="async"
      class="absolute inset-0 w-full h-full object-cover"
      @error="posterFailed = true"
    />
    <video
      v-else-if="visible"
      :src="props.src"
      muted
      preload="metadata"
      class="absolute inset-0 w-full h-full object-cover"
      @loadeddata="
        (e) =>
          ((e.target as HTMLVideoElement).currentTime = Math.min(
            0.1,
            (e.target as HTMLVideoElement).duration || 0,
          ))
      "
    />
  </div>
</template>
