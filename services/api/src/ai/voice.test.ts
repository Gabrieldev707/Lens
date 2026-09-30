import type OpenAI from 'openai'
import { describe, expect, it } from 'vitest'
import { OpenAIVoice } from './voice'

/** Records what each endpoint was asked, so the model ids can be checked without a network. */
function fakeClient() {
  const calls: { endpoint: string; params: Record<string, unknown> }[] = []
  const client = {
    audio: {
      transcriptions: {
        create: async (params: Record<string, unknown>) => {
          calls.push({ endpoint: 'transcriptions', params })
          return { text: ' RBAC e ABAC ' }
        },
      },
      speech: {
        create: async (params: Record<string, unknown>) => {
          calls.push({ endpoint: 'speech', params })
          return { body: (async function* () { yield new Uint8Array([1]) })() }
        },
      },
    },
  }
  return { client: client as unknown as OpenAI, calls }
}

describe('OpenAIVoice (independent of the chat model)', () => {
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
