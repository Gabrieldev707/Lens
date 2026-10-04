import { create } from 'zustand'
import { ApiRequestError } from '../lib/api'
import { emitVoice } from '../lib/voice-events'
import { voiceApi } from '../lib/voice-api'
import { RecorderError, VoiceRecorder } from '../features/voice/recorder'
import { speechPlayer } from '../features/voice/speech'
import { useCompanionStore } from './companion'
import { player } from './player'
import { quizAwaitingAnswer, useQuizStore } from './quiz'
import { useUiStore } from './ui'
import { useSessionStore } from './session'
import { settings } from './settings'
import { track } from '../lib/telemetry'

/**
 * Voice interaction (spec §6): tap → record → tap → transcribe → message. The phases feed
 * the companion presence (orb states §4.3: listening, transcribing).
 */
export type VoicePhase = 'idle' | 'starting' | 'recording' | 'transcribing'

interface VoiceState {
  phase: VoicePhase
  error: string | null
  /** Offer to resume playback after the answer (spec §6.3 default). */
  resumeOffer: boolean
  /** A recording whose transcription failed, kept in memory only for a retry (§65). */
  failedRecording: Blob | null
  /** The microphone cannot be used (denied, missing, unsupported): the orb shows "muted" (§4.3). */
  micBlocked: boolean
  toggle: () => Promise<void>
  start: () => Promise<void>
  stop: () => Promise<void>
  cancel: () => void
  retry: () => Promise<void>
  discardFailed: () => void
  resumeVideo: () => void
  dismissResume: () => void
  afterAnswer: () => Promise<void>
}

const MIN_RECORDING_MS = 500
const MAX_RECORDING_MS = 120_000

const recorder = new VoiceRecorder()
let autoStop: ReturnType<typeof setTimeout> | null = null
/** Timestamp frozen when recording started (spec §6.3). */
let frozenPositionMs = 0
let wasPlaying = false
let generation = 0
let transcription: AbortController | null = null
const TRANSCRIPTION_TIMEOUT_MS = 60_000

export const useVoiceStore = create<VoiceState>((set, get) => {
  const transcribeAndSend = async (blob: Blob) => {
    const token = generation
    transcription?.abort()
    const controller = new AbortController()
    transcription = controller
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, TRANSCRIPTION_TIMEOUT_MS)
    set({ phase: 'transcribing', error: null })
    emitVoice('voice.recording_stopped')
    let text: string
    const stoppedAt = performance.now()
    try {
      const session = useSessionStore.getState().session
      const result = await voiceApi.transcribe(blob, { ...(session ? { sessionId: session.id } : {}), positionMs: frozenPositionMs }, controller.signal)
      if (token !== generation) return
      text = result.text
      // Spec §32.1 "final-transcript latency": stop tap → text back.
      track('voice.transcript_roundtrip', { durationMs: performance.now() - stoppedAt, ...(session ? { sessionId: session.id } : {}) })
      set({ failedRecording: null })
    } catch (error) {
      if (token !== generation) return
      track('voice.transcription_failed')
      set({
        phase: 'idle',
        failedRecording: blob,
        error: timedOut ? 'A transcrição demorou demais. Tente novamente ou grave uma nova mensagem.' : error instanceof ApiRequestError ? error.message : 'A transcrição falhou. Tente de novo.',
      })
      return
    } finally {
      clearTimeout(timeout)
      if (transcription === controller) transcription = null
    }
    set({ phase: 'idle' })

    // A quiz waiting for an answer takes the spoken reply (spec §52 step 23).
    if (quizAwaitingAnswer()) {
      await useQuizStore.getState().answerByVoice(text)
      return
    }

    // The transcript is always editable. Only the explicit Send action can submit it.
    useUiStore.getState().setCompanionTab('companion')
    useCompanionStore.getState().setDraft(text, { voicePositionMs: frozenPositionMs })
  }

  const afterAnswer = async () => {
    if (!wasPlaying) return
    wasPlaying = false
    await speechPlayer.whenIdle()
    const policy = settings().voice.resumeAfterAnswer
    if (policy === 'auto') player()?.play()
    else if (policy === 'offer') set({ resumeOffer: true })
  }

  return {
    phase: 'idle',
    error: null,
    resumeOffer: false,
    failedRecording: null,
    micBlocked: false,
    toggle: async () => {
      const { phase } = get()
      if (phase === 'recording') await get().stop()
      else if (phase === 'idle') await get().start()
    },
    start: async () => {
      if (get().phase !== 'idle') return
      const token = ++generation
      transcription?.abort()
      transcription = null
      set({ phase: 'starting', error: null, resumeOffer: false, failedRecording: null })
      const tappedAt = performance.now()
      const voice = settings().voice
      if (voice.interruptTtsOnRecord) speechPlayer.stop()
      const controller = player()
      frozenPositionMs = controller?.getPositionMs() ?? 0
      const status = controller?.getSnapshot().status
      wasPlaying = status === 'playing' || status === 'buffering'
      if (voice.videoWhileRecording === 'pause' && wasPlaying) controller?.pause()
      if (voice.videoWhileRecording === 'keep_playing') wasPlaying = false
      try {
        await recorder.start(voice.inputDeviceId)
      } catch (error) {
        if (token !== generation) return
        if (wasPlaying) controller?.play()
        wasPlaying = false
        const blocked = error instanceof RecorderError && error.code !== 'failed'
        set({ phase: 'idle', micBlocked: blocked, error: error instanceof RecorderError ? error.message : 'Não foi possível gravar.' })
        return
      }
      if (token !== generation) return
      // Spec §32.1 "voice-start latency": tap → microphone live.
      track('voice.start_latency', { durationMs: performance.now() - tappedAt })
      set({ phase: 'recording', micBlocked: false })
      emitVoice('voice.recording_started')
      autoStop = setTimeout(() => void get().stop(), MAX_RECORDING_MS)
    },
    stop: async () => {
      if (get().phase !== 'recording') return
      const token = generation
      set({ phase: 'transcribing' })
      if (autoStop) clearTimeout(autoStop)
      let recording
      try {
        recording = await recorder.stop()
      } catch {
        if (token !== generation) return
        recorder.cancel()
        if (wasPlaying) player()?.play()
        wasPlaying = false
        set({ phase: 'idle', error: 'A gravação foi interrompida. Tente de novo.' })
        return
      }
      if (token !== generation) return
      if (recording.durationMs < MIN_RECORDING_MS || recording.blob.size < 1_000) {
        set({ phase: 'idle', error: 'Gravação curta demais. Toque para gravar e toque de novo quando terminar de falar.' })
        if (wasPlaying) player()?.play()
        wasPlaying = false
        return
      }
      await transcribeAndSend(recording.blob)
    },
    cancel: () => {
      generation++
      transcription?.abort()
      transcription = null
      if (autoStop) clearTimeout(autoStop)
      recorder.cancel()
      if (wasPlaying) player()?.play()
      wasPlaying = false
      set({ phase: 'idle', failedRecording: null, error: null })
    },
    retry: async () => {
      const blob = get().failedRecording
      if (blob && get().phase === 'idle') await transcribeAndSend(blob)
    },
    discardFailed: () => {
      if (get().phase === 'transcribing') get().cancel()
      else set({ failedRecording: null, error: null })
    },
    resumeVideo: () => {
      set({ resumeOffer: false })
      player()?.play()
    },
    dismissResume: () => set({ resumeOffer: false }),
    afterAnswer,
  }
})
