import type { ReasoningEffort, TokenUsage } from '../config/ai'

export interface ModelMessage {
  role: 'user' | 'assistant' | 'developer'
  content: string
  image?: string
}

/** A narrow, typed tool (spec §60). `parameters` is a strict JSON Schema object. */
export interface ModelTool {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ModelRequest {
  model: string
  /** Stable prefix (cache-friendly, spec §33.3). */
  instructions: string
  input: ModelMessage[]
  tools: ModelTool[]
  reasoningEffort: ReasoningEffort
  verbosity: 'low' | 'medium' | 'high'
  maxOutputTokens: number
  promptCacheKey?: string
}

export type ModelEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call'; callId: string; name: string; arguments: string }
  | { type: 'completed'; usage: TokenUsage; truncated: boolean }

/** Streaming text model used by the companion. Tests use a scripted implementation. */
export interface CompanionModel {
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>
}

export interface StructuredRequest {
  model: string
  instructions: string
  input: ModelMessage[]
  reasoningEffort: ReasoningEffort
  maxOutputTokens: number
  schemaName: string
  /** Strict JSON Schema of the expected object. */
  schema: Record<string, unknown>
}

/**
 * One provider request as billed: what was used, how long it took and in which processing
 * tier (`service_tier`, which decides the price). Adapters report it; the API logs it.
 */
export interface UsageRecord {
  kind: 'stream' | 'structured' | 'embedding'
  model: string
  usage: TokenUsage
  ms: number
  schema?: string
  texts?: number
  serviceTier?: string | null
}

export type UsageSink = (record: UsageRecord) => void

/** What the user reads when a structured answer comes back unusable, whatever the provider. */
export const INCOMPLETE_MESSAGE = 'O modelo não conseguiu terminar essa resposta agora. Tente de novo.'

/** Non-streaming structured-output calls (reflection, summaries, quizzes). */
export interface StructuredModel {
  complete(request: StructuredRequest, signal?: AbortSignal): Promise<{ output: unknown; usage: TokenUsage }>
}
