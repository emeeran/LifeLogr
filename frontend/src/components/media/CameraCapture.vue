<script setup lang="ts">
/**
 * CameraCapture: live webcam preview → snapshot → review → emit a JPEG File.
 *
 * Mounted with `v-if` while open (see composables/useCameraCapture.ts); the
 * camera stream is stopped on unmount so the webcam light goes off as soon as
 * the dialog closes. Phones never mount this: they use the system camera app.
 *
 * Keys: Space/Enter takes the photo (or confirms the review), Esc closes.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Camera, RefreshCw, SwitchCamera, Timer, X, Check, ImageUp, Loader } from 'lucide-vue-next'
import { useModalFocus } from '../../composables/useModalFocus'
import { photoFilename } from '../../composables/useCameraCapture'

const emit = defineEmits<{
  captured: [file: File]
  close: []
  /** The webcam couldn't be used; caller opens a regular image picker. */
  fallback: []
}>()

type Phase = 'starting' | 'live' | 'countdown' | 'review' | 'error'
const phase = ref<Phase>('starting')
const errorText = ref('')
const video = ref<HTMLVideoElement | null>(null)
const devices = ref<MediaDeviceInfo[]>([])
const deviceIndex = ref(0)
const selfTimer = ref(false)
const countdown = ref(0)
const reviewUrl = ref<string | null>(null)
const busy = ref(false)
let stream: MediaStream | null = null
let reviewBlob: Blob | null = null
let countdownTimer: ReturnType<typeof setInterval> | null = null
let unmounted = false

const modal = useModalFocus(() => true, close)
function bindContainer(el: unknown) {
  modal.container.value = (el as HTMLElement | null) ?? null
}

function stopStream() {
  stream?.getTracks().forEach((t) => t.stop())
  stream = null
}

function describeError(e: unknown): string {
  const name = (e as { name?: string })?.name
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Camera access was blocked. Allow camera access for LifeLogr, or choose an existing photo instead.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'No camera was found on this device.'
  if (name === 'NotReadableError' || name === 'AbortError')
    return 'The camera is busy. Close any other app using it and try again.'
  return 'The camera could not be started.'
}

async function start(deviceId?: string) {
  stopStream()
  phase.value = 'starting'
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
    })
    if (unmounted) {
      s.getTracks().forEach((t) => t.stop())
      return
    }
    stream = s
    if (video.value) {
      video.value.srcObject = s
      await video.value.play().catch((e: unknown) => {
        console.warn('[CameraCapture] video.play() failed:', e)
      })
    }
    phase.value = 'live'
    // Labels/ids are only populated once permission was granted.
    if (!devices.value.length) {
      const all = await navigator.mediaDevices.enumerateDevices()
      devices.value = all.filter((d) => d.kind === 'videoinput')
      const current = s.getVideoTracks()[0]?.getSettings().deviceId
      const i = devices.value.findIndex((d) => d.deviceId === current)
      deviceIndex.value = i >= 0 ? i : 0
    }
  } catch (e: unknown) {
    console.warn('[CameraCapture] getUserMedia failed:', e)
    errorText.value = describeError(e)
    phase.value = 'error'
  }
}

function switchCamera() {
  if (devices.value.length < 2) return
  deviceIndex.value = (deviceIndex.value + 1) % devices.value.length
  void start(devices.value[deviceIndex.value].deviceId)
}

const currentLabel = computed(() => devices.value[deviceIndex.value]?.label || '')

function snap() {
  const v = video.value
  if (!v || !v.videoWidth) return
  const canvas = document.createElement('canvas')
  canvas.width = v.videoWidth
  canvas.height = v.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
  busy.value = true
  canvas.toBlob(
    (blob) => {
      busy.value = false
      if (!blob) {
        errorText.value = 'The photo could not be captured.'
        phase.value = 'error'
        return
      }
      reviewBlob = blob
      if (reviewUrl.value) URL.revokeObjectURL(reviewUrl.value)
      reviewUrl.value = URL.createObjectURL(blob)
      phase.value = 'review'
    },
    'image/jpeg',
    0.92,
  )
}

function shoot() {
  if (phase.value !== 'live') return
  if (!selfTimer.value) {
    snap()
    return
  }
  phase.value = 'countdown'
  countdown.value = 3
  countdownTimer = setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0) {
      clearCountdown()
      phase.value = 'live'
      snap()
    }
  }, 1000)
}

function clearCountdown() {
  if (countdownTimer) clearInterval(countdownTimer)
  countdownTimer = null
}

function retake() {
  if (reviewUrl.value) URL.revokeObjectURL(reviewUrl.value)
  reviewUrl.value = null
  reviewBlob = null
  phase.value = stream ? 'live' : 'starting'
  if (!stream) void start(devices.value[deviceIndex.value]?.deviceId)
}

function usePhoto() {
  if (!reviewBlob) return
  const file = new File([reviewBlob], photoFilename(), { type: 'image/jpeg' })
  emit('captured', file)
}

function close() {
  emit('close')
}

function onKeydown(e: KeyboardEvent) {
  const onButton = (e.target as HTMLElement | null)?.tagName === 'BUTTON'
  if ((e.key === ' ' || e.key === 'Enter') && !onButton) {
    e.preventDefault()
    if (phase.value === 'live') shoot()
    else if (phase.value === 'review') usePhoto()
    return
  }
  modal.onKeydown(e)
}

onMounted(() => {
  void start()
})

onUnmounted(() => {
  unmounted = true
  clearCountdown()
  stopStream()
  if (reviewUrl.value) URL.revokeObjectURL(reviewUrl.value)
})
</script>

<template>
  <div
    class="fixed inset-0 z-[300] flex items-center justify-center bg-black/60"
    @click.self="close"
  >
    <div
      :ref="bindContainer"
      role="dialog"
      aria-modal="true"
      aria-label="Take a photo"
      tabindex="-1"
      class="bg-surface border border-border rounded-xl shadow-2xl overflow-hidden w-[min(720px,94vw)] outline-none"
      @keydown="onKeydown"
    >
      <div class="flex items-center justify-between px-3 py-2 border-b border-border">
        <div class="flex items-center gap-2 text-[13px] font-medium text-text-primary">
          <Camera :size="14" class="text-accent" aria-hidden="true" />
          Take a photo
          <span v-if="currentLabel" class="text-[11px] font-normal text-text-muted truncate max-w-[16rem]">
            {{ currentLabel }}
          </span>
        </div>
        <button
          class="p-1 rounded text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer"
          aria-label="Close camera"
          @click="close"
        >
          <X :size="14" />
        </button>
      </div>

      <div class="relative bg-black aspect-video flex items-center justify-center">
        <video
          v-show="phase === 'live' || phase === 'countdown' || phase === 'starting'"
          ref="video"
          class="w-full h-full object-contain"
          autoplay
          muted
          playsinline
          aria-label="Camera preview"
        />
        <img
          v-if="phase === 'review' && reviewUrl"
          :src="reviewUrl"
          alt="Captured photo"
          class="w-full h-full object-contain"
        />
        <div
          v-if="phase === 'starting'"
          class="absolute inset-0 flex items-center justify-center gap-2 text-white/80 text-[12px]"
        >
          <Loader :size="16" class="animate-spin" aria-hidden="true" /> Starting camera…
        </div>
        <div
          v-if="phase === 'countdown'"
          class="absolute inset-0 flex items-center justify-center text-white text-7xl font-semibold drop-shadow-lg"
          aria-live="assertive"
        >
          {{ countdown }}
        </div>
        <div
          v-if="phase === 'error'"
          class="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center"
          role="alert"
        >
          <p class="text-[13px] text-white/90">{{ errorText }}</p>
          <div class="flex gap-2">
            <button
              class="px-3 py-1.5 rounded bg-white/10 text-white text-[12px] hover:bg-white/20 cursor-pointer inline-flex items-center gap-1.5"
              @click="start(devices[deviceIndex]?.deviceId)"
            >
              <RefreshCw :size="12" /> Try again
            </button>
            <button
              class="px-3 py-1.5 rounded bg-accent text-white text-[12px] hover:bg-accent-hover cursor-pointer inline-flex items-center gap-1.5"
              @click="emit('fallback')"
            >
              <ImageUp :size="12" /> Choose a photo
            </button>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-2 px-3 py-2.5 border-t border-border">
        <template v-if="phase === 'review'">
          <button
            class="px-3 py-1.5 rounded text-[12px] text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer inline-flex items-center gap-1.5"
            @click="retake"
          >
            <RefreshCw :size="13" /> Retake
          </button>
          <div class="flex-1" />
          <button
            class="px-4 py-1.5 rounded bg-accent text-white text-[12px] font-medium hover:bg-accent-hover cursor-pointer inline-flex items-center gap-1.5"
            @click="usePhoto"
          >
            <Check :size="13" /> Insert photo
          </button>
        </template>
        <template v-else>
          <button
            class="p-1.5 rounded cursor-pointer transition-colors inline-flex items-center gap-1 text-[11px]"
            :class="selfTimer ? 'bg-accent/20 text-accent' : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover'"
            :aria-pressed="selfTimer"
            title="3-second self-timer"
            @click="selfTimer = !selfTimer"
          >
            <Timer :size="14" /> 3s
          </button>
          <button
            v-if="devices.length > 1"
            class="p-1.5 rounded text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer"
            title="Switch camera"
            aria-label="Switch camera"
            :disabled="phase !== 'live'"
            @click="switchCamera"
          >
            <SwitchCamera :size="14" />
          </button>
          <div class="flex-1" />
          <button
            class="h-10 w-10 rounded-full bg-accent text-white hover:bg-accent-hover cursor-pointer flex items-center justify-center disabled:opacity-50 disabled:cursor-default"
            :disabled="phase !== 'live' || busy"
            aria-label="Take photo"
            title="Take photo (Space)"
            @click="shoot"
          >
            <Camera :size="18" />
          </button>
          <div class="flex-1" />
          <button
            class="px-2 py-1.5 rounded text-[11px] text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer inline-flex items-center gap-1"
            title="Choose an existing photo instead"
            @click="emit('fallback')"
          >
            <ImageUp :size="13" /> From file
          </button>
        </template>
      </div>
    </div>
  </div>
</template>
