import { emit } from '../../lib/events'
import { playerClock } from './clock'
import { loadYouTubeIframeApi } from './youtube-api'

export type PlayerStatus = 'loading' | 'ready' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error'

export interface PlayerSnapshot {
  status: PlayerStatus
  durationMs: number
  playbackRate: number
  error: string | null
}

/** YT.PlayerState values, inlined so this module does not need the global at import time. */
const STATE = { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 } as const

const POLL_MS = 250
/** A jump larger than this beyond expected drift is treated as a seek. */
const SEEK_THRESHOLD_MS = 1500

const ERROR_MESSAGES: Record<number, string> = {
  2: 'O endereço do vídeo é inválido.',
  5: 'O player não conseguiu reproduzir este vídeo.',
  100: 'Este vídeo foi removido ou é privado.',
  101: 'O dono do vídeo não permite reprodução incorporada.',
  150: 'O dono do vídeo não permite reprodução incorporada.',
  153: 'O YouTube recusou o player (referrer ausente). Veja ADR-002.',
}

/**
 * Wraps one YouTube IFrame player (spec §38): ready, play, pause, seek, current time,
 * playback rate and ended. Owns the polling loop and publishes `video.*` events.
 */
export class PlayerController {
  private player: YT.Player | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private lastSample: { positionMs: number; at: number } | null = null
  private destroyed = false
  /** Where the video should open; the embed's `start` only takes whole seconds. */
  private startMs = 0
  private snapshot: PlayerSnapshot = { status: 'loading', durationMs: 0, playbackRate: 1, error: null }

  readonly sourceId: string

  constructor(
    sourceId: string,
    private readonly onChange: (snapshot: PlayerSnapshot) => void,
  ) {
    this.sourceId = sourceId
  }

  /**
   * Builds the iframe ourselves so `referrerpolicy` is present on the very first
   * request (YouTube rejects embeds without a referrer: error 153, ADR-002).
   */
  async mount(host: HTMLElement, startMs: number): Promise<void> {
    const iframe = document.createElement('iframe')
    const params = new URLSearchParams({
      enablejsapi: '1',
      origin: window.location.origin,
      playsinline: '1',
      rel: '0',
      iv_load_policy: '3',
      // LENS draws its own quiet controls over the video (spec §5.2); YouTube's stay hidden.
      controls: '0',
      disablekb: '1',
      fs: '0',
      start: String(Math.floor(startMs / 1000)),
    })
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(this.sourceId)}?${params.toString()}`
    iframe.referrerPolicy = 'strict-origin-when-cross-origin'
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'
    iframe.allowFullscreen = true
    iframe.title = 'Vídeo'
    iframe.className = 'h-full w-full border-0'
    host.replaceChildren(iframe)
    this.startMs = startMs
    playerClock.set(startMs)

    let yt: typeof YT
    try {
      yt = await loadYouTubeIframeApi()
    } catch (error) {
      this.update({ status: 'error', error: (error as Error).message })
      return
    }
    if (this.destroyed) return

    this.player = new yt.Player(iframe, {
      events: {
        onReady: () => this.handleReady(),
        onStateChange: (event) => this.handleState(event.data),
        onPlaybackRateChange: (event) => {
          this.update({ playbackRate: event.data })
          emit({ type: 'video.rate_changed', rate: event.data })
        },
        onError: (event) => {
          const message = ERROR_MESSAGES[event.data] ?? `Erro do player do YouTube (${event.data}).`
          this.update({ status: 'error', error: message })
          emit({ type: 'video.error', message })
        },
      },
    })
  }

  destroy(): void {
    this.destroyed = true
    this.stopPolling()
    try {
      this.player?.destroy()
    } catch {
      // The iframe may already be gone.
    }
    this.player = null
  }

  getSnapshot(): PlayerSnapshot {
    return this.snapshot
  }

  /** Live position straight from the player (used when freezing the timestamp, §6.3). */
  getPositionMs(): number {
    const seconds = this.player?.getCurrentTime?.()
    return typeof seconds === 'number' ? Math.round(seconds * 1000) : playerClock.get()
  }

  play(): void {
    this.player?.playVideo()
  }

  pause(): void {
    this.player?.pauseVideo()
    this.sample()
  }

  togglePlay(): void {
    if (this.snapshot.status === 'playing' || this.snapshot.status === 'buffering') this.pause()
    else this.play()
  }

  seekTo(ms: number): void {
    if (!this.player) return
    const target = Math.max(0, this.snapshot.durationMs > 0 ? Math.min(ms, this.snapshot.durationMs - 250) : ms)
    const from = this.getPositionMs()
    this.player.seekTo(target / 1000, true)
    this.lastSample = { positionMs: target, at: performance.now() }
    playerClock.set(target)
    emit({ type: 'video.seeked', fromMs: from, toMs: target })
  }

  seekBy(deltaMs: number): void {
    this.seekTo(this.getPositionMs() + deltaMs)
  }

  setPlaybackRate(rate: number): void {
    this.player?.setPlaybackRate(rate)
  }

  /** Volume 0–100, as the YouTube player reports it. */
  getVolume(): number {
    return this.player?.getVolume?.() ?? 100
  }

  setVolume(volume: number): void {
    const value = Math.max(0, Math.min(100, Math.round(volume)))
    this.player?.setVolume(value)
    if (value > 0) this.player?.unMute()
  }

  isMuted(): boolean {
    return this.player?.isMuted?.() ?? false
  }

  setMuted(muted: boolean): void {
    if (muted) this.player?.mute()
    else this.player?.unMute()
  }

  /** Shows or hides YouTube's captions (the `captions` module of the IFrame API). */
  setCaptions(on: boolean): void {
    const yt = this.player as (YT.Player & { loadModule?: (name: string) => void; unloadModule?: (name: string) => void }) | null
    if (on) yt?.loadModule?.('captions')
    else yt?.unloadModule?.('captions')
  }

  private handleReady(): void {
    const durationMs = Math.round((this.player?.getDuration() ?? 0) * 1000)
    // Resume at the exact saved point (Etapa 2: it came back 0.5 s early). Cueing keeps the
    // video paused; seekTo on an unstarted video would start playback. The duration is read
    // first: right after a cue the player may report 0 until playback starts.
    if (this.startMs % 1000 !== 0) this.player?.cueVideoById({ videoId: this.sourceId, startSeconds: this.startMs / 1000 })
    this.update({ status: 'ready', durationMs, playbackRate: this.player?.getPlaybackRate() ?? 1 })
    emit({ type: 'video.loaded', sourceId: this.sourceId, durationMs })
  }

  private handleState(state: number): void {
    switch (state) {
      case STATE.PLAYING: {
        const durationMs = Math.round((this.player?.getDuration() ?? 0) * 1000)
        this.update({ status: 'playing', ...(durationMs > 0 ? { durationMs } : {}) })
        this.startPolling()
        emit({ type: 'video.played', positionMs: this.getPositionMs() })
        break
      }
      case STATE.PAUSED:
        this.stopPolling()
        this.sample()
        this.update({ status: 'paused' })
        emit({ type: 'video.paused', positionMs: playerClock.get() })
        break
      case STATE.BUFFERING:
        this.update({ status: 'buffering' })
        break
      case STATE.ENDED:
        this.stopPolling()
        this.sample()
        this.update({ status: 'ended' })
        emit({ type: 'video.completed', positionMs: playerClock.get() })
        break
      default:
        break
    }
  }

  private startPolling(): void {
    if (this.pollTimer) return
    this.lastSample = null
    this.pollTimer = setInterval(() => this.sample(), POLL_MS)
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  /** Reads the position and detects user seeks made with YouTube's own controls. */
  private sample(): void {
    if (!this.player) return
    const positionMs = this.getPositionMs()
    const now = performance.now()
    const previous = this.lastSample
    if (previous && this.snapshot.status === 'playing') {
      const expected = previous.positionMs + (now - previous.at) * this.snapshot.playbackRate
      if (Math.abs(positionMs - expected) > SEEK_THRESHOLD_MS) {
        emit({ type: 'video.seeked', fromMs: previous.positionMs, toMs: positionMs })
      }
    }
    this.lastSample = { positionMs, at: now }
    playerClock.set(positionMs)
  }

  private update(patch: Partial<PlayerSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    this.onChange(this.snapshot)
  }
}
