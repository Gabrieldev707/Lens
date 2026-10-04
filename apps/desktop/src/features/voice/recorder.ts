/**
 * Tap-to-record microphone capture (spec §6.1: no hold-to-talk). Picks a container the
 * webview can encode (WebView2: webm/opus, WKWebView: mp4/aac); both are accepted by the
 * transcriber. Audio stays in memory only (spec §54).
 */

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']

export function pickMimeType(isSupported: (type: string) => boolean = (t) => MediaRecorder.isTypeSupported(t)): string | null {
  return MIME_CANDIDATES.find((type) => isSupported(type)) ?? null
}

export type RecorderErrorCode = 'permission_denied' | 'no_microphone' | 'unsupported' | 'failed'

export class RecorderError extends Error {
  constructor(
    readonly code: RecorderErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RecorderError'
  }
}

export interface Recording {
  blob: Blob
  durationMs: number
  mimeType: string
}

/** Input level 0..1, published outside React (like the player clock) for the meter/orb. */
const levelListeners = new Set<(level: number) => void>()
let currentLevel = 0
export const voiceLevel = {
  subscribe(listener: (level: number) => void): () => void {
    levelListeners.add(listener)
    return () => levelListeners.delete(listener)
  },
  /** Latest level, for render loops that pull instead of subscribing (the orb). */
  current: (): number => currentLevel,
}
function publishLevel(level: number) {
  currentLevel = level
  for (const listener of levelListeners) listener(level)
}

export class VoiceRecorder {
  private stream: MediaStream | null = null
  private recorder: MediaRecorder | null = null
  private chunks: Blob[] = []
  private startedAt = 0
  private audioContext: AudioContext | null = null
  private frame: number | null = null
  private generation = 0
  private source: MediaStreamAudioSourceNode | null = null
  private analyser: AnalyserNode | null = null
  private pendingStop: ((error: Error) => void) | null = null
  private stopTimer: ReturnType<typeof setTimeout> | null = null
  private meterClosed: Promise<void> = Promise.resolve()

  async start(deviceId: string | null): Promise<void> {
    this.cancel()
    const token = ++this.generation
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new RecorderError('unsupported', 'Este ambiente não permite gravar áudio.')
    }
    const mimeType = pickMimeType()
    if (!mimeType) throw new RecorderError('unsupported', 'Nenhum formato de gravação suportado.')
    // Rapid retries must not create a new context while the previous meter closes.
    await this.meterClosed
    if (token !== this.generation) return
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      if (token !== this.generation) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      this.stream = stream
    } catch (error) {
      const name = (error as DOMException).name
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        throw new RecorderError('permission_denied', 'O LENS não tem permissão para usar o microfone.')
      }
      if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        throw new RecorderError('no_microphone', 'Nenhum microfone encontrado.')
      }
      throw new RecorderError('failed', 'Não foi possível acessar o microfone.')
    }
    this.chunks = []
    try {
      this.recorder = new MediaRecorder(this.stream, { mimeType, audioBitsPerSecond: 64_000 })
    } catch {
      this.release()
      throw new RecorderError('failed', 'Não foi possível iniciar a gravação. Tente outro dispositivo.')
    }
    this.recorder.ondataavailable = (event) => {
      if (token === this.generation && event.data.size > 0) this.chunks.push(event.data)
    }
    try {
      this.recorder.start(250)
    } catch {
      this.release()
      throw new RecorderError('failed', 'Não foi possível iniciar a gravação. Tente outro dispositivo.')
    }
    this.startedAt = performance.now()
    this.startMeter(this.stream)
  }

  /** Stops and returns the recording (spec §6.1 step 4: tap stop/send). */
  stop(): Promise<Recording> {
    const recorder = this.recorder
    if (!recorder) return Promise.reject(new RecorderError('failed', 'Nada está sendo gravado.'))
    if (this.pendingStop) return Promise.reject(new RecorderError('failed', 'A gravação já está sendo encerrada.'))
    return new Promise((resolve, reject) => {
      this.pendingStop = reject
      this.stopTimer = setTimeout(() => {
        this.cancel()
      }, 8_000)
      recorder.onerror = () => {
        this.pendingStop?.(new RecorderError('failed', 'A gravação foi interrompida.'))
        this.release()
      }
      recorder.onstop = () => {
        const recording = {
          blob: new Blob(this.chunks, { type: recorder.mimeType }),
          durationMs: performance.now() - this.startedAt,
          mimeType: recorder.mimeType,
        }
        this.release()
        resolve(recording)
      }
      try {
        recorder.stop()
      } catch {
        this.pendingStop?.(new RecorderError('failed', 'Não foi possível encerrar a gravação.'))
        this.release()
      }
    })
  }

  cancel(): void {
    this.generation++
    this.pendingStop?.(new RecorderError('failed', 'Gravação cancelada.'))
    try {
      if (this.recorder && this.recorder.state !== 'inactive') {
        this.recorder.onstop = null
        this.recorder.stop()
      }
    } catch {
      // Device removal may make stop throw. Cancellation still releases all resources.
    } finally {
      this.release()
    }
  }

  get elapsedMs(): number {
    return this.recorder ? performance.now() - this.startedAt : 0
  }

  private startMeter(stream: MediaStream) {
    try {
      this.audioContext = new AudioContext()
      const analyser = this.audioContext.createAnalyser()
      this.analyser = analyser
      analyser.fftSize = 512
      this.source = this.audioContext.createMediaStreamSource(stream)
      this.source.connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      const tick = () => {
        analyser.getFloatTimeDomainData(samples)
        let sum = 0
        for (const sample of samples) sum += sample * sample
        publishLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4))
        this.frame = requestAnimationFrame(tick)
      }
      tick()
    } catch {
      // The meter is feedback only; recording works without it.
    }
  }

  private release() {
    if (this.stopTimer !== null) clearTimeout(this.stopTimer)
    this.stopTimer = null
    this.pendingStop = null
    if (this.recorder) {
      this.recorder.ondataavailable = null
      this.recorder.onstop = null
      this.recorder.onerror = null
    }
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    this.source?.disconnect()
    this.analyser?.disconnect()
    this.source = null
    this.analyser = null
    if (this.audioContext) this.meterClosed = this.audioContext.close().catch(() => undefined)
    this.audioContext = null
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    this.stream = null
    this.recorder = null
    this.chunks = []
    publishLevel(0)
  }
}
