import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RecorderModule from '../features/voice/recorder'

const recorderMock = vi.hoisted(() => ({
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => ({ blob: new Blob([new Uint8Array(4_000)], { type: 'audio/webm' }), durationMs: 2_000, mimeType: 'audio/webm' })),
  cancel: vi.fn(),
}))
const transcribe = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<{ text: string; durationMs: number }>>(async () => ({ text: 'o que ele quis dizer com isso?', durationMs: 300 })))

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
vi.mock('../lib/telemetry', () => ({ track: vi.fn() }))

const { useVoiceStore } = await import('./voice')
const { useCompanionStore } = await import('./companion')
const { usePlayerStore } = await import('./player')
const { useSettingsStore } = await import('./settings')
const { useQuizStore } = await import('./quiz')
const { useUiStore } = await import('./ui')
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
  useVoiceStore.getState().cancel()
  useQuizStore.getState().close()
  useUiStore.getState().setCompanionTab('companion')
  useVoiceStore.setState({ phase: 'idle', error: null, resumeOffer: false, failedRecording: null })
  useCompanionStore.setState({ send: send as never, draft: '' })
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS })
})

describe('voice flow (spec §6)', () => {
  it('aborts transcription on cancel and ignores a late result', async () => {
    fakePlayer('paused', 0)
    let finish!: (value: { text: string; durationMs: number }) => void
    transcribe.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    await useVoiceStore.getState().start()
    const stopped = useVoiceStore.getState().stop()
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledOnce())
    const signal = transcribe.mock.calls[0]?.[2] as AbortSignal
    useVoiceStore.getState().cancel()
    expect(signal.aborted).toBe(true)
    finish({ text: 'Resultado atrasado', durationMs: 100 })
    await stopped
    expect(useCompanionStore.getState().draft).toBe('')
    expect(useVoiceStore.getState().phase).toBe('idle')
  })

  it('keeps retries explicit and serial, then discards the failed audio', async () => {
    fakePlayer('paused', 0)
    transcribe.mockRejectedValueOnce(new Error('offline'))
    await useVoiceStore.getState().start()
    await useVoiceStore.getState().stop()
    expect(transcribe).toHaveBeenCalledOnce()
    let finish!: (value: { text: string; durationMs: number }) => void
    transcribe.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const retry = useVoiceStore.getState().retry()
    await useVoiceStore.getState().retry()
    expect(transcribe).toHaveBeenCalledTimes(2)
    useVoiceStore.getState().discardFailed()
    expect((transcribe.mock.calls[1]?.[2] as AbortSignal).aborted).toBe(true)
    finish({ text: 'Ignorar', durationMs: 1 })
    await retry
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'idle', failedRecording: null })
  })

  it('recovers across twenty recordings with failures and cancellations without hidden retries', async () => {
    fakePlayer('paused', 0)
    for (let index = 0; index < 20; index++) {
      await useVoiceStore.getState().start()
      if (index % 4 === 0) useVoiceStore.getState().cancel()
      else {
        if (index % 3 === 0) transcribe.mockRejectedValueOnce(new Error('offline'))
        await useVoiceStore.getState().stop()
        if (useVoiceStore.getState().failedRecording) await useVoiceStore.getState().retry()
      }
      expect(useVoiceStore.getState()).toMatchObject({ phase: 'idle', failedRecording: null })
    }
    expect(transcribe).toHaveBeenCalledTimes(20)
  })

  it('tap → record → tap → transcribe into an editable draft without sending', async () => {
    const player = fakePlayer('playing', 2_598_000)
    await useVoiceStore.getState().start()
    expect(player.pause).toHaveBeenCalledOnce()
    expect(useVoiceStore.getState().phase).toBe('recording')

    await useVoiceStore.getState().stop()
    expect(transcribe).toHaveBeenCalledWith(expect.any(Blob), { positionMs: 2_598_000 }, expect.any(AbortSignal))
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
      visible: true,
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
  it('keeps voice in the conversation while an unfinished quiz is minimized', async () => {
    const answerByVoice = vi.fn(async () => undefined)
    useQuizStore.setState({ phase: 'answering', visible: false, index: 0, quiz: { questions: [{ attempt: null }] } as never, answerByVoice })
    fakePlayer('paused', 0)
    await useVoiceStore.getState().start()
    await useVoiceStore.getState().stop()
    expect(answerByVoice).not.toHaveBeenCalled()
    expect(useCompanionStore.getState().draft).toBe('o que ele quis dizer com isso?')
  })
})
