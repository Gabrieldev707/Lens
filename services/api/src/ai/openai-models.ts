import OpenAI from 'openai'
import type { TokenUsage } from '../config/ai'
import { AppError } from '../lib/errors'
import {
  INCOMPLETE_MESSAGE,
  type CompanionModel,
  type ModelEvent,
  type ModelRequest,
  type StructuredModel,
  type StructuredRequest,
  type UsageSink,
} from './companion-model'

interface UsageLike {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: { cached_tokens?: number } | null
  output_tokens_details?: { reasoning_tokens?: number } | null
}

function toUsage(usage: UsageLike | null | undefined): TokenUsage {
  const reasoning = usage?.output_tokens_details?.reasoning_tokens
  return {
    inputTokens: usage?.input_tokens ?? 0,
    cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
  }
}

/**
 * Maps SDK failures to the API's error vocabulary (spec §65: keep message, allow retry only
 * when a retry can help). The provider's status, code and parameter go in `details`, so the
 * first real call shows what was refused (a wrong model id, an unsupported parameter).
 */
export function mapOpenAIError(error: unknown): unknown {
  if (error instanceof OpenAI.APIUserAbortError) return error
  if (error instanceof OpenAI.APIError) {
    const details = { status: error.status ?? null, code: error.code ?? null, param: error.param ?? null, requestId: error.requestID ?? null }
    const options = { cause: error, details }
    if (error.status === 401 || error.status === 403) {
      return new AppError('ai_not_configured', 'A chave da OpenAI foi recusada. Verifique OPENAI_API_KEY.', options)
    }
    if (error.status === 404) {
      return new AppError('ai_not_configured', 'O modelo configurado não existe para esta chave. Confira os ids de modelo no .env.', options)
    }
    if (error.status === 429 && error.code === 'insufficient_quota') {
      return new AppError('ai_request_failed', 'A conta da OpenAI está sem saldo ou sem limite de uso.', { ...options, retryable: false })
    }
    if (error.status === 429) return new AppError('rate_limited', 'Limite da OpenAI atingido. Tente de novo em instantes.', options)
    if (error.status === 400 || error.status === 422) {
      return new AppError('ai_request_failed', 'O modelo recusou o pedido do LENS. Veja o log do serviço local.', { ...options, retryable: false })
    }
    return new AppError('ai_request_failed', 'O modelo não respondeu. Tente de novo.', options)
  }
  return error
}

/** Companion over the Responses API (spec §57), streaming text and narrow tool calls. */
export class OpenAICompanionModel implements CompanionModel, StructuredModel {
  constructor(
    private readonly client: OpenAI,
    private readonly onUsage: UsageSink = () => {},
  ) {}

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const started = performance.now()
    let stream
    try {
      stream = await this.client.responses.create(
        {
          model: request.model,
          instructions: request.instructions,
          input: request.input.map((message) => ({
            role: message.role,
            content: message.image
              ? [{ type: 'input_text' as const, text: message.content }, { type: 'input_image' as const, image_url: message.image, detail: 'auto' as const }]
              : message.content,
          })),
          tools: request.tools.map((tool) => ({
            type: 'function' as const,
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            strict: true,
          })),
          tool_choice: 'auto',
          parallel_tool_calls: true,
          reasoning: { effort: request.reasoningEffort },
          text: { verbosity: request.verbosity },
          max_output_tokens: request.maxOutputTokens,
          prompt_cache_key: request.promptCacheKey,
          // Personal study data is not retained by the provider (spec §54).
          store: false,
          stream: true,
        },
        { signal },
      )
    } catch (error) {
      throw mapOpenAIError(error)
    }

    try {
      for await (const event of stream) {
        switch (event.type) {
          // A refusal is still an answer the user should read, not an empty turn.
          case 'response.output_text.delta':
          case 'response.refusal.delta':
            yield { type: 'text_delta', delta: event.delta }
            break
          case 'response.output_item.done':
            if (event.item.type === 'function_call') {
              yield { type: 'tool_call', callId: event.item.call_id, name: event.item.name, arguments: event.item.arguments }
            }
            break
          case 'response.completed':
          case 'response.incomplete': {
            const usage = toUsage(event.response.usage)
            this.onUsage({ kind: 'stream', model: request.model, usage, ms: Math.round(performance.now() - started), serviceTier: event.response.service_tier ?? null })
            yield { type: 'completed', usage, truncated: event.type === 'response.incomplete' }
            break
          }
          case 'response.failed':
            throw new AppError('ai_request_failed', event.response.error?.message ?? 'O modelo falhou ao responder.')
          case 'error':
            throw new AppError('ai_request_failed', event.message || 'Erro no stream do modelo.')
          default:
            break
        }
      }
    } catch (error) {
      throw mapOpenAIError(error)
    }
  }

  async complete(request: StructuredRequest, signal?: AbortSignal): Promise<{ output: unknown; usage: TokenUsage }> {
    const started = performance.now()
    try {
      const response = await this.client.responses.create(
        {
          model: request.model,
          instructions: request.instructions,
          input: request.input.map((message) => ({ role: message.role, content: message.content })),
          reasoning: { effort: request.reasoningEffort },
          max_output_tokens: request.maxOutputTokens,
          text: { format: { type: 'json_schema', name: request.schemaName, schema: request.schema, strict: true } },
          store: false,
        },
        { signal },
      )
      const usage = toUsage(response.usage)
      this.onUsage({
        kind: 'structured',
        model: request.model,
        schema: request.schemaName,
        usage,
        ms: Math.round(performance.now() - started),
        serviceTier: response.service_tier ?? null,
      })
      if (response.status !== 'completed') {
        throw new AppError('ai_request_failed', INCOMPLETE_MESSAGE, {
          details: { reason: response.status, incomplete: response.incomplete_details?.reason ?? null, schema: request.schemaName },
        })
      }
      return { output: JSON.parse(response.output_text) as unknown, usage }
    } catch (error) {
      // Strict schemas make this rare; a refusal or empty output still must not surface raw.
      if (error instanceof SyntaxError) {
        throw new AppError('ai_request_failed', INCOMPLETE_MESSAGE, { cause: error, details: { reason: 'invalid_json', schema: request.schemaName } })
      }
      throw mapOpenAIError(error)
    }
  }
}
