/**
 * End-to-end smoke test against a running API with a real OPENAI_API_KEY.
 * Validates what unit/integration tests cover only with doubles: real embeddings +
 * HNSW retrieval, and real streaming turns with the configured OpenAI chat model.
 *
 *   pnpm --filter @lens/api smoke [youtube-url] [position m:ss]
 */
import { formatTimestamp, parseTimestamp } from '@lens/domain'
import { TurnEventSchema, type TurnEvent } from '@lens/schemas'

const API = process.env.LENS_API_URL ?? 'http://127.0.0.1:4010'
const url = process.argv[2] ?? 'https://www.youtube.com/watch?v=kCc8FmEb1nY'
const positionMs = parseTimestamp(process.argv[3] ?? '43:18') ?? 2_598_000
const headers = { 'x-lens-client': 'smoke', 'content-type': 'application/json' }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  if (!res.ok) throw new Error(`${method} ${path} → HTTP ${res.status}: ${await res.text()}`)
  return (await res.json()) as T
}

async function turn(sessionId: string, text: string): Promise<void> {
  const started = performance.now()
  const res = await fetch(`${API}/v1/sessions/${sessionId}/turns`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text, positionMs }),
  })
  if (!res.ok || !res.body) throw new Error(`turn failed: HTTP ${res.status} ${await res.text()}`)
  let buffer = ''
  let firstToken: number | null = null
  let answer = ''
  const decoder = new TextDecoder()
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const data = buffer.slice(0, boundary).split('\n').find((line) => line.startsWith('data: '))
      buffer = buffer.slice(boundary + 2)
      boundary = buffer.indexOf('\n\n')
      if (!data) continue
      const event: TurnEvent = TurnEventSchema.parse(JSON.parse(data.slice(6)))
      if (event.type === 'context.ready') {
        console.log(`  context: window ${formatTimestamp(event.window.fromMs)}–${formatTimestamp(event.window.toMs)}, ${event.related.length} related, ${event.retrievalMs} ms`)
      } else if (event.type === 'answer.delta') {
        firstToken ??= performance.now() - started
        answer += event.delta
      } else if (event.type === 'action') {
        console.log(`  action: ${JSON.stringify(event.action)}`)
      } else if (event.type === 'answer.done') {
        const m = event.message.metadata
        console.log(`  tokens in/cached/out: ${m.usage?.inputTokens}/${m.usage?.cachedInputTokens}/${m.usage?.outputTokens}, cost $${m.costUsd?.toFixed(6)}`)
      } else if (event.type === 'error') {
        throw new Error(`turn error ${event.code}: ${event.message}`)
      } else if (event.type === 'turn.completed') {
        console.log(`  latency: retrieval ${event.latency.retrievalMs} ms, TTFT ${event.latency.ttftMs} ms, total ${event.latency.totalMs} ms (client TTFT ${Math.round(firstToken ?? 0)} ms)`)
      }
    }
  }
  console.log(`  answer: ${answer}\n`)
}

const health = await call<{ ai: { configured: boolean; companionModel: string } }>('GET', '/health')
if (!health.ai.configured) {
  console.error('The API has no OPENAI_API_KEY. Set it in services/api/.env and restart the API.')
  process.exit(1)
}
console.log(`API ok, companion model ${health.ai.companionModel}`)

let video = await call<{ id: string; title: string; transcriptStatus: string; transcriptError: string | null }>('POST', '/v1/videos', { url })
if (video.transcriptStatus === 'embedding' && video.transcriptError) {
  video = await call('POST', `/v1/videos/${video.id}/transcript/retry`)
}
process.stdout.write(`Video "${video.title}": waiting for transcript`)
for (let i = 0; i < 120 && !['ready', 'unavailable', 'failed'].includes(video.transcriptStatus); i++) {
  await new Promise((resolve) => setTimeout(resolve, 1000))
  video = await call('GET', `/v1/videos/${video.id}`)
  process.stdout.write('.')
}
console.log(` ${video.transcriptStatus}`)
if (video.transcriptStatus !== 'ready') throw new Error(`transcript not ready: ${video.transcriptError}`)

const context = await call<{ semantic: { startMs: number; similarity: number; watched: boolean; text: string }[]; timings: Record<string, number> }>(
  'GET',
  `/v1/videos/${video.id}/context?positionMs=${positionMs}&q=${encodeURIComponent('self-attention queries keys and values')}`,
)
console.log('Semantic search "self-attention queries keys and values":', context.timings)
for (const hit of context.semantic.slice(0, 3)) {
  console.log(`  ${formatTimestamp(hit.startMs)} sim=${hit.similarity.toFixed(3)} ${hit.watched ? 'watched' : 'ahead'}  ${hit.text.slice(0, 90)}…`)
}

const session = await call<{ id: string }>('POST', '/v1/sessions', { videoId: video.id })

// Voice round trip: TTS speaks a question, transcription must hear the terminology back.
const spoken = 'Qual a diferença entre RBAC e ABAC nesse trecho?'
const ttsStarted = performance.now()
const speech = await fetch(`${API}/v1/voice/speech`, { method: 'POST', headers, body: JSON.stringify({ text: spoken }) })
if (!speech.ok) throw new Error(`speech failed: HTTP ${speech.status} ${await speech.text()}`)
const mp3 = new Uint8Array(await speech.arrayBuffer())
console.log(`\nTTS: ${mp3.length} bytes in ${Math.round(performance.now() - ttsStarted)} ms`)
const form = new FormData()
form.append('sessionId', session.id)
form.append('positionMs', String(positionMs))
form.append('audio', new Blob([mp3], { type: 'audio/mpeg' }), 'question.mp3')
const heard = await fetch(`${API}/v1/voice/transcriptions`, { method: 'POST', headers: { 'x-lens-client': 'smoke' }, body: form })
if (!heard.ok) throw new Error(`transcription failed: HTTP ${heard.status} ${await heard.text()}`)
const transcript = (await heard.json()) as { text: string; durationMs: number }
console.log(`Transcription (${transcript.durationMs} ms): "${transcript.text}"`)
if (!/RBAC/i.test(transcript.text) || !/ABAC/i.test(transcript.text)) throw new Error('transcription lost the domain terms')
console.log(`\nTurns at ${formatTimestamp(positionMs)}:`)
for (const text of ['o que ele quis dizer com isso?', 'me dá um exemplo', 'discorda de mim: acho que atenção é só uma média ponderada']) {
  console.log(`> ${text}`)
  await turn(session.id, text)
}
console.log('Smoke test passed.')
