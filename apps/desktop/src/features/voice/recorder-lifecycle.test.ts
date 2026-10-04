import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceRecorder, voiceLevel } from './recorder'

let recorders: TestRecorder[]
let tracks: { stop: ReturnType<typeof vi.fn> }[]
let contexts: { close: ReturnType<typeof vi.fn>; source: { disconnect: ReturnType<typeof vi.fn> } }[]
class TestRecorder {
  static isTypeSupported = () => true
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  start() { this.state = 'recording' }
  stop() { this.state = 'inactive' }
  constructor() { recorders.push(this) }
}
beforeEach(() => {
  recorders = []
  tracks = []
  contexts = []
  vi.stubGlobal('MediaRecorder', TestRecorder)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => {
    const track = { stop: vi.fn() }
    tracks.push(track)
    return { getTracks: () => [track] }
  }) } })
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('AudioContext', class {
    source = { connect: vi.fn(), disconnect: vi.fn() }
    close = vi.fn(async () => undefined)
    createMediaStreamSource() { return this.source }
    createAnalyser() { return { fftSize: 512, getFloatTimeDomainData: vi.fn(), disconnect: vi.fn() } }
    constructor() { contexts.push(this) }
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('microphone resource lifecycle', () => {
  it('settles a pending stop when canceled and recovers without reload', async () => {
    const recorder = new VoiceRecorder()
    await recorder.start(null)
    const stopped = recorder.stop()
    const rejection = expect(stopped).rejects.toThrow(/cancelada/)
    recorder.cancel()
    await rejection
    await recorder.start(null)
    recorder.cancel()
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true)
  })
  it('releases tracks, meter contexts, nodes and handlers over twenty recordings', async () => {
    const recorder = new VoiceRecorder()
    for (let index = 0; index < 20; index++) {
      await recorder.start(null)
      const current = recorders[index]
      if (!current) throw new Error('expected recorder')
      current.ondataavailable?.({ data: new Blob(['sample']) })
      if (index % 3 === 0) recorder.cancel()
      else {
        const stopped = recorder.stop()
        current.onstop?.()
        expect((await stopped).blob.size).toBe(6)
      }
      expect(current.ondataavailable).toBeNull()
      expect(current.onstop).toBeNull()
      expect(current.onerror).toBeNull()
      expect(tracks[index]?.stop).toHaveBeenCalledOnce()
      expect(contexts[index]?.close).toHaveBeenCalledOnce()
      expect(contexts[index]?.source.disconnect).toHaveBeenCalledOnce()
      expect(voiceLevel.current()).toBe(0)
    }
  })
})
