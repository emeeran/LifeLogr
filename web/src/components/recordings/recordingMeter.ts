/**
 * Cosmetic amplitude meter for FloatingRecorder.
 *
 * Capture stays in the BACKEND (PortAudio → Ogg/Vorbis). This only opens a
 * *metering-only* mic stream to drive a live waveform so the user sees the mic
 * is hot. On some Linux/PulseAudio setups the backend holding the mic blocks a
 * second getUserMedia open in the browser — in that case we fall back to a
 * faux animated waveform so there's still clear recording feedback.
 */
function renderBars(ctx: CanvasRenderingContext2D, values: number[], max: number) {
  const { width: w, height: h } = ctx.canvas
  ctx.clearRect(0, 0, w, h)
  const n = values.length
  const gap = 1
  const bw = (w - gap * (n - 1)) / n
  for (let i = 0; i < n; i++) {
    const v = Math.max(0.04, Math.min(1, values[i] / max))
    const bh = Math.max(2, v * h)
    ctx.fillStyle = '#EF4444'
    ctx.globalAlpha = 0.45 + 0.55 * v
    ctx.fillRect(i * (bw + gap), (h - bh) / 2, bw, bh)
  }
  ctx.globalAlpha = 1
}

/** Draw until the returned function is called; it also releases the mic. */
export function startMeter(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return () => {}

  let stopped = false
  let raf = 0
  let stream: MediaStream | null = null
  let audio: AudioContext | null = null

  function animate(frame: () => void) {
    raf = requestAnimationFrame(() => animate(frame))
    frame()
  }
  function release() {
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
    audio?.close().catch(() => {})
    audio = null
  }

  async function run() {
    // Try a metering-only mic stream for real levels.
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (stopped) return release()
      audio = new AudioContext()
      const analyser = audio.createAnalyser()
      analyser.fftSize = 64
      audio.createMediaStreamSource(stream).connect(analyser)
      const data = new Uint8Array(analyser.frequencyBinCount)
      animate(() => {
        analyser.getByteFrequencyData(data)
        renderBars(ctx!, Array.from(data), 255)
      })
      return
    } catch {
      // Mic busy/denied (expected on some Linux setups while the backend records).
      release()
    }
    if (stopped) return
    // Faux fallback — smooth pseudo-random bars driven by phase, not silence.
    let phase = 0
    animate(() => {
      phase += 0.16
      const bars = Array.from(
        { length: 16 },
        (_, i) =>
          110 +
          90 *
            Math.abs(Math.sin(phase + i * 0.55)) *
            (0.55 + 0.45 * Math.sin(phase * 0.35 + i)),
      )
      renderBars(ctx!, bars, 255)
    })
  }
  void run()

  return () => {
    stopped = true
    cancelAnimationFrame(raf)
    release()
  }
}
