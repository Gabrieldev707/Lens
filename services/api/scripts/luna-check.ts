/**
 * Luna provider check: the first real calls once OPENAI_API_KEY exists (ADR-018,
 * docs/VALIDATION.md "Luna Provider Validation"). Steps run in order and stop at the first
 * failure, so a wrong id or parameter costs one call, not six. Nothing here goes to OpenRouter.
 *
 *   pnpm --filter @lens/api luna-check                   # all steps
 *   pnpm --filter @lens/api luna-check -- --until=tool   # stop after a step
 *   pnpm --filter @lens/api luna-check -- --only=lens    # one step
 *
 * connection  model lookups for the chat and embedding ids (no tokens)
 * minimal     one minimal non-streamed answer (reasoning effort none)
 * stream      one short streamed answer with LENS's direct-mode parameters
 * structured  one strict JSON-schema answer
 * tool        one answer that should call seek_video
 * embedding   one embedding, checked against vector(1536)
 * lens        one real LENS turn (+ its reflection) through the running API, which must be
 *             started with LENS_AI_PROVIDER=openai and, for this round, LENS_EMBEDDINGS=off
 */
import { formatTimestamp, parseTimestamp } from '@lens/domain'
import { TurnEventSchema } from '@lens/schemas'
import OpenAI from 'openai'
import type { ModelEvent, ModelRequest } from '../src/ai/companion-model'
import { OpenAIEmbeddingProvider } from '../src/ai/embeddings'
import { OpenAICompanionModel } from '../src/ai/openai-models'
import { estimateCostUsd, loadAiConfig, MAX_OUTPUT_TOKENS_BY_MODE, REASONING_BY_MODE, type TokenUsage } from '../src/config/ai'
import { loadEnv } from '../src/config/env'
import { interpretSeek, SEEK_VIDEO_TOOL } from '../src/modules/companion/tools'

const STEPS = ['connection', 'minimal', 'stream', 'structured', 'tool', 'embedding', 'lens'] as const
type Step = (typeof STEPS)[number]

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] as Step | undefined
const only = arg('only')
const until = arg('until') ?? 'lens'
if ((only && !STEPS.includes(only)) || !STEPS.includes(until)) {
  console.error(`Steps: ${STEPS.join(', ')}`)
  process.exit(2)
}
const planned = only ? [only] : STEPS.slice(0, STEPS.indexOf(until) + 1)

const env = loadEnv()
if (!env.OPENAI_API_KEY || !env.OPENAI_CHAT_MODEL) {
  console.error('Set OPENAI_API_KEY and OPENAI_CHAT_MODEL in services/api/.env first (no call was made).')
  process.exit(1)
}
const ai = loadAiConfig({ ...env, LENS_AI_PROVIDER: 'openai' })
const chatModel = ai.models.companion
const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0, timeout: 60_000 })
const model = new OpenAICompanionModel(client)
const API = process.env.LENS_API_URL ?? 'http://127.0.0.1:4010'
const VIDEO_URL = process.env.LUNA_CHECK_VIDEO ?? 'https://www.youtube.com/watch?v=kCc8FmEb1nY'
const POSITION_MS = parseTimestamp(process.env.LUNA_CHECK_AT ?? '43:14') ?? 2_594_000

const results: { step: Step; ok: boolean; note: string }[] = []
const ms = (since: number) => `${Math.round(performance.now() - since)} ms`
const cost = (usage: TokenUsage) => {
  const usd = estimateCostUsd(chatModel, usage, ai.pricing)
  const reasoning = usage.reasoningTokens === undefined ? 'n/a' : usage.reasoningTokens
  return `tokens in/cached/out/reasoning ${usage.inputTokens}/${usage.cachedInputTokens}/${usage.outputTokens}/${reasoning}${usd === null ? '' : `, ~$${usd.toFixed(6)}`}`
}

/** Streams one request and reports first token, total time, text, tool calls and usage. */
async function streamOnce(request: ModelRequest) {
  const started = performance.now()
  let ttft: string | null = null
  let text = ''
  const calls: Extract<ModelEvent, { type: 'tool_call' }>[] = []
  let done: Extract<ModelEvent, { type: 'completed' }> | null = null
  for await (const event of model.stream(request, new AbortController().signal)) {
    if (event.type === 'text_delta') {
      ttft ??= ms(started)
      text += event.delta
    } else if (event.type === 'tool_call') calls.push(event)
    else done = event
  }
  return { ttft, total: ms(started), text, calls, done }
}

const base = (input: ModelRequest['input'], tools: ModelRequest['tools']): ModelRequest => ({
  model: chatModel,
  instructions: 'You are a study companion. Answer in Brazilian Portuguese, in one short sentence.',
  input,
  tools,
  reasoningEffort: REASONING_BY_MODE.direct,
  verbosity: 'low',
  maxOutputTokens: MAX_OUTPUT_TOKENS_BY_MODE.direct,
  promptCacheKey: 'lens:luna-check',
})

const run: Record<Step, () => Promise<string>> = {
  async connection() {
    const chat = await client.models.retrieve(chatModel)
    const embedding = await client.models.retrieve(ai.models.embedding)
    return `chat "${chat.id}" and embedding "${embedding.id}" exist for this key`
  },
  async minimal() {
    const started = performance.now()
    const response = await client.responses.create({
      model: chatModel,
      input: 'Responda apenas: ok',
      reasoning: { effort: 'none' },
      max_output_tokens: 16,
      store: false,
    })
    const usage = response.usage
    const note = cost({
      inputTokens: usage?.input_tokens ?? 0,
      cachedInputTokens: usage?.input_tokens_details.cached_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      reasoningTokens: usage?.output_tokens_details.reasoning_tokens,
    })
    if (!response.output_text.trim()) throw new Error(`no text (status ${response.status})`)
    return `${ms(started)}, status ${response.status}, tier ${response.service_tier ?? 'n/a'}, ${note} — "${response.output_text.trim()}"`
  },
  async stream() {
    const r = await streamOnce(base([{ role: 'user', content: 'Em uma frase: o que é uma máscara causal?' }], []))
    if (!r.text.trim()) throw new Error('no text streamed')
    if (!r.done) throw new Error('stream ended without completion')
    return `TTFT ${r.ttft}, total ${r.total}${r.done.truncated ? ' (truncated)' : ''}, ${cost(r.done.usage)} — "${r.text.trim()}"`
  },
  async structured() {
    const started = performance.now()
    const { output, usage } = await model.complete({
      model: ai.models.reflection,
      instructions: 'Return the requested JSON object.',
      input: [{ role: 'user', content: 'Dê um título curto para uma conversa sobre máscara causal e uma confiança entre 0 e 1.' }],
      reasoningEffort: 'none',
      maxOutputTokens: 400,
      schemaName: 'luna_check',
      schema: {
        type: 'object',
        properties: { title: { type: 'string' }, confidence: { type: 'number' } },
        required: ['title', 'confidence'],
        additionalProperties: false,
      },
    })
    const parsed = output as { title?: unknown; confidence?: unknown }
    if (typeof parsed.title !== 'string' || typeof parsed.confidence !== 'number') throw new Error(`unexpected shape: ${JSON.stringify(output)}`)
    return `${ms(started)}, ${cost(usage)} — ${JSON.stringify(output)}`
  },
  async tool() {
    const r = await streamOnce(
      base(
        [
          { role: 'developer', content: 'Video duration 10:00. Current position 0:30.' },
          { role: 'user', content: 'Me leva para 1:05, por favor.' },
        ],
        [SEEK_VIDEO_TOOL],
      ),
    )
    const call = r.calls[0]
    if (!call) throw new Error(`no tool call (text: "${r.text.trim()}")`)
    const result = interpretSeek(call, { durationMs: 600_000 })
    if (!result.ok) throw new Error(`invalid seek_video call: ${result.error} (${call.arguments})`)
    return `${r.total}, ${r.done ? cost(r.done.usage) : 'no usage'} — ${JSON.stringify(result.action)}`
  },
  async embedding() {
    const started = performance.now()
    const provider = new OpenAIEmbeddingProvider(client, ai.models.embedding, ai.embeddingDimensions)
    const [vector = []] = await provider.embed(['máscara causal em transformers'])
    const norm = Math.hypot(...vector)
    return `${ms(started)}, ${vector.length} dimensions (schema vector(${ai.embeddingDimensions})), norm ${norm.toFixed(3)}`
  },
  async lens() {
    const headers = { 'x-lens-client': 'luna-check', 'content-type': 'application/json' }
    const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const res = await fetch(`${API}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      if (!res.ok) throw new Error(`${method} ${path} → HTTP ${res.status}: ${await res.text()}`)
      return (await res.json()) as T
    }
    const health = await call<{ ai: { configured: boolean; companionModel: string } }>('GET', '/health')
    if (!health.ai.configured || health.ai.companionModel !== chatModel) {
      throw new Error(`the API is not answering with ${chatModel} (it reports "${health.ai.companionModel}"); restart it with LENS_AI_PROVIDER=openai`)
    }
    const video = await call<{ id: string; transcriptStatus: string }>('POST', '/v1/videos', { url: VIDEO_URL })
    if (!['ready', 'embedding'].includes(video.transcriptStatus)) throw new Error(`transcript not usable yet: ${video.transcriptStatus}`)
    const session = await call<{ id: string }>('POST', '/v1/sessions', { videoId: video.id })
    const res = await fetch(`${API}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'O que ele quis dizer com isso?', positionMs: POSITION_MS }),
    })
    if (!res.ok || !res.body) throw new Error(`turn failed: HTTP ${res.status} ${await res.text()}`)
    const notes: string[] = []
    let buffer = ''
    const decoder = new TextDecoder()
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true })
      for (let cut = buffer.indexOf('\n\n'); cut !== -1; cut = buffer.indexOf('\n\n')) {
        const data = buffer.slice(0, cut).split('\n').find((line) => line.startsWith('data: '))
        buffer = buffer.slice(cut + 2)
        if (!data) continue
        const event = TurnEventSchema.parse(JSON.parse(data.slice(6)))
        if (event.type === 'context.ready') notes.push(`window ${formatTimestamp(event.window.fromMs)}–${formatTimestamp(event.window.toMs)}`)
        else if (event.type === 'error') throw new Error(`turn error ${event.code}: ${event.message}`)
        else if (event.type === 'answer.done') {
          const m = event.message.metadata
          notes.push(`answer "${event.message.text.slice(0, 160)}…"`, `refs ${(m.references ?? []).map((r) => formatTimestamp(r.startMs)).join(', ') || 'none'}`)
          if (m.usage) notes.push(cost(m.usage))
        } else if (event.type === 'thread.updated') notes.push(`reflection ok: "${event.thread.title}"`)
        else if (event.type === 'thread.stale') notes.push('reflection FAILED (thread stale)')
        else if (event.type === 'turn.completed') notes.push(`TTFT ${event.latency.ttftMs} ms, answer ${event.latency.totalMs} ms`)
      }
    }
    return notes.join(' | ')
  },
}

console.log(`Luna check — chat "${chatModel}", embedding "${ai.models.embedding}"; steps: ${planned.join(' → ')}`)
for (const step of planned) {
  try {
    const note = await run[step]()
    results.push({ step, ok: true, note })
    console.log(`PASS ${step}: ${note}`)
  } catch (error) {
    const detail = error instanceof Error ? `${error.message}${'details' in error ? ` ${JSON.stringify((error as { details: unknown }).details)}` : ''}` : String(error)
    results.push({ step, ok: false, note: detail })
    console.log(`FAIL ${step}: ${detail}`)
    break
  }
}
const skipped = planned.slice(results.length)
if (skipped.length > 0) console.log(`not run: ${skipped.join(', ')}`)
// exitCode, not process.exit(): exiting while sockets close trips a libuv assertion on Windows.
process.exitCode = results.every((r) => r.ok) && skipped.length === 0 ? 0 : 1
