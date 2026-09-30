import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RecorderModule from '../features/voice/recorder'

const recorderMock = vi.hoisted(() => ({
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => ({ blob: new Blob([new Uint8Array(4_000)], { type: 'audio/webm' }), durationMs: 2_000, mimeType: 'audio/webm' })),
  cancel: vi.fn(),
}))
const transcribe = vi.hoisted(() => vi.fn(async () => ({ text: 'o que ele quis dizer com isso?', durationMs: 300 })))

vi.mock('../features/voice/recorder', async (importOriginal) => {
  const original = await importOriginal<typeof RecorderModule>()
  return {
    ...original,
    VoiceRecorder: class {
      start = recorderMock.start
      stop = recorderMock.stop
      cancel = recorderMock.cancel
    },
  }
})
vi.mock('../lib/voice-api', () => ({ voiceApi: { transcribe, speech: vi.fn() } }))

const { useVoiceStore } = await import('./voice')
const { useCompanionStore } = await import('./companion')
const { usePlayerStore } = await import('./player')
const { useSettingsStore } = await import('./settings')
const { DEFAULT_SETTINGS, applySettingsPatch } = await import('@lens/schemas')

function fakePlayer(status: 'playing' | 'paused', positionMs: number) {
  const controller = {
    status,
    getPositionMs: () => positionMs,
    getSnapshot: () => ({ status: controller.status }),
    pause: vi.fn(() => (controller.status = 'paused')),
    play: vi.fn(() => (controller.status = 'playing')),
    seekBy: vi.fn(),
  }
  usePlayerStore.setState({ controller: controller as never })
  return controller
}

const send = vi.fn(async () => 'sent' as const)

beforeEach(() => {
  vi.clearAllMocks()
  useVoiceStore.setState({ phase: 'idle', error: null, resumeOffer: false, failedRecording: null })
  useCompanionStore.setState({ send: send as never, draft: '' })
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS })
})

describe('voice flow (spec §6)', () => {
  it('tap → record → tap → transcribe into an editable draft without sending', async () => {
    const player = fakePlayer('playing', 2_598_000)
    await useVoiceStore.getState().start()
    expect(player.pause).toHaveBeenCalledOnce()
    expect(useVoiceStore.getState().phase).toBe('recording')

    await useVoiceStore.getState().stop()
    expect(transcribe).toHaveBeenCalledWith(expect.any(Blob), { positionMs: 2_598_000 })
    expect(send).not.toHaveBeenCalled()
    expect(useCompanionStore.getState().draft).toBe('o que ele quis dizer com isso?')
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'idle', resumeOffer: false })
    expect(useCompanionStore.getState().draftVoicePositionMs).toBe(2_598_000)
    expect(player.play).not.toHaveBeenCalled()

    await useVoiceStore.getState().afterAnswer()
    expect(useVoiceStore.getState().resumeOffer).toBe(true)
    useVoiceStore.getState().resumeVideo()
    expect(player.play).toHaveBeenCalledOnce()
  })

  it('holds spoken commands for review instead of executing them before Send', async () => {
    const player = fakePlayer('paused', 60_000)
    transcribe.mockResolvedValueOnce({ text: 'Volta 20 segundos.', durationMs: 200 })
    await useVoiceStore.getState().start()
    await useVoiceStore.getState().stop()
    expect(player.seekBy).not.toHaveBeenCalled()
    expect(useCompanionStore.getState().draft).toBe('Volta 20 segundos.')
    expect(send).not.toHaveBeenCalled()
  })

  it('always previews instead of sending', async () => {
    fakePlayer('paused', 0)
    await useVoiceStore.getState().start()
    await useVoiceStore.getState().stop()
    expect(send).not.toHaveBeenCalled()
    expect(useCompanionStore.getState().draft).toBe('o que ele quis dizer com isso?')
  })

  it('offers to resume after the recording when playback was paused', async () => {
    useSettingsStore.setState({ settings: applySettingsPatch(DEFAULT_SETTINGS, { voice: { resumeAfterAnswer: 'auto' } }) })
    const player = fakePlayer('playing', 0)
    await useVoiceStore.getState().start()
    await useVoiceStore.getState().stop()
    expect(player.play).not.toHaveBeenCalled()
    await useVoiceStore.getState().afterAnswer()
    expect(player.play).toHaveBeenCalledOnce()
    expect(useVoiceStore.getState().resumeOffer).toBe(false)
  })

  it('keeps the recording in memory for a retry when transcription fails (§65)', async () => {
    fakePlayer('paused', 0)
    transcribe.mockRejectedValueOnce(new Error('network'))
    await useVoiceStore.getState().start()
    await useVoiceStore.getState().stop()
    expect(useVoiceStore.getState().failedRecording).toBeInstanceOf(Blob)
    expect(useVoiceStore.getState().error).toMatch(/transcrição falhou/)

    await useVoiceStore.getState().retry()
    expect(transcribe).toHaveBeenCalledTimes(2)
    expect(send).not.toHaveBeenCalled()
    expect(useCompanionStore.getState().draft).toBe('o que ele quis dizer com isso?')
    expect(useVoiceStore.getState().failedRecording).toBeNull()
  })

  it('discards accidental taps and restores playback', async () => {
    const player = fakePlayer('playing', 0)
    recorderMock.stop.mockResolvedValueOnce({ blob: new Blob([new Uint8Array(100)]), durationMs: 150, mimeType: 'audio/webm' })
    await useVoiceStore.getState().start()
    await useVoiceStore.getState().stop()
    expect(transcribe).not.toHaveBeenCalled()
    expect(player.play).toHaveBeenCalledOnce()
    expect(useVoiceStore.getState().error).toMatch(/curta demais/)
  })

  it('does not pause the video when set to keep playing', async () => {
    useSettingsStore.setState({ settings: applySettingsPatch(DEFAULT_SETTINGS, { voice: { videoWhileRecording: 'keep_playing' } }) })
    const player = fakePlayer('playing', 0)
    await useVoiceStore.getState().start()
    expect(player.pause).not.toHaveBeenCalled()
    await useVoiceStore.getState().stop()
    expect(useVoiceStore.getState().resumeOffer).toBe(false)
  })
})

describe('voice during a quiz (spec §52 step 23)', () => {
  it('routes the spoken answer to the quiz instead of the companion', async () => {
    const { useQuizStore } = await import('./quiz')
    const answerByVoice = vi.fn(async () => undefined)
    useQuizStore.setState({
      phase: 'answering',
      index: 0,
      quiz: { questions: [{ attempt: null }] } as never,
      answerByVoice: answerByVoice as never,
    })
    fakePlayer('paused', 0)
    transcribe.mockResolvedValueOnce({ text: 'letra b', durationMs: 100 })
    await useVoiceStore.getState().start()
    await useVoiceStore.getState().stop()
    expect(answerByVoice).toHaveBeenCalledWith('letra b')
    expect(send).not.toHaveBeenCalled()
    useQuizStore.setState({ phase: 'idle', quiz: null })
  })
})
