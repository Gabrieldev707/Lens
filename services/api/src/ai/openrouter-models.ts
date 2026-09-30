import OpenAI from 'openai'
import type { ReasoningEffort, TokenUsage } from '../config/ai'
import { AppError } from '../lib/errors'
import {
  INCOMPLETE_MESSAGE,
  type CompanionModel,
  type ModelEvent,
  type ModelMessage,
  type ModelRequest,
  type StructuredModel,
  type StructuredRequest,
} from './companion-model'

export { INCOMPLETE_MESSAGE }

/**
 * Temporary validation provider (ADR-015): OpenRouter's OpenAI-compatible Chat Completions.
 * It implements the same `CompanionModel`/`StructuredModel` contracts as the OpenAI adapter,
 * so prompts, tools, schemas and memory stay provider-neutral; switching back to GPT-6 Luna
 * is configuration only.
 */
export interface OpenRouterOptions {
  /** Tried in order when the requested model is unavailable (OpenRouter `models` routing). */
  fallbackModels: string[]
  /** "deny" routes only to endpoints that do not retain or train on prompts (spec §54). */
  dataCollection: 'deny' | 'allow'
}

/**
 * Budgets in LENS are sized for GPT's compact JSON; open models often pretty-print it and
 * spend 2–3× the tokens, so structured calls get more room here (never less than asked).
 */
const STRUCTURED_BUDGET_FACTOR = 2.5
const STRUCTURED_BUDGET_FLOOR = 1_500

/** Reasoning tokens count against max_tokens on these models: leave room for them. */
const REASONING_HEADROOM: Record<ReasoningEffort, number> = { none: 0, low: 1_024, medium: 2_048, high: 4_096 }

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

/**
 * LENS sends its per-turn context as a `developer` message right before the question.
 * Many open models only accept a system message at the start, so the context is folded
 * into the next user message instead.
 */
export function toChatMessages(instructions: string, input: readonly ModelMessage[]): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: instructions }]
  let pending: string[] = []
  for (const message of input) {
    if (message.image) {
      throw new AppError('bad_request', 'Imagens no chat requerem o provedor OpenAI.')
    }
    if (message.role === 'developer') {
      pending.push(message.content)
      continue
    }
    if (message.role === 'user' && pending.length > 0) {
      messages.push({ role: 'user', content: `${pending.join('\n\n')}\n\n${message.content}` })
      pending = []
      continue
    }
    if (pending.length > 0) {
      messages.push({ role: 'user', content: pending.join('\n\n') })
      pending = []
    }
    messages.push({ role: message.role, content: message.content })
  }
  if (pending.length > 0) messages.push({ role: 'user', content: pending.join('\n\n') })
  return messages
}

interface ChatUsage {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number } | null
}

function toUsage(usage: ChatUsage | null | undefined): TokenUsage {
  return {
    inputTokens: usage?.prompt_tokens ?? 0,
    cachedInputTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    outputTokens: usage?.completion_tokens ?? 0,
  }
}

export function mapOpenRouterError(error: unknown): unknown {
  if (error instanceof OpenAI.APIUserAbortError) return error
  if (error instanceof OpenAI.APIError) {
    if (error.status === 401 || error.status === 403) {
      return new AppError('ai_not_configured', 'A chave do OpenRouter foi recusada. Verifique OPENROUTER_API_KEY.', { cause: error })
    }
    if (error.status === 429) {
      const daily = /per-day|daily|free-models-per-day/i.test(error.message)
      return new AppError(
        'rate_limited',
        daily ? 'Limite diário gratuito do OpenRouter atingido. Volta amanhã ou com créditos.' : 'O modelo gratuito está congestionado. Tente de novo em instantes.',
        { cause: error },
      )
    }
    if (error.status === 402) return new AppError('ai_request_failed', 'Sem créditos no OpenRouter para este modelo.', { cause: error })
    return new AppError('ai_request_failed', 'O modelo não respondeu. Tente de novo.', { cause: error })
  }
  return error
}

/** Some models wrap JSON in a markdown fence even under a schema; accept that. */
export function parseJsonContent(content: string): unknown {
  const trimmed = content.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed)
  return JSON.parse(fenced?.[1] ?? trimmed) as unknown
}

export class OpenRouterChatModel implements CompanionModel, StructuredModel {
  constructor(
    private readonly client: OpenAI,
    private readonly options: OpenRouterOptions,
  ) {}

  private routing(model: string, reasoningEffort: ReasoningEffort) {
    return {
      models: [model, ...this.options.fallbackModels.filter((m) => m !== model)],
      reasoning: { effort: reasoningEffort, exclude: true },
      provider: { require_parameters: true, data_collection: this.options.dataCollection },
    }
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    let stream
    try {
      stream = await this.client.chat.completions.create(
        {
          model: request.model,
          messages: toChatMessages(request.instructions, request.input),
          ...(request.tools.length > 0
            ? {
                tools: request.tools.map((tool) => ({
                  type: 'function' as const,
                  function: { name: tool.name, description: tool.description, parameters: tool.parameters, strict: true },
                })),
                tool_choice: 'auto' as const,
              }
            : {}),
          max_tokens: request.maxOutputTokens + REASONING_HEADROOM[request.reasoningEffort],
          stream: true,
          stream_options: { include_usage: true },
          ...this.routing(request.model, request.reasoningEffort),
        } as OpenAI.Chat.ChatCompletionCreateParamsStreaming,
        { signal },
      )
    } catch (error) {
      throw mapOpenRouterError(error)
    }

    // Tool calls arrive as fragments keyed by index; emit them whole at the end.
    const calls = new Map<number, { id: string; name: string; arguments: string }>()
    let usage: TokenUsage = toUsage(null)
    let truncated = false
    try {
      for await (const chunk of stream) {
        const failure = (chunk as { error?: { message?: string } }).error
        if (failure) throw new AppError('ai_request_failed', failure.message ?? 'Erro no stream do modelo.')
        if (chunk.usage) usage = toUsage(chunk.usage)
        const choice = chunk.choices[0]
        if (!choice) continue
        if (choice.delta.content) yield { type: 'text_delta', delta: choice.delta.content }
        for (const call of choice.delta.tool_calls ?? []) {
          const current = calls.get(call.index) ?? { id: '', name: '', arguments: '' }
          if (call.id) current.id = call.id
          if (call.function?.name) current.name += call.function.name
          if (call.function?.arguments) current.arguments += call.function.arguments
          calls.set(call.index, current)
        }
        if (choice.finish_reason === 'length') truncated = true
        if ((choice.finish_reason as string | null) === 'error') throw new AppError('ai_request_failed', 'O modelo falhou ao responder.')
      }
    } catch (error) {
      throw mapOpenRouterError(error)
    }
    for (const [index, call] of [...calls.entries()].sort(([a], [b]) => a - b)) {
      if (call.name) yield { type: 'tool_call', callId: call.id || `call_${index}`, name: call.name, arguments: call.arguments || '{}' }
    }
    yield { type: 'completed', usage, truncated }
  }

  async complete(request: StructuredRequest, signal?: AbortSignal): Promise<{ output: unknown; usage: TokenUsage }> {
    try {
      const response = (await this.client.chat.completions.create(
        {
          model: request.model,
          messages: toChatMessages(request.instructions, request.input),
          max_tokens: Math.max(STRUCTURED_BUDGET_FLOOR, Math.round(request.maxOutputTokens * STRUCTURED_BUDGET_FACTOR)) + REASONING_HEADROOM[request.reasoningEffort],
          response_format: { type: 'json_schema', json_schema: { name: request.schemaName, schema: request.schema, strict: true } },
          ...this.routing(request.model, request.reasoningEffort),
        } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
        { signal },
      )) as OpenAI.Chat.ChatCompletion
      const choice = response.choices[0]
      if (!choice || choice.finish_reason === 'length' || !choice.message.content) {
        const content = choice?.message.content ?? ''
        // Local log only: shows whether the model looped or simply needed more room.
        // The user sees a plain message; the reason stays in the log (Etapa 2 finding).
        throw new AppError('ai_request_failed', INCOMPLETE_MESSAGE, {
          details: {
            reason: choice?.finish_reason ?? 'empty',
            schema: request.schemaName,
            outputTokens: response.usage?.completion_tokens,
            chars: content.length,
            tail: content.slice(-400),
          },
        })
      }
      return { output: parseJsonContent(choice.message.content), usage: toUsage(response.usage) }
    } catch (error) {
      if (error instanceof SyntaxError) throw new AppError('ai_request_failed', INCOMPLETE_MESSAGE, { cause: error, details: { reason: 'invalid_json', schema: request.schemaName } })
      throw mapOpenRouterError(error)
    }
  }
}
