import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const speech = vi.hoisted(() => vi.fn())
vi.mock('../../lib/voice-api', () => ({ voiceApi: { speech } }))
vi.mock('../../lib/telemetry', () => ({ track: vi.fn() }))
const { SpeechPlayer } = await import('./speech')

class TestAudio {
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  onpause: (() => void) | null = null
  onplaying: (() => void) | null = null
  removeAttribute = vi.fn()
  load = vi.fn()
  play = vi.fn(async () => undefined)
  pause = vi.fn(() => this.onpause?.())
}
let audios: TestAudio[]
beforeEach(() => {
  speech.mockReset()
  audios = []
  vi.stubGlobal('Audio', class extends TestAudio { constructor() { super(); audios.push(this) } })
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() })
})
afterEach(() => vi.unstubAllGlobals())

describe('SpeechPlayer interruption and recovery', () => {
  it('limits lookahead requests and releases playback resources over twenty replies', async () => {
    const contexts: { close: ReturnType<typeof vi.fn> }[] = []
    const sources: { disconnect: ReturnType<typeof vi.fn> }[] = []
    vi.stubGlobal('AudioContext', class {
      destination = {}
      resume = async () => undefined
      close = vi.fn(async () => undefined)
      createAnalyser() { return { fftSize: 512, connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() } }
      createMediaElementSource() {
        const source = { connect: vi.fn(), disconnect: vi.fn() }
        sources.push(source)
        return source
      }
      constructor() { contexts.push(this) }
    })
    speech.mockResolvedValue(new Blob(['audio']))
    const player = new SpeechPlayer()
    for (let index = 0; index < 20; index++) {
      player.enqueue('Uma explicação.')
      await vi.waitFor(() => expect(audios).toHaveLength(index + 1))
      if (index % 2 === 0) player.stop()
      else audios[index]?.onended?.()
      await player.whenIdle()
      await vi.waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledTimes(index + 1))
      expect(audios[index]?.onended).toBeNull()
      expect(audios[index]?.removeAttribute).toHaveBeenCalledWith('src')
      expect(contexts[index]?.close).toHaveBeenCalledOnce()
      expect(sources[index]?.disconnect).toHaveBeenCalled()
    }
    player.enqueue('Início.')
    for (let index = 0; index < 10; index++) player.enqueue(`Frase ${index}.`)
    expect(speech).toHaveBeenCalledTimes(22)
    player.stop()
  })
  it('aborts in-flight speech and never plays a late response after stop', async () => {
    let resolve!: (blob: Blob) => void
    speech.mockImplementation(() => new Promise<Blob>((done) => { resolve = done }))
    const player = new SpeechPlayer()
    player.enqueue('Explicação técnica.')
    const signal = speech.mock.calls[0]?.[1] as AbortSignal
    player.stop()
    expect(signal.aborted).toBe(true)
    resolve(new Blob(['audio']))
    await Promise.resolve()
    expect(audios).toHaveLength(0)
    expect(player.speaking).toBe(false)
    await player.whenIdle()
  })

  it('interrupts playback, releases the URL and allows a new reply', async () => {
    speech.mockResolvedValue(new Blob(['audio']))
    const player = new SpeechPlayer()
    player.enqueue('Primeira resposta.')
    await vi.waitFor(() => expect(audios).toHaveLength(1))
    player.stop()
    await vi.waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledOnce())
    expect(audios[0]?.pause).toHaveBeenCalledOnce()
    player.enqueue('Segunda resposta.')
    await vi.waitFor(() => expect(audios).toHaveLength(2))
    audios[1]?.onended?.()
    await player.whenIdle()
    expect(player.speaking).toBe(false)
  })

  it('reports synthesis failures and recovers on the next reply', async () => {
    speech.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Blob(['audio']))
    const player = new SpeechPlayer()
    const listener = vi.fn()
    player.onError(listener)
    player.enqueue('Resposta que falha.')
    await player.whenIdle()
    expect(player.error).toMatch(/indisponível/)
    expect(listener).toHaveBeenCalled()
    player.enqueue('Resposta recuperada.')
    await vi.waitFor(() => expect(audios).toHaveLength(1))
    expect(player.error).toBeNull()
    audios[0]?.onended?.()
    await player.whenIdle()
  })

  it('reports playback failures without blocking the queue', async () => {
    speech.mockResolvedValue(new Blob(['audio']))
    const player = new SpeechPlayer()
    player.enqueue('Resposta.')
    await vi.waitFor(() => expect(audios).toHaveLength(1))
    audios[0]?.onerror?.()
    await player.whenIdle()
    expect(player.error).toMatch(/reproduzir/)
  })
})
