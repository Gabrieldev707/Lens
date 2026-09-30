import OpenAI from 'openai'
import { describe, expect, it } from 'vitest'
import { AppError } from '../lib/errors'
import { INCOMPLETE_MESSAGE, type ModelEvent, type ModelRequest, type StructuredRequest, type UsageRecord } from './companion-model'
import { mapOpenAIError, OpenAICompanionModel } from './openai-models'

const request: ModelRequest = {
  model: 'chat-id',
  instructions: 'be brief',
  input: [
    { role: 'developer', content: '<lens_context>…</lens_context>' },
    { role: 'user', content: 'não entendi isso' },
  ],
  tools: [{ name: 'seek_video', description: 'seek', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } }],
  reasoningEffort: 'none',
  verbosity: 'low',
  maxOutputTokens: 700,
  promptCacheKey: 'lens:s1',
}

/** A client whose `responses.create` records params and replays SDK-shaped stream events. */
function fakeClient(events: unknown[]) {
  const calls: { params: Record<string, unknown>; options: unknown }[] = []
  const client = {
    responses: {
      create: async (params: Record<string, unknown>, options: unknown) => {
        calls.push({ params, options })
        return (async function* () {
          for (const event of events) yield event
        })()
      },
    },
  }
  return { client: client as unknown as OpenAI, calls }
}

async function collect(iterable: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const events: ModelEvent[] = []
  for await (const event of iterable) events.push(event)
  return events
}

describe('OpenAICompanionModel.stream', () => {
  it('passes an attached image as a vision input in the current user turn', async () => {
    const { client, calls } = fakeClient([{ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } }])
    const image = 'data:image/png;base64,aGVsbG8='
    await collect(new OpenAICompanionModel(client).stream({ ...request, input: [{ role: 'user', content: 'Explique este print', image }] }, new AbortController().signal))
    expect(calls[0]?.params.input).toEqual([{ role: 'user', content: [
      { type: 'input_text', text: 'Explique este print' },
      { type: 'input_image', image_url: image, detail: 'auto' },
    ] }])
  })

  it('sends a private, cache-friendly Responses request and maps stream events', async () => {
    const { client, calls } = fakeClient([
      { type: 'response.created', response: {} },
      { type: 'response.output_text.delta', delta: 'Nesse ' },
      { type: 'response.output_text.delta', delta: 'trecho…' },
      { type: 'response.output_item.added', item: { type: 'function_call' } },
      { type: 'response.function_call_arguments.delta', delta: '{"time"' },
      {
        type: 'response.output_item.done',
        item: { type: 'function_call', call_id: 'call_1', name: 'seek_video', arguments: '{"time":"1:05","reason":"x","auto":false}' },
      },
      { type: 'response.output_item.done', item: { type: 'message' } },
      {
        type: 'response.completed',
        response: { usage: { input_tokens: 1200, output_tokens: 40, input_tokens_details: { cached_tokens: 1024 } } },
      },
    ])
    const records: UsageRecord[] = []
    const events = await collect(new OpenAICompanionModel(client, (r) => records.push(r)).stream(request, new AbortController().signal))
    expect(records).toEqual([expect.objectContaining({ kind: 'stream', model: 'chat-id', usage: { inputTokens: 1200, cachedInputTokens: 1024, outputTokens: 40 } })])
    expect(events).toEqual([
      { type: 'text_delta', delta: 'Nesse ' },
      { type: 'text_delta', delta: 'trecho…' },
      { type: 'tool_call', callId: 'call_1', name: 'seek_video', arguments: '{"time":"1:05","reason":"x","auto":false}' },
      { type: 'completed', usage: { inputTokens: 1200, cachedInputTokens: 1024, outputTokens: 40 }, truncated: false },
    ])

    const params = calls[0]?.params
    expect(params).toMatchObject({
      model: 'chat-id',
      instructions: 'be brief',
      stream: true,
      store: false,
      reasoning: { effort: 'none' },
      text: { verbosity: 'low' },
      max_output_tokens: 700,
      prompt_cache_key: 'lens:s1',
      tool_choice: 'auto',
    })
    expect(params?.tools).toEqual([expect.objectContaining({ type: 'function', name: 'seek_video', strict: true })])
    expect(params?.input).toEqual(request.input)
  })

  it('flags truncated answers and surfaces stream failures as AppError', async () => {
    const truncated = fakeClient([
      { type: 'response.output_text.delta', delta: 'x' },
      { type: 'response.incomplete', response: { usage: { input_tokens: 1, output_tokens: 700 } } },
    ])
    const events = await collect(new OpenAICompanionModel(truncated.client).stream(request, new AbortController().signal))
    expect(events.at(-1)).toMatchObject({ type: 'completed', truncated: true })

    const failed = fakeClient([{ type: 'response.failed', response: { error: { message: 'server_error' } } }])
    await expect(collect(new OpenAICompanionModel(failed.client).stream(request, new AbortController().signal))).rejects.toMatchObject({
      code: 'ai_request_failed',
    })
  })
})

describe('OpenAICompanionModel.stream: cancel and failures (Luna readiness)', () => {
  it('hands the abort signal to the SDK and lets a user abort through untouched', async () => {
    const abort = new OpenAI.APIUserAbortError()
    const calls: { options: unknown }[] = []
    const client = {
      responses: {
        create: async (_params: unknown, options: unknown) => {
          calls.push({ options })
          return (async function* () {
            yield { type: 'response.output_text.delta', delta: 'parcial' }
            throw abort
          })()
        },
      },
    } as unknown as OpenAI
    const controller = new AbortController()
    const seen: ModelEvent[] = []
    await expect(
      (async () => {
        for await (const event of new OpenAICompanionModel(client).stream(request, controller.signal)) seen.push(event)
      })(),
    ).rejects.toBe(abort)
    expect(seen).toEqual([{ type: 'text_delta', delta: 'parcial' }])
    expect(calls[0]?.options).toEqual({ signal: controller.signal })
  })

  it('shows a refusal as text and fails on an error event', async () => {
    const refused = fakeClient([
      { type: 'response.refusal.delta', delta: 'Não posso ajudar com isso.' },
      { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 5 } } },
    ])
    const events = await collect(new OpenAICompanionModel(refused.client).stream(request, new AbortController().signal))
    expect(events[0]).toEqual({ type: 'text_delta', delta: 'Não posso ajudar com isso.' })

    const broken = fakeClient([{ type: 'error', message: 'stream reset' }])
    await expect(collect(new OpenAICompanionModel(broken.client).stream(request, new AbortController().signal))).rejects.toMatchObject({
      code: 'ai_request_failed',
    })
  })

  it('maps a failure to start the stream (e.g. a wrong model id)', async () => {
    const client = {
      responses: {
        create: async () => {
          throw OpenAI.APIError.generate(404, { error: { message: 'model not found', code: 'model_not_found', param: 'model' } }, 'x', new Headers())
        },
      },
    } as unknown as OpenAI
    await expect(collect(new OpenAICompanionModel(client).stream(request, new AbortController().signal))).rejects.toMatchObject({
      code: 'ai_not_configured',
      details: { status: 404, code: 'model_not_found', param: 'model' },
    })
  })
})

describe('OpenAICompanionModel.complete (structured output)', () => {
  const structured: StructuredRequest = {
    model: 'chat-id',
    instructions: 'reflect',
    input: [{ role: 'user', content: 'x' }],
    reasoningEffort: 'low',
    maxOutputTokens: 900,
    schemaName: 'thread_reflection',
    schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
  }

  function answering(response: Record<string, unknown>) {
    const calls: { params: Record<string, unknown>; options: unknown }[] = []
    const client = {
      responses: {
        create: async (params: Record<string, unknown>, options: unknown) => {
          calls.push({ params, options })
          return response
        },
      },
    }
    return { client: client as unknown as OpenAI, calls }
  }

  it('asks for a strict JSON schema, privately, and parses the object', async () => {
    const { client, calls } = answering({
      status: 'completed',
      service_tier: 'default',
      output_text: '{"title":"Máscara causal"}',
      usage: { input_tokens: 500, output_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
    })
    const signal = new AbortController().signal
    const records: UsageRecord[] = []
    const result = await new OpenAICompanionModel(client, (r) => records.push(r)).complete(structured, signal)
    expect(records).toEqual([expect.objectContaining({ kind: 'structured', schema: 'thread_reflection', serviceTier: 'default' })])
    expect(result).toEqual({ output: { title: 'Máscara causal' }, usage: { inputTokens: 500, cachedInputTokens: 0, outputTokens: 20, reasoningTokens: 0 } })
    expect(calls[0]?.params).toMatchObject({
      model: 'chat-id',
      store: false,
      reasoning: { effort: 'low' },
      max_output_tokens: 900,
      text: { format: { type: 'json_schema', name: 'thread_reflection', schema: structured.schema, strict: true } },
    })
    expect(calls[0]?.options).toEqual({ signal })
  })

  it('turns an incomplete or unparseable answer into the clear message, with the reason in details', async () => {
    const cut = answering({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output_text: '{"ti' })
    await expect(new OpenAICompanionModel(cut.client).complete(structured)).rejects.toMatchObject({
      code: 'ai_request_failed',
      message: INCOMPLETE_MESSAGE,
      details: { reason: 'incomplete', incomplete: 'max_output_tokens', schema: 'thread_reflection' },
    })
    const empty = answering({ status: 'completed', output_text: '' })
    await expect(new OpenAICompanionModel(empty.client).complete(structured)).rejects.toMatchObject({
      message: INCOMPLETE_MESSAGE,
      details: { reason: 'invalid_json' },
    })
  })
})

describe('mapOpenAIError', () => {
  const apiError = (status: number, code?: string, param?: string) =>
    OpenAI.APIError.generate(status, { error: { message: 'x', ...(code ? { code } : {}), ...(param ? { param } : {}) } }, 'x', new Headers())

  it('maps provider statuses to the API vocabulary', () => {
    expect(mapOpenAIError(apiError(401))).toMatchObject({ code: 'ai_not_configured' })
    expect(mapOpenAIError(apiError(429))).toMatchObject({ code: 'rate_limited', retryable: true })
    expect(mapOpenAIError(apiError(500))).toMatchObject({ code: 'ai_request_failed', retryable: true })
  })

  it('does not offer a retry that cannot help, and keeps what the provider refused', () => {
    expect(mapOpenAIError(apiError(404, 'model_not_found', 'model'))).toMatchObject({ code: 'ai_not_configured', retryable: false })
    expect(mapOpenAIError(apiError(400, 'unsupported_parameter', 'reasoning.effort'))).toMatchObject({
      code: 'ai_request_failed',
      retryable: false,
      details: { status: 400, code: 'unsupported_parameter', param: 'reasoning.effort' },
    })
    expect(mapOpenAIError(apiError(429, 'insufficient_quota'))).toMatchObject({ code: 'ai_request_failed', retryable: false })
    expect(mapOpenAIError(new OpenAI.APIConnectionError({ message: 'offline' }))).toMatchObject({ code: 'ai_request_failed', retryable: true })
  })

  it('passes aborts and unrelated errors through', () => {
    const abort = new OpenAI.APIUserAbortError()
    expect(mapOpenAIError(abort)).toBe(abort)
    const other = new AppError('internal', 'x')
    expect(mapOpenAIError(other)).toBe(other)
  })
})
