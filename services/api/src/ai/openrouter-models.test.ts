import OpenAI from 'openai'
import { describe, expect, it } from 'vitest'
import { AppError } from '../lib/errors'
import type { ModelEvent, ModelRequest } from './companion-model'
import { INCOMPLETE_MESSAGE, mapOpenRouterError, OpenRouterChatModel, parseJsonContent, toChatMessages } from './openrouter-models'

const request: ModelRequest = {
  model: 'dots-studio/dots-3-note-preview:free',
  instructions: 'be brief',
  input: [
    { role: 'user', content: '(at 2:30) o que é RBAC?' },
    { role: 'assistant', content: 'Controle por papéis.' },
    { role: 'developer', content: '<lens_context>…</lens_context>' },
    { role: 'user', content: 'não entendi isso' },
  ],
  tools: [{ name: 'seek_video', description: 'seek', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } }],
  reasoningEffort: 'medium',
  verbosity: 'low',
  maxOutputTokens: 700,
}

function fakeClient(result: unknown) {
  const calls: Record<string, unknown>[] = []
  const client = {
    chat: {
      completions: {
        create: async (params: Record<string, unknown>) => {
          calls.push(params)
          if (Array.isArray(result)) {
            return (async function* () {
              for (const chunk of result) yield chunk
            })()
          }
          return result
        },
      },
    },
  }
  return { client: client as unknown as OpenAI, calls }
}

async function collect(iterable: AsyncIterable<ModelEvent>) {
  const events: ModelEvent[] = []
  for await (const event of iterable) events.push(event)
  return events
}

const options = { fallbackModels: ['qwen/qwen3.8-27b:free'], dataCollection: 'deny' as const }

describe('OpenRouter adapter (ADR-015)', () => {
  it('folds the per-turn context into the question: open models reject mid-conversation system messages', () => {
    expect(toChatMessages('be brief', request.input)).toEqual([
      { role: 'system', content: 'be brief' },
      { role: 'user', content: '(at 2:30) o que é RBAC?' },
      { role: 'assistant', content: 'Controle por papéis.' },
      { role: 'user', content: '<lens_context>…</lens_context>\n\nnão entendi isso' },
    ])
  })

  it('streams text, assembles fragmented tool calls and routes privately with fallbacks', async () => {
    const { client, calls } = fakeClient([
      { choices: [{ delta: { content: 'Nesse ' }, finish_reason: null }] },
      { choices: [{ delta: { content: 'trecho…', tool_calls: [{ index: 0, id: 'call_1', function: { name: 'seek_video', arguments: '{"time"' } }] }, finish_reason: null }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"2:28"}' } }] }, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 900, completion_tokens: 40 } },
    ])
    const events = await collect(new OpenRouterChatModel(client, options).stream(request, new AbortController().signal))
    expect(events).toEqual([
      { type: 'text_delta', delta: 'Nesse ' },
      { type: 'text_delta', delta: 'trecho…' },
      { type: 'tool_call', callId: 'call_1', name: 'seek_video', arguments: '{"time":"2:28"}' },
      { type: 'completed', usage: { inputTokens: 900, cachedInputTokens: 0, outputTokens: 40 }, truncated: false },
    ])
    const params = calls[0] as Record<string, unknown>
    expect(params).toMatchObject({
      models: ['dots-studio/dots-3-note-preview:free', 'qwen/qwen3.8-27b:free'],
      reasoning: { effort: 'medium', exclude: true },
      provider: { require_parameters: true, data_collection: 'deny' },
      tool_choice: 'auto',
      stream: true,
    })
    // Reasoning tokens count against max_tokens on these models.
    expect(params.max_tokens).toBe(700 + 2_048)
    expect((params.tools as { function: { strict: boolean } }[])[0]?.function.strict).toBe(true)
  })

  it('marks answers cut by the token limit as truncated', async () => {
    const { client } = fakeClient([{ choices: [{ delta: { content: 'Resposta lon' }, finish_reason: 'length' }] }])
    const events = await collect(new OpenRouterChatModel(client, options).stream({ ...request, tools: [] }, new AbortController().signal))
    expect(events.at(-1)).toMatchObject({ type: 'completed', truncated: true })
  })

  it('returns schema-constrained JSON, even when the model fences it', async () => {
    const { client, calls } = fakeClient({
      choices: [{ finish_reason: 'stop', message: { content: '```json\n{"title":"RBAC"}\n```' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    })
    const result = await new OpenRouterChatModel(client, options).complete({
      model: 'dots-studio/dots-3-note-preview:free',
      instructions: 'summarize',
      input: [{ role: 'user', content: 'x' }],
      reasoningEffort: 'none',
      maxOutputTokens: 300,
      schemaName: 'thread_reflection',
      schema: { type: 'object' },
    })
    expect(result.output).toEqual({ title: 'RBAC' })
    expect(calls[0]).toMatchObject({ response_format: { type: 'json_schema', json_schema: { name: 'thread_reflection', strict: true } }, max_tokens: 1_500 })
    expect(parseJsonContent(' {"a":1} ')).toEqual({ a: 1 })
  })

  it('tells the user plainly when a structured answer is cut off, keeping the reason for the log', async () => {
    const { client } = fakeClient({ choices: [{ finish_reason: 'length', message: { content: '  \n\n  \n\n' } }], usage: { completion_tokens: 7274 } })
    const failure = await new OpenRouterChatModel(client, options)
      .complete({ model: 'm', instructions: 'x', input: [], reasoningEffort: 'low', maxOutputTokens: 100, schemaName: 'quiz', schema: {} })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AppError)
    expect((failure as AppError).message).toBe(INCOMPLETE_MESSAGE)
    expect((failure as AppError).message).not.toMatch(/length|estruturada/)
    expect((failure as AppError).details).toMatchObject({ reason: 'length', schema: 'quiz', outputTokens: 7274 })
  })

  it('explains the free daily limit apart from a busy model', () => {
    const daily = mapOpenRouterError(new OpenAI.APIError(429, { message: 'Rate limit exceeded: free-models-per-day' }, 'Rate limit exceeded: free-models-per-day', new Headers()))
    const busy = mapOpenRouterError(new OpenAI.APIError(429, { message: 'temporarily rate-limited upstream' }, 'temporarily rate-limited upstream', new Headers()))
    expect(daily).toBeInstanceOf(AppError)
    expect((daily as AppError).message).toMatch(/diário/)
    expect((busy as AppError).message).toMatch(/congestionado/)
  })
})
