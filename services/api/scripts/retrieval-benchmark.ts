/**
 * Retrieval benchmark (Etapa 3.1): runs bench/retrieval.json against the dev database through
 * the official search functions, with no threshold, and scores thresholds and selection rules
 * offline. Query vectors are cached in .cache/, so only the first run calls the embeddings API.
 *
 *   pnpm --filter @lens/api bench:retrieval
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { formatTimestamp, parseTimestamp, semanticQuery } from '@lens/domain'
import OpenAI from 'openai'
import { OpenAIEmbeddingProvider } from '../src/ai/embeddings'
import { loadAiConfig, MEMORY_THRESHOLDS, RETRIEVAL_POLICY } from '../src/config/ai'
import { loadEnv } from '../src/config/env'
import { createPool } from '../src/db/pool'
import { DEICTIC_QUERY_TAIL_MS, tailText } from '../src/modules/companion/context'
import { selectContext } from '../src/modules/companion/selection'
import { PgVectorMemoryStore, type MemoryHit } from '../src/modules/memory/store'
import { semanticTranscriptSearch, temporalWindow, type ChunkHit } from '../src/modules/retrieval/transcript'
import { LOCAL_USER_ID } from '../src/modules/users/current-user'

interface Query {
  id: string
  category: 'A' | 'B' | 'C' | 'D' | 'E'
  lang: string
  query: string
  expected: number[]
  otherSegment?: number[]
  at?: string
  memories?: { required?: string; acceptable?: string }
  note?: string
}
interface Dataset {
  videoSourceId: string
  memorySets: Record<string, string[]>
  queries: Query[]
}

const dataset = JSON.parse(readFileSync(new URL('../bench/retrieval.json', import.meta.url), 'utf8')) as Dataset
const env = loadEnv()
const ai = loadAiConfig(env)
const db = createPool(env.DATABASE_URL, { max: 2 })

// Query vectors, cached by model and text: reruns are free and reproducible.
const cacheDir = new URL('../.cache/', import.meta.url)
const cacheFile = new URL('bench-embeddings.json', cacheDir)
mkdirSync(cacheDir, { recursive: true })
let cache: Record<string, number[]> = {}
try {
  cache = JSON.parse(readFileSync(cacheFile, 'utf8')) as Record<string, number[]>
} catch {
  cache = {}
}
let calls = 0
let tokens = 0
const provider = new OpenAIEmbeddingProvider(new OpenAI({ apiKey: env.OPENAI_API_KEY ?? '', maxRetries: 1 }), ai.models.embedding, ai.embeddingDimensions, (r) => {
  calls++
  tokens += r.usage.inputTokens
})
async function embed(text: string): Promise<number[]> {
  const key = createHash('sha1').update(`${ai.models.embedding}\n${text}`).digest('hex')
  const cached = cache[key]
  if (cached) return cached
  const [vector = []] = await provider.embed([text])
  cache[key] = vector
  return vector
}

const { rows } = await db.query<{ id: string }>('SELECT id FROM videos WHERE source_id = $1', [dataset.videoSourceId])
const videoId = rows[0]?.id
if (!videoId) throw new Error('benchmark video not in the database')
const memoryStore = new PgVectorMemoryStore(db, null)
const set = (name?: string) => (name ? (dataset.memorySets[name] ?? []) : [])

interface Scored {
  q: Query
  chunks: { seq: number; startMs: number; similarity: number }[]
  memories: { id: string; similarity: number; origin: string; type: string }[]
  /** The raw hits, for running the adopted selection itself. */
  hits: ChunkHit[]
  memoryHits: MemoryHit[]
}
const scored: Scored[] = []
const deictic: { q: Query; before: number | null; after: number | null; source: string; beforeTop: string; afterTop: string }[] = []

const rank = (hits: readonly { seq: number }[], expected: readonly number[]) => {
  const i = hits.findIndex((h) => expected.includes(h.seq))
  return i === -1 ? null : i + 1
}
const top = (hits: readonly ChunkHit[]) => hits.slice(0, 3).map((h) => `${formatTimestamp(h.startMs)}(${h.similarity.toFixed(2)})`).join(' ')

for (const q of dataset.queries) {
  if (q.category !== 'E') {
    const vector = await embed(q.query)
    const chunks = await semanticTranscriptSearch(db, videoId, vector, { k: 10, minSimilarity: 0 })
    const memories = await memoryStore.semanticSearch({
      userId: LOCAL_USER_ID,
      embedding: vector,
      scopes: [{ scope: 'video', scopeId: videoId }, { scope: 'global' }],
      k: 20,
      minSimilarity: 0,
    })
    scored.push({
      q,
      chunks: chunks.map((c) => ({ seq: c.seq, startMs: c.startMs, similarity: c.similarity })),
      memories: memories.map((m) => ({ id: m.id, similarity: m.similarity, origin: m.origin, type: m.memoryType })),
      hits: chunks,
      memoryHits: memories,
    })
    continue
  }
  // Deictic: the old query glued the last 45 s onto the question; the new one keeps the question.
  const positionMs = parseTimestamp(q.at ?? '0:00') ?? 0
  const window = await temporalWindow(db, videoId, positionMs, { beforeMs: 120_000, afterMs: 10_000 })
  const tail = tailText(window.segments, positionMs, DEICTIC_QUERY_TAIL_MS)
  const outside = (hits: ChunkHit[]) => hits.filter((h) => h.endMs < window.fromMs || h.startMs > window.toMs)
  const before = outside(await semanticTranscriptSearch(db, videoId, await embed(`${q.query}\n${tail}`), { k: 10, minSimilarity: 0 }))
  const chosen = semanticQuery(q.query, tail)
  const after = outside(await semanticTranscriptSearch(db, videoId, await embed(chosen.text), { k: 10, minSimilarity: 0 }))
  deictic.push({ q, before: rank(before, q.expected), after: rank(after, q.expected), source: chosen.source, beforeTop: top(before), afterTop: top(after) })
}
writeFileSync(cacheFile, JSON.stringify(cache))

// ── Per-query table ──────────────────────────────────────────────────────────────────────
console.log('## Per query (raw top-5, no threshold)\n')
console.log('| id | cat | expected rank | top-5 (m:ss sim; * = expected, ! = other segment) | best memory (sim, relevant?) |')
console.log('|---|---|---|---|---|')
for (const { q, chunks, memories } of scored) {
  const top5 = chunks
    .slice(0, 5)
    .map((c) => `${formatTimestamp(c.startMs)} ${c.similarity.toFixed(3)}${q.expected.includes(c.seq) ? '*' : q.otherSegment?.includes(c.seq) ? '!' : ''}`)
    .join(', ')
  const relevant = [...set(q.memories?.required), ...set(q.memories?.acceptable)]
  const best = memories[0]
  const bestLabel = best ? `${best.similarity.toFixed(3)} ${relevant.some((p) => best.id.startsWith(p)) ? 'yes' : 'no'}` : '—'
  console.log(`| ${q.id} | ${q.category} | ${rank(chunks, q.expected) ?? '—'} | ${top5} | ${bestLabel} |`)
}

// ── Thresholds ──────────────────────────────────────────────────────────────────────────
const RELATED_LIMIT = 4
function chunkMetrics(threshold: number, margin: number) {
  let hit1 = 0
  let hit3 = 0
  let relevantQueries = 0
  let falsePositives = 0
  let otherSegment = 0
  let irrelevantCrossing = 0
  let irrelevantFp = 0
  let sent = 0
  for (const { q, chunks } of scored) {
    const best = chunks[0]?.similarity ?? 0
    const kept = chunks.filter((c) => c.similarity >= threshold && c.similarity >= best - margin).slice(0, RELATED_LIMIT)
    sent += kept.length
    if (q.expected.length === 0) {
      if (kept.length > 0) irrelevantCrossing++
      irrelevantFp += kept.length
      continue
    }
    relevantQueries++
    if (kept[0] && q.expected.includes(kept[0].seq)) hit1++
    if (kept.slice(0, 3).some((c) => q.expected.includes(c.seq))) hit3++
    for (const c of kept) {
      if (q.expected.includes(c.seq)) continue
      falsePositives++
      if (q.otherSegment?.includes(c.seq)) otherSegment++
    }
  }
  return {
    recall1: hit1 / relevantQueries,
    recall3: hit3 / relevantQueries,
    falsePositives,
    otherSegment,
    irrelevantCrossing,
    irrelevantFp,
    sent,
  }
}

console.log(`\n## Transcript chunks (top-${RELATED_LIMIT} after rules; ${scored.filter((s) => s.q.expected.length > 0).length} relevant + ${scored.filter((s) => s.q.expected.length === 0).length} unrelated queries)\n`)
console.log('| rule | recall@1 | recall@3 | false positives (of which other segment) | unrelated queries crossing | chunks sent |')
console.log('|---|---|---|---|---|---|')
for (const threshold of [0.2, 0.25, 0.3, 0.35, 0.4]) {
  for (const margin of [1, 0.1, 0.06]) {
    const m = chunkMetrics(threshold, margin)
    const rule = `≥ ${threshold.toFixed(2)}${margin < 1 ? `, within ${margin.toFixed(2)} of best` : ''}`
    console.log(
      `| ${rule} | ${(m.recall1 * 100).toFixed(0)}% | ${(m.recall3 * 100).toFixed(0)}% | ${m.falsePositives} (${m.otherSegment}) | ${m.irrelevantCrossing}/9 (${m.irrelevantFp} chunks) | ${m.sent} |`,
    )
  }
}

function memoryMetrics(threshold: number, margin: number, limit: number) {
  let required = 0
  let found = 0
  let falsePositives = 0
  let irrelevantCrossing = 0
  let sent = 0
  for (const { q, memories } of scored) {
    const best = memories[0]?.similarity ?? 0
    const kept = memories.filter((m) => m.similarity >= threshold && m.similarity >= best - margin).slice(0, limit)
    sent += kept.length
    const req = set(q.memories?.required)
    const ok = [...req, ...set(q.memories?.acceptable)]
    const isOk = (id: string) => ok.some((p) => id.startsWith(p))
    if (req.length > 0) {
      required++
      if (kept.some((m) => req.some((p) => m.id.startsWith(p)))) found++
    }
    const bad = kept.filter((m) => !isOk(m.id)).length
    falsePositives += bad
    if (q.expected.length === 0 && kept.length > 0) irrelevantCrossing++
  }
  return { recall: found / required, required, falsePositives, irrelevantCrossing, sent }
}

console.log('\n## Memories (all memories of the dev database; labels in bench/retrieval.json)\n')
console.log('| rule | queries needing a memory that got one | memory false positives | unrelated queries crossing | memories sent |')
console.log('|---|---|---|---|---|')
for (const threshold of [0.3, 0.35, 0.4, 0.45, 0.5]) {
  for (const [margin, limit] of [
    [1, 4],
    [0.08, 2],
  ] as const) {
    const m = memoryMetrics(threshold, margin, limit)
    const rule = `≥ ${threshold.toFixed(2)}, top ${limit}${margin < 1 ? `, within ${margin.toFixed(2)} of best` : ''}`
    console.log(`| ${rule} | ${m.recall === m.recall ? `${Math.round(m.recall * m.required)}/${m.required}` : '—'} | ${m.falsePositives} | ${m.irrelevantCrossing}/9 | ${m.sent} |`)
  }
}

// ── The adopted policy, run through selectContext itself (what a turn sends) ────────────
{
  let hit1 = 0
  let hit3 = 0
  let relevant = 0
  let falsePositives = 0
  let crossing = 0
  let sentChunks = 0
  let memoryNeeded = 0
  let memoryFound = 0
  let memoryFp = 0
  let memoryCrossing = 0
  let sentMemories = 0
  for (const { q, hits, memoryHits } of scored) {
    // As fetched by a turn: transcript k=8 from its floor, memories k=6 from the older floor.
    const candidates = hits.filter((h) => h.similarity >= RETRIEVAL_POLICY.transcript.minSimilarity).slice(0, 8)
    const memories = memoryHits.filter((m) => m.similarity >= MEMORY_THRESHOLDS.contextRecall).slice(0, 6)
    const selection = selectContext({ window: { fromMs: -2, toMs: -1 }, transcript: candidates, memories, hypotheses: [], openQuestions: [] })
    const kept = [...selection.transcript].sort((a, b) => b.similarity - a.similarity)
    sentChunks += kept.length
    sentMemories += selection.memories.length
    const req = set(q.memories?.required)
    const ok = [...req, ...set(q.memories?.acceptable)]
    if (req.length > 0) {
      memoryNeeded++
      if (selection.memories.some((m) => req.some((p) => m.id.startsWith(p)))) memoryFound++
    }
    memoryFp += selection.memories.filter((m) => !ok.some((p) => m.id.startsWith(p))).length
    if (q.expected.length === 0) {
      if (kept.length > 0) crossing++
      if (selection.memories.length > 0) memoryCrossing++
      falsePositives += kept.length
      continue
    }
    relevant++
    if (kept[0] && q.expected.includes(kept[0].seq)) hit1++
    if (kept.slice(0, 3).some((c) => q.expected.includes(c.seq))) hit3++
    falsePositives += kept.filter((c) => !q.expected.includes(c.seq)).length
  }
  console.log('\n## Adopted policy (selectContext, RETRIEVAL_POLICY)\n')
  console.log('| | recall@1 | recall@3 | false positives | unrelated queries crossing | items sent |')
  console.log('|---|---|---|---|---|---|')
  console.log(`| transcript | ${((hit1 / relevant) * 100).toFixed(0)}% | ${((hit3 / relevant) * 100).toFixed(0)}% | ${falsePositives} | ${crossing}/9 | ${sentChunks} |`)
  console.log(`| memories | ${memoryFound}/${memoryNeeded} needed found | — | ${memoryFp} | ${memoryCrossing}/9 | ${sentMemories} |`)
}

// ── Deictic questions ───────────────────────────────────────────────────────────────────
console.log('\n## Deictic questions: rank of the expected part outside the window (before → after)\n')
console.log('| id | question | at | query used now | before (question + last 45 s) | after | top-3 after |')
console.log('|---|---|---|---|---|---|---|')
for (const d of deictic) {
  console.log(`| ${d.q.id} | ${d.q.query} | ${d.q.at} | ${d.source} | ${d.before ?? '—'} | ${d.after ?? '—'} | ${d.afterTop} |`)
}

// ── Raw distribution, to see where relevant and unrelated scores meet ───────────────────
const firstRelevant = scored.filter((s) => s.q.expected.length > 0).map((s) => s.chunks.find((c) => s.q.expected.includes(c.seq))?.similarity ?? 0)
const bestUnrelated = scored.filter((s) => s.q.expected.length === 0).map((s) => s.chunks[0]?.similarity ?? 0)
const fmt = (xs: number[]) => xs.sort((a, b) => a - b).map((x) => x.toFixed(3)).join(' ')
console.log(`\nbest expected chunk per relevant query: ${fmt(firstRelevant)}`)
console.log(`best chunk per unrelated query:        ${fmt(bestUnrelated)}`)
console.log(`\nembedding calls this run: ${calls} (${tokens} tokens); cached vectors: ${Object.keys(cache).length}`)
await db.end()
