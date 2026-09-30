import { describe, expect, it } from 'vitest'
import { OpenAICompanionModel } from '../ai/openai-models'
import { OpenRouterChatModel } from '../ai/openrouter-models'
import { createAiProvider } from '../ai/providers'
import { chatConfigured, EMBEDDING_DIMENSIONS, estimateCostUsd, loadAiConfig } from './ai'
import { loadEnv } from './env'

// Placeholder keys: nothing here reaches the network (clients are only constructed).
const OPENAI = { OPENAI_API_KEY: 'sk-placeholder' }
const ROUTER = { OPENROUTER_API_KEY: 'or-placeholder' }

const setup = (vars: Record<string, string>) => {
  const env = loadEnv(vars)
  const ai = loadAiConfig(env)
  return { env, ai, provider: createAiProvider(env, ai) }
}

describe('provider selection (ADR-015, ADR-018)', () => {
  it('keeps OpenRouter as the development fallback until OpenAI has a chat model id', () => {
    const today = setup(ROUTER)
    expect(today.ai.provider).toBe('openrouter')
    expect(today.provider.companion).toBeInstanceOf(OpenRouterChatModel)
    expect(today.provider.embeddings).toBeNull()

    // The OpenAI key alone (e.g. for embeddings) does not move the companion to an unknown model.
    const keyOnly = setup({ ...ROUTER, ...OPENAI })
    expect(keyOnly.ai.provider).toBe('openrouter')
    expect(keyOnly.provider.companion).toBeInstanceOf(OpenRouterChatModel)
    expect(keyOnly.provider.embeddings?.model).toBe('text-embedding-3-small')
    expect(keyOnly.provider.voice).not.toBeNull()
  })

  it('switches to OpenAI by configuration only, with the chat id from the environment', () => {
    const { ai, env, provider } = setup({ ...ROUTER, ...OPENAI, OPENAI_CHAT_MODEL: 'chat-model-from-env' })
    expect(ai.provider).toBe('openai')
    expect(ai.models.companion).toBe('chat-model-from-env')
    expect(ai.models.reflection).toBe('chat-model-from-env')
    expect(ai.fallbackModels).toEqual([])
    expect(provider.companion).toBeInstanceOf(OpenAICompanionModel)
    expect(provider.structured).toBe(provider.companion)
    expect(chatConfigured(env, ai)).toBe(true)

    // And back to the fallback with one variable.
    expect(setup({ ...ROUTER, ...OPENAI, OPENAI_CHAT_MODEL: 'x', LENS_AI_PROVIDER: 'openrouter' }).provider.companion).toBeInstanceOf(OpenRouterChatModel)
  })

  it('never assumes the Luna model id: without OPENAI_CHAT_MODEL the companion is unavailable', () => {
    const { ai, env, provider } = setup({ ...OPENAI, LENS_AI_PROVIDER: 'openai' })
    expect(ai.models.companion).toBe('')
    expect(provider.companion).toBeNull()
    expect(provider.structured).toBeNull()
    expect(provider.missing[0]).toMatch(/OPENAI_CHAT_MODEL/)
    expect(chatConfigured(env, ai)).toBe(false)
    // Embeddings and voice do not depend on the chat model.
    expect(provider.embeddings).not.toBeNull()
    expect(provider.voice).not.toBeNull()

    const nothing = setup({})
    expect(nothing.provider.missing).toEqual(['OPENAI_API_KEY'])
  })

  it('treats empty .env lines as unset', () => {
    const { ai } = setup({ ...ROUTER, ...OPENAI, OPENAI_CHAT_MODEL: '', LENS_AI_PROVIDER: '', OPENAI_EMBEDDING_MODEL: ' ', OPENAI_CHAT_PRICING: '' })
    expect(ai.provider).toBe('openrouter')
    expect(ai.models.embedding).toBe('text-embedding-3-small')
  })
})

describe('independent capabilities', () => {
  it('gives chat, reflection, embeddings, transcription and speech their own model ids', () => {
    const { ai, provider } = setup({
      ...OPENAI,
      OPENAI_CHAT_MODEL: 'chat-id',
      LENS_REFLECTION_MODEL: 'reflection-id',
      LENS_RELATION_MODEL: 'relation-id',
      OPENAI_EMBEDDING_MODEL: 'embedding-id',
      LENS_TRANSCRIBE_MODEL: 'transcribe-id',
      LENS_TTS_MODEL: 'tts-id',
    })
    expect(ai.models).toMatchObject({ companion: 'chat-id', reflection: 'reflection-id', relation: 'relation-id', embedding: 'embedding-id', transcribe: 'transcribe-id', tts: 'tts-id' })
    // Without its own id, the relation check uses the reflection's model.
    expect(setup({ ...OPENAI, OPENAI_CHAT_MODEL: 'chat-id', LENS_REFLECTION_MODEL: 'reflection-id' }).ai.models.relation).toBe('reflection-id')
    expect(provider.embeddings?.model).toBe('embedding-id')
    expect(provider.embeddings?.dimensions).toBe(EMBEDDING_DIMENSIONS)
  })

  it('lets embeddings (and their boot backfill) stay off while the chat uses the same key', () => {
    const { provider } = setup({ ...OPENAI, OPENAI_CHAT_MODEL: 'chat-id', LENS_EMBEDDINGS: 'off' })
    expect(provider.companion).toBeInstanceOf(OpenAICompanionModel)
    expect(provider.embeddings).toBeNull()
    expect(provider.voice).not.toBeNull()
    expect(provider.missing).toEqual(['embeddings (desligados: LENS_EMBEDDINGS=off)'])
  })

  it('keeps the legacy embedding variable working', () => {
    expect(setup({ LENS_EMBEDDING_MODEL: 'legacy-id' }).ai.models.embedding).toBe('legacy-id')
  })
})

describe('cost configuration (spec §33.1)', () => {
  const usage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000 }

  it('prices the chat model from OPENAI_CHAT_PRICING, next to its id', () => {
    const { ai } = setup({ ...OPENAI, OPENAI_CHAT_MODEL: 'chat-id', OPENAI_CHAT_PRICING: '0.10, 0.01, 0.50' })
    expect(ai.pricing['chat-id']).toEqual({ input: 0.1, cachedInput: 0.01, output: 0.5 })
    expect(estimateCostUsd('chat-id', usage, ai.pricing)).toBeCloseTo(0.6 * 0.1 + 0.4 * 0.01 + 0.1 * 0.5)
  })

  it('prices embeddings from OPENAI_EMBEDDING_PRICING (input only)', () => {
    const { ai } = setup({ ...OPENAI, OPENAI_EMBEDDING_PRICING: '0.02' })
    expect(estimateCostUsd('text-embedding-3-small', { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 }, ai.pricing)).toBeCloseTo(0.02)
  })

  it('reports no cost rather than a guessed one when no price is configured', () => {
    const { ai } = setup({ ...OPENAI, OPENAI_CHAT_MODEL: 'chat-id' })
    expect(estimateCostUsd('chat-id', usage, ai.pricing)).toBeNull()
    expect(() => loadEnv({ OPENAI_CHAT_PRICING: '0.1;0.5' })).toThrow(/OPENAI_CHAT_PRICING/)
  })
})
