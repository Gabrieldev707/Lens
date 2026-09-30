import type { CompanionMode } from '@lens/schemas'
import type { Env } from './env'

/**
 * Model names, reasoning effort and prices are external dependencies (spec §33.1, §57):
 * they live here, never in domain logic. Env vars override the model ids.
 */

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high'

export interface AiModels {
  /**
   * Chat model id of the chosen provider. Empty when the OpenAI id is not configured: it is
   * never assumed (ADR-018), and the companion stays unavailable until OPENAI_CHAT_MODEL is set.
   */
  companion: string
  /** Post-turn reflection / summaries / quiz generation. Cheap structured-output calls. */
  reflection: string
  /** Evidence relation checks (Etapa 3.3): one hypothesis, one piece of evidence, one verdict. */
  relation: string
  transcribe: string
  liveTranscribe: string
  embedding: string
  tts: string
}

export type AiProviderName = 'openai' | 'openrouter'

export interface AiConfig {
  /** Who answers the companion and structured calls (ADR-015). Voice and embeddings stay OpenAI. */
  provider: AiProviderName
  /** OpenRouter fallbacks after the primary model (empty for OpenAI). */
  fallbackModels: string[]
  models: AiModels
  /** USD per 1M tokens by model id: built-in entries plus OPENAI_CHAT_PRICING for the chat model. */
  pricing: Record<string, TokenPricing>
  /** Embeddings are a separate capability: LENS_EMBEDDINGS=off keeps them (and their backfill) off. */
  embeddingsEnabled: boolean
  /** Must match the `vector(N)` columns created by the migrations; verified at boot. */
  embeddingDimensions: number
  /** Batch size for embedding requests during transcript ingestion. */
  embeddingBatchSize: number
}

export const EMBEDDING_DIMENSIONS = 1536

/**
 * Temporary validation models (ADR-015): free on OpenRouter, with tools and strict
 * structured outputs. Checked against the live model list on 2026-09-28.
 */
export const OPENROUTER_DEFAULT_MODELS = [
  'dots-studio/dots-3-note-preview:free',
  'qwen/qwen3.8-27b:free',
  'nvidia/nemotron-3-super-120b-a12b:free',
]

/**
 * Explicit LENS_AI_PROVIDER wins. Otherwise OpenAI once it is fully configured (key and chat
 * model id); until then the OpenRouter development fallback when its key exists (ADR-018).
 */
export function resolveProvider(env: Env): AiProviderName {
  if (env.LENS_AI_PROVIDER) return env.LENS_AI_PROVIDER
  if (env.OPENAI_API_KEY && env.OPENAI_CHAT_MODEL) return 'openai'
  return env.OPENROUTER_API_KEY ? 'openrouter' : 'openai'
}

export function loadAiConfig(env: Env): AiConfig {
  const provider = resolveProvider(env)
  const routerModels = env.LENS_OPENROUTER_MODELS?.split(',').map((m) => m.trim()).filter(Boolean) ?? OPENROUTER_DEFAULT_MODELS
  const companion = env.LENS_COMPANION_MODEL ?? (provider === 'openrouter' ? (routerModels[0] ?? 'openrouter/free') : (env.OPENAI_CHAT_MODEL ?? ''))
  const embedding = env.OPENAI_EMBEDDING_MODEL ?? env.LENS_EMBEDDING_MODEL ?? 'text-embedding-3-small'
  const pricing = { ...MODEL_PRICING }
  if (provider === 'openai' && companion && env.OPENAI_CHAT_PRICING) pricing[companion] = env.OPENAI_CHAT_PRICING
  if (env.OPENAI_EMBEDDING_PRICING !== undefined) {
    pricing[embedding] = { input: env.OPENAI_EMBEDDING_PRICING, cachedInput: env.OPENAI_EMBEDDING_PRICING, output: 0 }
  }
  return {
    provider,
    fallbackModels: provider === 'openrouter' ? routerModels.filter((m) => m !== companion) : [],
    models: {
      companion,
      reflection: env.LENS_REFLECTION_MODEL ?? companion,
      relation: env.LENS_RELATION_MODEL ?? env.LENS_REFLECTION_MODEL ?? companion,
      transcribe: env.LENS_TRANSCRIBE_MODEL ?? 'gpt-transcribe',
      liveTranscribe: env.LENS_LIVE_TRANSCRIBE_MODEL ?? 'gpt-live-transcribe',
      embedding,
      tts: env.LENS_TTS_MODEL ?? 'gpt-4o-mini-tts',
    },
    pricing,
    embeddingsEnabled: env.LENS_EMBEDDINGS === 'on',
    embeddingDimensions: EMBEDDING_DIMENSIONS,
    embeddingBatchSize: 128,
  }
}

/** Whether the chosen provider can answer the companion (key, and for OpenAI the model id). */
export function chatConfigured(env: Env, ai: AiConfig): boolean {
  return ai.provider === 'openrouter' ? Boolean(env.OPENROUTER_API_KEY) : Boolean(env.OPENAI_API_KEY && ai.models.companion)
}

/**
 * Spec §9.2: routine contextual turns use no/low reasoning; debate, challenge, explain-back
 * evaluation and next-step planning get more. Tune with prototype data (§68).
 */
export const REASONING_BY_MODE: Record<CompanionMode, ReasoningEffort> = {
  direct: 'none',
  simple: 'none',
  example: 'low',
  analogy: 'none',
  technical: 'low',
  visual: 'low',
  compare: 'low',
  challenge: 'medium',
  debate: 'medium',
  quiz: 'low',
  next_step: 'medium',
  recap: 'low',
  explain_back: 'medium',
}

/** Output ceilings keep answers short by default (spec §3.2) without cutting structured modes. */
export const MAX_OUTPUT_TOKENS_BY_MODE: Record<CompanionMode, number> = {
  direct: 700,
  simple: 700,
  example: 1_100,
  analogy: 800,
  technical: 1_100,
  visual: 1_600,
  compare: 1_100,
  challenge: 1_400,
  debate: 1_400,
  quiz: 800,
  next_step: 1_100,
  recap: 900,
  explain_back: 1_400,
}

/** USD per 1M tokens. Prices change: keep them in config, never in product logic. */
export interface TokenPricing {
  input: number
  cachedInput: number
  output: number
}

/**
 * No built-in prices: they come from OPENAI_CHAT_PRICING and OPENAI_EMBEDDING_PRICING, next
 * to the model ids, and change without a release (ADR-018, spec §33.1). The standard
 * short-context rate is assumed; requests beyond the long-context threshold (272K input
 * tokens for GPT-6 Luna) cost more, and LENS never sends one that large.
 */
export const MODEL_PRICING: Record<string, TokenPricing> = {}

export interface TokenUsage {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  /** Part of outputTokens spent on reasoning, when the provider reports it. */
  reasoningTokens?: number
}

/** Estimated cost in USD, or `null` when the model has no configured price. */
export function estimateCostUsd(model: string, usage: TokenUsage, prices: Record<string, TokenPricing> = MODEL_PRICING): number | null {
  const pricing = prices[model]
  if (!pricing) return null
  const uncached = Math.max(0, usage.inputTokens - usage.cachedInputTokens)
  return (
    (uncached * pricing.input + usage.cachedInputTokens * pricing.cachedInput + usage.outputTokens * pricing.output) /
    1_000_000
  )
}

/**
 * What a turn keeps of what semantic retrieval found (Etapa 3.1), chosen on the retrieval
 * benchmark (bench/retrieval.json, docs/VALIDATION.md). Raising the transcript floor cost
 * recall without removing the near-domain false positives; keeping only results close to the
 * best one halved the false positives at no recall cost. For memories, 0.40 kept every needed
 * memory and dropped all unrelated ones (0.45 lost one).
 */
export interface RetrievalPolicy {
  transcript: { minSimilarity: number; withinBest: number; limit: number }
  memories: { minSimilarity: number; withinBest: number; limit: number }
  /** Two memories whose words overlap this much say the same thing. */
  redundantText: number
  /** A chunk overlapping an already chosen one by more than this share of its length adds nothing. */
  redundantOverlap: number
  /** Conversations of earlier sessions of this video (layer 4). */
  earlierThreads: { minSimilarity: number; limit: number; recallLimit: number }
  /** Other videos the user studied (layer 5, Etapa 3.2): a higher bar and a budget of their own. */
  crossVideo: {
    /** Parts of other videos already watched. */
    passage: { minSimilarity: number; limit: number }
    /** Memories, hypotheses, open questions and conversations of other videos. */
    item: { minSimilarity: number }
    /** Kept only when close to the best cross-video result of the same kind. */
    withinBest: number
    /**
     * Favor the current video: a cross-video result must score at least the current video's best
     * of the same kind plus this (null: no comparison).
     */
    preferCurrent: { passage: number | null; item: number | null }
    budget: { items: number; tokens: number }
    /** The user asked about earlier study ("lembra…"): lower floor, larger budget, no preference. */
    recall: { minSimilarity: number; items: number; tokens: number }
  }
}

export const RETRIEVAL_POLICY: RetrievalPolicy = {
  transcript: { minSimilarity: 0.25, withinBest: 0.06, limit: 3 },
  memories: { minSimilarity: 0.4, withinBest: 0.08, limit: 2 },
  redundantText: 0.6,
  redundantOverlap: 0.5,
  earlierThreads: { minSimilarity: 0.5, limit: 1, recallLimit: 3 },
  crossVideo: {
    passage: { minSimilarity: 0.4, limit: 1 },
    item: { minSimilarity: 0.5 },
    withinBest: 0.08,
    preferCurrent: { passage: 0, item: null },
    budget: { items: 2, tokens: 450 },
    recall: { minSimilarity: 0.3, items: 4, tokens: 900 },
  },
}

/**
 * Cosine-similarity thresholds for memory (spec §16 "only surface on strong relevance",
 * §40 anti-pollution). Starting points for text-embedding-3-small; calibrate with real
 * LENS content before trusting them (spec §68).
 */
export const MEMORY_THRESHOLDS = {
  /** Memories/hypotheses/questions of this video or global, in ordinary turns. */
  contextRecall: 0.35,
  /** An open question surfaced by the video content itself (§16: not spam). */
  openQuestionSurface: 0.45,
  /** Two memories this close are the same memory: merge instead of inserting. */
  duplicate: 0.85,
} as const
