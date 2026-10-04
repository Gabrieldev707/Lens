import type OpenAI from 'openai'
import { describe, expect, it } from 'vitest'
import { OpenAIVoice, VOICE_STYLE } from './voice'

/** Records what each endpoint was asked, so the model ids can be checked without a network. */
function fakeClient() {
  const calls: { endpoint: string; params: Record<string, unknown>; options: Record<string, unknown> }[] = []
  const client = {
    audio: {
      transcriptions: {
        create: async (params: Record<string, unknown>, options: Record<string, unknown>) => {
          calls.push({ endpoint: 'transcriptions', params, options })
          return { text: ' RBAC e ABAC ' }
        },
      },
      speech: {
        create: async (params: Record<string, unknown>, options: Record<string, unknown>) => {
          calls.push({ endpoint: 'speech', params, options })
          return { body: (async function* () { yield new Uint8Array([1]) })() }
        },
      },
    },
  }
  return { client: client as unknown as OpenAI, calls }
}

describe('OpenAIVoice (independent of the chat model)', () => {
  it('bounds voice latency and leaves retries to the user while forwarding cancellation', async () => {
    const { client, calls } = fakeClient()
    const voice = new OpenAIVoice(client, { transcribe: 'transcribe-id', tts: 'tts-id' })
    const controller = new AbortController()
    await voice.transcribe({ audio: Buffer.from([0]), filename: 'q.webm', mimeType: 'audio/webm' }, controller.signal)
    await voice.speak({ text: 'Olá.', voice: 'marin', speed: 1 }, controller.signal)
    for (const call of calls) expect(call.options).toEqual({ signal: controller.signal, timeout: 45_000, maxRetries: 0 })
  })
  it('tunes supported speech models while preserving the selected voice and speed', async () => {
    const { client, calls } = fakeClient()
    const voice = new OpenAIVoice(client, { transcribe: 'transcribe-id', tts: 'gpt-4o-mini-tts' })
    await voice.speak({ text: 'RBAC e cache.', voice: 'cedar', speed: 0.95 })
    expect(calls[0]?.params).toMatchObject({ instructions: VOICE_STYLE, voice: 'cedar', speed: 0.95, input: 'RBAC e cache.' })
  })

  it('does not send unsupported instructions to a legacy TTS override', async () => {
    const { client, calls } = fakeClient()
    await new OpenAIVoice(client, { transcribe: 'transcribe-id', tts: 'tts-1' }).speak({ text: 'Olá.', voice: 'alloy', speed: 1 })
    expect(calls[0]?.params).not.toHaveProperty('instructions')
  })
  it('uses its own transcription and speech model ids', async () => {
    const { client, calls } = fakeClient()
    const voice = new OpenAIVoice(client, { transcribe: 'transcribe-id', tts: 'tts-id' })
    const heard = await voice.transcribe({ audio: Buffer.from([0]), filename: 'q.webm', mimeType: 'audio/webm', keywords: ['RBAC'] })
    await voice.speak({ text: 'oi', voice: 'marin', speed: 1 })
    expect(heard.text).toBe('RBAC e ABAC')
    expect(calls.map((c) => [c.endpoint, c.params.model])).toEqual([
      ['transcriptions', 'transcribe-id'],
      ['speech', 'tts-id'],
    ])
  })
})
