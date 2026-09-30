import { track } from '../../lib/telemetry'
import { voiceApi } from '../../lib/voice-api'

/**
 * Turns streamed answer text into speakable sentences as they complete, so the first
 * audio starts after the first sentence instead of the whole answer (spec §32.4 "stream TTS").
 */
export class SentenceSplitter {
  private buffer = ''

  push(delta: string): string[] {
    this.buffer += delta
    const sentences: string[] = []
    const boundary = /[.!?…](?=\s)/g
    let match: RegExpExecArray | null
    let consumed = 0
    while ((match = boundary.exec(this.buffer)) !== null) {
      const candidate = this.buffer.slice(consumed, match.index + 1)
      // Avoid tiny fragments ("Sr.", "1.") — wait for a fuller sentence.
      if (candidate.trim().length < 24) continue
      sentences.push(candidate)
      consumed = match.index + 1
    }
    this.buffer = this.buffer.slice(consumed)
    return sentences.map(toSpeakable).filter((s) => s !== '')
  }

  flush(): string[] {
    const rest = toSpeakable(this.buffer)
    this.buffer = ''
    return rest ? [rest] : []
  }
}

/** Removes what should not be read aloud: markdown marks, list bullets, bracket syntax. */
export function toSpeakable(text: string): string {
  return text
    // The same timestamp grammar as the chips (m:ss, mm:ss, mmm:ss, h:mm:ss, and ranges).
    .replace(/\[((?:\d{1,2}:)?\d{1,3}:\d{2})\s*[–—-]\s*((?:\d{1,2}:)?\d{1,3}:\d{2})\]/g, '$1 a $2')
    .replace(/\[((?:\d{1,2}:)?\d{1,3}:\d{2})\]/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

type SpeakingListener = (speaking: boolean) => void

/**
 * Plays sentences in order while prefetching the next ones. `stop()` interrupts at once
 * (spec §49 "interrupt TTS when user records").
 */
export class SpeechPlayer {
  private queue: { promise: Promise<Blob>; controller: AbortController }[] = []
  private audio: HTMLAudioElement | null = null
  private playing = false
  private readonly listeners = new Set<SpeakingListener>()
  private idleResolvers: (() => void)[] = []
  private context: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private samples: Float32Array<ArrayBuffer> | null = null
  /** When the first sentence of the current reply was requested (time-to-first-audio, §32.1). */
  private firstRequestedAt: number | null = null

  enqueue(text: string): void {
    const controller = new AbortController()
    if (!this.playing && this.queue.length === 0) this.firstRequestedAt = performance.now()
    this.queue.push({ promise: voiceApi.speech(text, controller.signal), controller })
    if (!this.playing) void this.playNext()
  }

  /** Output amplitude 0..1 of the voice being played (drives the orb's speaking pulse, §31.2). */
  level(): number {
    if (!this.analyser || !this.samples || !this.playing) return 0
    this.analyser.getFloatTimeDomainData(this.samples)
    let sum = 0
    for (const sample of this.samples) sum += sample * sample
    return Math.min(1, Math.sqrt(sum / this.samples.length) * 5)
  }

  private attachAnalyser(audio: HTMLAudioElement) {
    try {
      this.context ??= new AudioContext()
      void this.context.resume().catch(() => undefined)
      if (!this.analyser) {
        this.analyser = this.context.createAnalyser()
        this.analyser.fftSize = 512
        this.analyser.connect(this.context.destination)
        this.samples = new Float32Array(this.analyser.fftSize)
      }
      this.context.createMediaElementSource(audio).connect(this.analyser)
    } catch {
      // Without Web Audio the voice still plays; only the orb pulse is lost.
    }
  }

  stop(): void {
    for (const item of this.queue) item.controller.abort()
    this.queue = []
    this.audio?.pause()
    this.audio = null
    this.setPlaying(false)
  }

  get speaking(): boolean {
    return this.playing
  }

  /** Resolves when everything queued has been spoken (or stopped). */
  whenIdle(): Promise<void> {
    if (!this.playing && this.queue.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.idleResolvers.push(resolve))
  }

  onSpeaking(listener: SpeakingListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private async playNext(): Promise<void> {
    const next = this.queue.shift()
    if (!next) {
      this.setPlaying(false)
      return
    }
    this.setPlaying(true)
    try {
      const blob = await next.promise
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      this.audio = audio
      this.attachAnalyser(audio)
      audio.onplaying = () => {
        if (this.firstRequestedAt !== null) {
          track('voice.first_audio', { durationMs: performance.now() - this.firstRequestedAt })
          this.firstRequestedAt = null
        }
      }
      await new Promise<void>((resolve) => {
        audio.onended = () => resolve()
        audio.onerror = () => resolve()
        audio.onpause = () => {
          if (this.audio !== audio) resolve()
        }
        audio.play().catch(() => resolve())
      })
      URL.revokeObjectURL(url)
    } catch {
      // A failed sentence is skipped; the text answer is always on screen.
    }
    if (this.playing) await this.playNext()
  }

  private setPlaying(playing: boolean) {
    if (this.playing === playing) return
    this.playing = playing
    for (const listener of this.listeners) listener(playing)
    if (!playing) {
      for (const resolve of this.idleResolvers.splice(0)) resolve()
    }
  }
}

export const speechPlayer = new SpeechPlayer()
