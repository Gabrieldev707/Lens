import OpenAI from 'openai'
import type { AiConfig } from '../config/ai'
import type { Env } from '../config/env'
import type { CompanionModel, StructuredModel, UsageSink } from './companion-model'
import { CachedEmbeddingProvider, OpenAIEmbeddingProvider, type EmbeddingProvider } from './embeddings'
import { OpenAICompanionModel } from './openai-models'
import { OpenRouterChatModel } from './openrouter-models'
import { OpenAIVoice, type Speaker, type Transcriber } from './voice'

/**
 * The AI capabilities the API runs with, chosen by configuration (ADR-015, ADR-018). The
 * companion "brain" (streaming + structured) comes from OpenAI or, as the development
 * fallback, OpenRouter. Embeddings and voice are separate capabilities with their own model
 * ids; they need an OpenAI key but not the chat provider, and embeddings can be switched off.
 */
export interface AiProvider {
  name: AiConfig['provider']
  companion: CompanionModel | null
  structured: StructuredModel | null
  embeddings: EmbeddingProvider | null
  voice: (Transcriber & Speaker) | null
  /** What is missing, for the boot log. */
  missing: string[]
}

/** `onUsage` receives every OpenAI request as billed (tokens, tier, latency), for the local log. */
export function createAiProvider(env: Env, ai: AiConfig, options: { onUsage?: UsageSink } = {}): AiProvider {
  const openai = env.OPENAI_API_KEY ? new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 2, timeout: 60_000 }) : null
  const embeddings =
    openai && ai.embeddingsEnabled
      ? new CachedEmbeddingProvider(new OpenAIEmbeddingProvider(openai, ai.models.embedding, ai.embeddingDimensions, options.onUsage))
      : null
  const voice = openai ? new OpenAIVoice(openai, { transcribe: ai.models.transcribe, tts: ai.models.tts }) : null
  const missing = openai
    ? ai.embeddingsEnabled
      ? []
      : ['embeddings (desligados: LENS_EMBEDDINGS=off)']
    : ['embeddings (busca semântica, memória por significado)', 'voz (transcrição e TTS)']

  if (ai.provider === 'openrouter') {
    if (!env.OPENROUTER_API_KEY) return { name: 'openrouter', companion: null, structured: null, embeddings, voice, missing: ['OPENROUTER_API_KEY', ...missing] }
    const client = new OpenAI({
      apiKey: env.OPENROUTER_API_KEY,
      baseURL: 'https://openrouter.ai/api/v1',
      maxRetries: 1,
      timeout: 90_000,
      defaultHeaders: { 'HTTP-Referer': 'http://localhost', 'X-Title': 'LENS (dev)' },
    })
    const model = new OpenRouterChatModel(client, { fallbackModels: ai.fallbackModels, dataCollection: env.LENS_OPENROUTER_DATA_COLLECTION })
    return { name: 'openrouter', companion: model, structured: model, embeddings, voice, missing }
  }

  if (!openai) return { name: 'openai', companion: null, structured: null, embeddings, voice, missing: ['OPENAI_API_KEY'] }
  if (!ai.models.companion) {
    return { name: 'openai', companion: null, structured: null, embeddings, voice, missing: ['OPENAI_CHAT_MODEL (id do modelo de chat)', ...missing] }
  }
  const model = new OpenAICompanionModel(openai, options.onUsage)
  return { name: 'openai', companion: model, structured: model, embeddings, voice, missing }
}
