/**
 * Read-aloud for an editor body, driving the shared tts store (voice is set in
 * Settings → Features).
 *
 * stripMarkdown is ~8 regex passes over the whole body — computing it per
 * keystroke taxed every keypress. It is only needed to hash/compare against
 * the TTS stream, so a short idle debounce is enough: typing stays free, and
 * the value settles 500ms after the last keystroke.
 */
import { computed, onUnmounted, ref, watch, type Ref } from 'vue'
import { useTtsStore } from '../stores/tts'
import { useToastStore } from '../stores/toast'
import { errorMessage } from '../utils/errorMessage'
import { stripMarkdown } from '../utils/markdownText'

export function useReadAloud(body: Ref<string>) {
  const tts = useTtsStore()
  const toast = useToastStore()
  const ttsText = ref('')
  let timer: ReturnType<typeof setTimeout> | null = null
  watch(
    body,
    (next) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        ttsText.value = stripMarkdown(next)
      }, 500)
    },
    { immediate: true },
  )
  onUnmounted(() => {
    if (timer) clearTimeout(timer)
  })
  // Read-aloud is a single global stream, so "is a text playing" is the honest
  // Stop signal while ttsText lags the buffer by the debounce window.
  const speaking = computed(
    () => (tts.isPlaying && tts.current?.kind === 'text') || tts.isPlayingText(ttsText.value),
  )
  const ttsLoading = computed(() => tts.isLoadingText(ttsText.value))

  async function toggleSpeak() {
    try {
      if (tts.isPlaying && tts.current?.kind === 'text') {
        tts.stop() // the hash may not match mid-type — still just "stop"
        return
      }
      // Fall back to computing now if the debounce hasn't settled yet.
      const text = ttsText.value || stripMarkdown(body.value)
      if (!text) return
      await tts.toggleText(text)
    } catch (e: unknown) {
      toast.error(`Read aloud failed: ${errorMessage(e)}`)
    }
  }

  return { speaking, ttsLoading, toggleSpeak }
}
