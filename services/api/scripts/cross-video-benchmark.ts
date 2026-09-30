/**
 * Cross-video retrieval benchmark (Etapa 3.2, hermetic since the pre-dogfood stabilization): runs
 * bench/cross-video.json through the official layered search (searchHere / searchElsewhere) and
 * scores the cross-video selection policy offline.
 *
 * It reads nothing from the dev database: a throwaway database is created, migrated and filled
 * from bench/cross-video-state.json.gz — the study state Etapa 3.2 measured (frozen by
 * scripts/cross-video-snapshot.ts) and the vectors of every dataset text — then dropped. Vector
 * search there is exact (the HNSW indexes are dropped): at this size HNSW finds the exact
 * neighbors anyway, and exact search cannot vary with how an index happened to be built. No
 * embeddings API call is made; a dataset text without a frozen vector stops the run.
 *
 *   pnpm --filter @lens/api bench:cross-video
 */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { formatTimestamp } from '@lens/domain'
import { RETRIEVAL_POLICY, type RetrievalPolicy } from '../src/config/ai'
import { loadEnv } from '../src/config/env'
import { migrate } from '../src/db/migrate'
import { createPool } from '../src/db/pool'
import { toVectorLiteral } from '../src/db/vector'
import { layeredCandidates, searchElsewhere, searchHere } from '../src/modules/companion/context'
import { selectContext, type Selection, type SelectionInput } from '../src/modules/companion/selection'
import { PgVectorMemoryStore } from '../src/modules/memory/store'
import { LOCAL_USER_ID } from '../src/modules/users/current-user'

interface Query {
  id: string
  dir: 1 | 2
  category: 'A' | 'B' | 'C' | 'D' | 'E' | 'F'
  lang: string
  query: string
  current: number[]
  currentAcceptable?: number[]
  cross: number[]
  items?: string | string[]
  earlier?: string
  note?: string
}
interface Dataset {
  videos: { GPT: string; MM: string }
  fixture: {
    studiedSession: { video: 'MM'; positionMs: number }
    memories: { key: string; type: string; origin: string; atMs: number; content: string }[]
    hypotheses: { key: string; status: string; atMs: number; statement: string }[]
    openQuestions: { key: string; atMs: number; question: string }[]
    threads: { key: string; title: string; summary: string }[]
  }
  itemSets: Record<string, string[]>
  queries: Query[]
}
interface FrozenState {
  cutoff: string
  embedding: { model: string; dimensions: number }
  /** Rows as the dev database held them, table by table. */
  tables: Record<string, Record<string, unknown>[]>
  /** Dataset text → float4 vector, base64. */
  vectors: Record<string, string>
}

const dataset = JSON.parse(readFileSync(new URL('../bench/cross-video.json', import.meta.url), 'utf8')) as Dataset
const state = JSON.parse(gunzipSync(readFileSync(new URL('../bench/cross-video-state.json.gz', import.meta.url))).toString('utf8')) as FrozenState
const env = loadEnv()

/** Fixture rows get ids derived from their key, so two runs print the same tables. */
function fixtureId(key: string): string {
  const hex = createHash('sha1').update(`cross-video-fixture:${key}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function embed(text: string): number[] {
  const frozen = state.vectors[text]
  if (!frozen) throw new Error(`no frozen vector for "${text}": run bench:cross-video:snapshot after changing the dataset`)
  const bytes = Buffer.from(frozen, 'base64')
  return Array.from(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4))
}

// ── A database of its own ───────────────────────────────────────────────────────────────────
const benchName = `lens_bench_${randomBytes(4).toString('hex')}`
const admin = createPool(env.DATABASE_URL, { max: 1 })
await admin.query(`CREATE DATABASE ${benchName}`)
const benchUrl = new URL(env.DATABASE_URL)
benchUrl.pathname = `/${benchName}`
// One connection: the official searches run their queries in parallel; here they queue.
const db = createPool(benchUrl.toString(), { max: 1 })

const videoIds: Record<'GPT' | 'MM', string> = { GPT: '', MM: '' }
const seqOf = new Map<string, number>()
const keyId = new Map<string, string>()
const candidates = new Map<string, SelectionInput>()
type Raw = { here: Awaited<ReturnType<typeof searchHere>>; elsewhere: Awaited<ReturnType<typeof searchElsewhere>> }
const raw = new Map<string, Raw>()
let rowsLoaded = 0
try {
  await migrate(db)
  const { rows: indexes } = await db.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '%USING hnsw%'")
  for (const { indexname } of indexes) await db.query(`DROP INDEX ${indexname}`)
  // In an order that satisfies the foreign keys.
  for (const table of ['videos', 'transcript_chunks', 'study_sessions', 'threads', 'messages', 'memories', 'hypotheses', 'hypothesis_events', 'open_questions']) {
    const rows = state.tables[table] ?? []
    await db.query(`INSERT INTO ${table} SELECT * FROM json_populate_recordset(NULL::${table}, $1::json)`, [JSON.stringify(rows)])
    rowsLoaded += rows.length
  }

  for (const name of ['GPT', 'MM'] as const) {
    const { rows } = await db.query<{ id: string }>('SELECT id FROM videos WHERE source_id = $1', [dataset.videos[name]])
    if (!rows[0]) throw new Error(`benchmark video ${name} not in the frozen state`)
    videoIds[name] = rows[0].id
  }
  {
    const { rows } = await db.query<{ id: string; seq: number }>('SELECT id, seq FROM transcript_chunks WHERE video_id = ANY($1)', [Object.values(videoIds)])
    for (const row of rows) seqOf.set(row.id, row.seq)
  }

  // ── Fixture: the second video's study ─────────────────────────────────────────────────────
  const session = async (key: string, video: 'GPT' | 'MM', positionMs: number) =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO study_sessions (id, user_id, video_id, current_position_ms, completed_at) VALUES ($1, $2, $3, $4, now()) RETURNING id`,
        [fixtureId(key), LOCAL_USER_ID, videoIds[video], positionMs],
      )
    ).rows[0]?.id ?? ''
  const studied = await session('studied', 'MM', dataset.fixture.studiedSession.positionMs)
  const now = { 1: await session('now-1', 'MM', 0), 2: await session('now-2', 'GPT', 0) }
  const mm = videoIds.MM
  for (const m of dataset.fixture.memories) {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO memories (id, user_id, scope, scope_id, memory_type, content, embedding, importance, source_session_id, source_video_id, source_timestamp_ms, origin)
       VALUES ($9, $1, 'video', $2, $3, $4, $5::vector, 0.8, $6, $2, $7, $8) RETURNING id`,
      [LOCAL_USER_ID, mm, m.type, m.content, toVectorLiteral(embed(m.content)), studied, m.atMs, m.origin, fixtureId(m.key)],
    )
    keyId.set(m.key, rows[0]?.id ?? '')
  }
  for (const h of dataset.fixture.hypotheses) {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO hypotheses (id, user_id, session_id, video_id, timestamp_ms, statement, status, embedding) VALUES ($8, $1, $2, $3, $4, $5, $6, $7::vector) RETURNING id`,
      [LOCAL_USER_ID, studied, mm, h.atMs, h.statement, h.status, toVectorLiteral(embed(h.statement)), fixtureId(h.key)],
    )
    keyId.set(h.key, rows[0]?.id ?? '')
  }
  for (const q of dataset.fixture.openQuestions) {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO open_questions (id, user_id, session_id, video_id, timestamp_ms, question, embedding) VALUES ($7, $1, $2, $3, $4, $5, $6::vector) RETURNING id`,
      [LOCAL_USER_ID, studied, mm, q.atMs, q.question, toVectorLiteral(embed(q.question)), fixtureId(q.key)],
    )
    keyId.set(q.key, rows[0]?.id ?? '')
  }
  for (const t of dataset.fixture.threads) {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO threads (id, session_id, user_id, video_id, title, summary, embedding) VALUES ($7, $1, $2, $3, $4, $5, $6::vector) RETURNING id`,
      [studied, LOCAL_USER_ID, mm, t.title, t.summary, toVectorLiteral(embed(`${t.title}: ${t.summary}`)), fixtureId(t.key)],
    )
    keyId.set(t.key, rows[0]?.id ?? '')
  }

  const memory = new PgVectorMemoryStore(db, null)
  for (const q of dataset.queries) {
    const videoId = q.dir === 1 ? videoIds.MM : videoIds.GPT
    const input = { userId: LOCAL_USER_ID, sessionId: now[q.dir], videoId, positionMs: 0, recall: false }
    const vector = embed(q.query)
    const [here, elsewhere] = await Promise.all([searchHere({ db, memory }, input, vector), searchElsewhere(db, input, vector)])
    raw.set(q.id, { here, elsewhere })
    candidates.set(q.id, await layeredCandidates(db, input, { fromMs: -2, toMs: -1 }, here, elsewhere))
  }
} finally {
  await db.end()
  await admin.query(`DROP DATABASE IF EXISTS ${benchName} WITH (FORCE)`)
  await admin.end()
}
console.log(`Hermetic run: frozen state of ${state.cutoff} (${rowsLoaded} rows), throwaway database ${benchName} (dropped), exact vector search, no embeddings call.\n`)

// ── Scoring ───────────────────────────────────────────────────────────────────────────────
const currentOf = (q: Query) => (q.dir === 1 ? videoIds.MM : videoIds.GPT)
const expectedItems = (q: Query): string[] => {
  const list = typeof q.items === 'string' ? (dataset.itemSets[q.items] ?? []) : (q.items ?? [])
  return list.map((key) => keyId.get(key) ?? key)
}
const isExpectedItem = (q: Query, id: string) => expectedItems(q).some((prefix) => id.startsWith(prefix))
const needsCross = (q: Query) => q.cross.length > 0 || expectedItems(q).length > 0

interface CrossPick {
  kind: string
  id: string
  label: string
  similarity: number
  expected: boolean
  tokens: number
}
/** What a selection sends from other videos, labeled against the answer key. */
function crossPicks(q: Query, selection: Selection): CrossPick[] {
  const current = currentOf(q)
  const picks: CrossPick[] = []
  for (const p of selection.priorStudy.filter((item) => item.scope === 'cross_video')) {
    const seq = p.kind === 'passage' ? seqOf.get(p.id) : undefined
    const expected = p.kind === 'passage' ? seq !== undefined && q.cross.includes(seq) : isExpectedItem(q, p.id)
    picks.push({ kind: p.kind, id: p.id, label: p.kind === 'passage' ? `#${seq}` : `${p.label}:${p.id.slice(0, 8)}`, similarity: p.similarity, expected, tokens: Math.ceil(p.text.length / 4) })
  }
  for (const h of selection.hypotheses.filter((h) => h.videoId !== current && h.videoId !== null)) {
    picks.push({ kind: 'hypothesis', id: h.id, label: `hyp:${h.id.slice(0, 8)}`, similarity: h.similarity ?? 0, expected: isExpectedItem(q, h.id), tokens: Math.ceil(h.statement.length / 4) })
  }
  for (const oq of selection.openQuestions.filter((x) => x.videoId !== current && x.videoId !== null)) {
    picks.push({ kind: 'open_question', id: oq.id, label: `q:${oq.id.slice(0, 8)}`, similarity: oq.similarity ?? 0, expected: isExpectedItem(q, oq.id), tokens: Math.ceil(oq.question.length / 4) })
  }
  return picks
}

interface Metrics {
  crossRecall: number
  crossNeeded: number
  crossFound: number
  crossFp: number
  unneededQueries: number
  unneededTotal: number
  sent: number
  tokens: number
  currentRecall1: number
  currentRecall3: number
  byCategory: Record<string, { found: number; needed: number; fp: number; unneeded: number; total: number }>
}

function score(select: (q: Query, input: SelectionInput) => { selection: Selection; picks: CrossPick[] }): Metrics {
  const m: Metrics = { crossRecall: 0, crossNeeded: 0, crossFound: 0, crossFp: 0, unneededQueries: 0, unneededTotal: 0, sent: 0, tokens: 0, currentRecall1: 0, currentRecall3: 0, byCategory: {} }
  let currentQueries = 0
  let hit1 = 0
  let hit3 = 0
  for (const q of dataset.queries) {
    const input = candidates.get(q.id)
    if (!input) continue
    const { selection, picks } = select(q, input)
    const cat = (m.byCategory[q.category] ??= { found: 0, needed: 0, fp: 0, unneeded: 0, total: 0 })
    cat.total++
    m.sent += picks.length
    m.tokens += picks.reduce((sum, p) => sum + p.tokens, 0)
    const fp = picks.filter((p) => !p.expected).length
    m.crossFp += fp
    cat.fp += fp
    if (needsCross(q)) {
      m.crossNeeded++
      cat.needed++
      if (picks.some((p) => p.expected)) {
        m.crossFound++
        cat.found++
      }
    } else if (picks.length > 0) {
      m.unneededQueries++
      cat.unneeded++
    }
    if (!needsCross(q)) m.unneededTotal++
    if (q.current.length > 0) {
      currentQueries++
      const kept = [...selection.transcript].sort((a, b) => b.similarity - a.similarity)
      if (kept[0] && q.current.includes(kept[0].seq)) hit1++
      if (kept.slice(0, 3).some((c) => q.current.includes(c.seq))) hit3++
    }
  }
  m.crossRecall = m.crossFound / m.crossNeeded
  m.currentRecall1 = hit1 / currentQueries
  m.currentRecall3 = hit3 / currentQueries
  return m
}

const withPolicy = (policy: RetrievalPolicy) => (q: Query, input: SelectionInput) => {
  const selection = selectContext(input, policy)
  return { selection, picks: crossPicks(q, selection) }
}
type Cross = RetrievalPolicy['crossVideo']
const variant = (cross: Partial<Cross>): RetrievalPolicy => ({ ...RETRIEVAL_POLICY, crossVideo: { ...RETRIEVAL_POLICY.crossVideo, ...cross } })
const OFF = 2 // a floor no similarity reaches: the kind is left out

/**
 * The 3.1 behavior, reproduced from the raw searches: this video's and every global memory
 * through the memory policy; other videos' memories, every global memory and threads of other
 * sessions at >= 0.50, top 2 ("prior study"); hypotheses and questions of any video at >= 0.35
 * (top 3 / top 2); no parts of other videos. Prior study is ranked by similarity here (the old
 * score also weighed recency and importance a little).
 */
const before = (q: Query, input: SelectionInput) => {
  const current = currentOf(q)
  const { here, elsewhere } = raw.get(q.id) as Raw
  const selection = selectContext({ window: input.window, transcript: here.transcript, memories: here.memories, hypotheses: [], openQuestions: [] })
  const other = (video: string | null) => video !== null && video !== current
  const picks = new Map<string, CrossPick>()
  const add = (pick: CrossPick) => picks.set(pick.id, picks.get(pick.id) ?? pick)
  for (const m of selection.memories.filter((m) => other(m.sourceVideoId))) {
    add({ kind: 'memory', id: m.id, label: `${m.memoryType}:${m.id.slice(0, 8)}`, similarity: m.similarity, expected: isExpectedItem(q, m.id), tokens: Math.ceil(m.content.length / 4) })
  }
  const prior = [
    ...here.memories.filter((m) => m.scope === 'global').map((m) => ({ kind: 'memory', id: m.id, label: `${m.memoryType}:${m.id.slice(0, 8)}`, similarity: m.similarity, video: m.sourceVideoId, text: m.content })),
    ...elsewhere.memories.map((i) => ({ kind: 'memory', id: i.id, label: `${i.label}:${i.id.slice(0, 8)}`, similarity: i.similarity, video: i.videoId, text: i.text })),
    ...elsewhere.threads.map((i) => ({ kind: 'thread', id: i.id, label: `thread:${i.id.slice(0, 8)}`, similarity: i.similarity, video: i.videoId, text: i.text })),
  ]
    .filter((i) => i.similarity >= 0.5)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 2)
  for (const i of prior.filter((i) => other(i.video))) {
    add({ kind: i.kind, id: i.id, label: i.label, similarity: i.similarity, expected: isExpectedItem(q, i.id), tokens: Math.ceil(i.text.length / 4) })
  }
  const hyps = [...here.hypotheses, ...elsewhere.hypotheses].filter((h) => h.similarity >= 0.35).sort((a, b) => b.similarity - a.similarity).slice(0, 3)
  for (const h of hyps.filter((h) => other(h.videoId))) {
    add({ kind: 'hypothesis', id: h.id, label: `hyp:${h.id.slice(0, 8)}`, similarity: h.similarity, expected: isExpectedItem(q, h.id), tokens: Math.ceil(h.statement.length / 4) })
  }
  const questions = [...here.openQuestions, ...elsewhere.openQuestions].filter((x) => x.similarity >= 0.35).sort((a, b) => b.similarity - a.similarity).slice(0, 2)
  for (const x of questions.filter((x) => other(x.videoId))) {
    add({ kind: 'open_question', id: x.id, label: `q:${x.id.slice(0, 8)}`, similarity: x.similarity, expected: isExpectedItem(q, x.id), tokens: Math.ceil(x.question.length / 4) })
  }
  return { selection, picks: [...picks.values()] }
}

const pct = (x: number) => `${Math.round(x * 100)}%`
const row = (name: string, m: Metrics) =>
  `| ${name} | ${m.crossFound}/${m.crossNeeded} (${pct(m.crossRecall)}) | ${m.crossFp} | ${m.unneededQueries}/${m.unneededTotal} | ${m.sent} | ${m.tokens} | ${pct(m.currentRecall1)} / ${pct(m.currentRecall3)} |`
const header = '| rule | cross-video recall | cross-video false positives | queries needing nothing that got something | cross items sent | tokens | current recall@1 / @3 |\n|---|---|---|---|---|---|---|'

// ── Per-query view of the candidates ─────────────────────────────────────────────────────
console.log('## Per query: best candidates (no policy)\n')
console.log('| id | cat | best current chunk | best other-video part (seq, sim, expected?) | best other-video item (sim, expected?) |')
console.log('|---|---|---|---|---|')
const bestPassageExpected: Record<string, number[]> = { needed: [], unneeded: [] }
const bestItemExpected: Record<string, number[]> = { needed: [], unneeded: [] }
for (const q of dataset.queries) {
  const input = candidates.get(q.id)
  if (!input) continue
  const bestCurrent = [...input.transcript].sort((a, b) => b.similarity - a.similarity)[0]
  const passages = [...(input.cross?.passages ?? [])].sort((a, b) => b.similarity - a.similarity)
  const items = [
    ...(input.cross?.items ?? []).map((i) => ({ id: i.id, label: i.label, similarity: i.similarity })),
    ...(input.cross?.hypotheses ?? []).map((h) => ({ id: h.id, label: 'hypothesis', similarity: h.similarity })),
    ...(input.cross?.openQuestions ?? []).map((x) => ({ id: x.id, label: 'open_question', similarity: x.similarity })),
  ].sort((a, b) => b.similarity - a.similarity)
  const p = passages[0]
  const i = items[0]
  const pSeq = p ? seqOf.get(p.id) : undefined
  const pOk = p && pSeq !== undefined && q.cross.includes(pSeq)
  const iOk = i && isExpectedItem(q, i.id)
  if (p) bestPassageExpected[q.cross.length > 0 ? 'needed' : 'unneeded']?.push(q.cross.length > 0 ? (passages.find((x) => q.cross.includes(seqOf.get(x.id) ?? -1))?.similarity ?? 0) : p.similarity)
  if (i) bestItemExpected[expectedItems(q).length > 0 ? 'needed' : 'unneeded']?.push(expectedItems(q).length > 0 ? (items.find((x) => isExpectedItem(q, x.id))?.similarity ?? 0) : i.similarity)
  const cur = bestCurrent ? `${formatTimestamp(bestCurrent.startMs)} ${bestCurrent.similarity.toFixed(3)}${q.current.includes(bestCurrent.seq) ? '*' : ''}` : '—'
  console.log(
    `| ${q.id} | ${q.category} | ${cur} | ${p ? `#${pSeq} ${p.similarity.toFixed(3)} ${pOk ? 'yes' : q.cross.length > 0 ? 'no' : '—'}` : '—'} | ${i ? `${i.label} ${i.similarity.toFixed(3)} ${iOk ? 'yes' : expectedItems(q).length > 0 ? 'no' : '—'}` : '—'} |`,
  )
}
const fmt = (xs: number[]) => [...xs].sort((a, b) => a - b).map((x) => x.toFixed(3)).join(' ')
console.log(`\nbest expected other-video part, queries that need one: ${fmt(bestPassageExpected.needed ?? [])}`)
console.log(`best other-video part, queries that need none:        ${fmt(bestPassageExpected.unneeded ?? [])}`)
console.log(`best expected other-video item, queries that need one: ${fmt(bestItemExpected.needed ?? [])}`)
console.log(`best other-video item, queries that need none:        ${fmt(bestItemExpected.unneeded ?? [])}`)

// ── Rules ────────────────────────────────────────────────────────────────────────────────
console.log(`\n## Before (3.1 behavior)\n\n${header}`)
console.log(row('3.1: memories/threads ≥ 0.50 top 2; hypotheses/questions of any video ≥ 0.35', score(before)))

console.log(`\n## Parts of other videos only (items off; budget 2 items / 450 tokens, at most 1 part)\n\n${header}`)
for (const floor of [0.3, 0.35, 0.4, 0.45]) {
  for (const prefer of [null, -0.03, 0, 0.03]) {
    const m = score(withPolicy(variant({ passage: { minSimilarity: floor, limit: 1 }, item: { minSimilarity: OFF }, preferCurrent: { passage: prefer, item: null }, withinBest: 1 })))
    console.log(row(`part ≥ ${floor.toFixed(2)}${prefer === null ? '' : `, ≥ current best ${prefer >= 0 ? '+' : '−'} ${Math.abs(prefer).toFixed(2)}`}`, m))
  }
}

console.log(`\n## Items of other videos only (parts off)\n\n${header}`)
for (const floor of [0.4, 0.45, 0.5, 0.55]) {
  for (const prefer of [null, 0]) {
    for (const within of [1, 0.08]) {
      const m = score(withPolicy(variant({ passage: { minSimilarity: OFF, limit: 1 }, item: { minSimilarity: floor }, preferCurrent: { passage: null, item: prefer }, withinBest: within })))
      console.log(row(`item ≥ ${floor.toFixed(2)}${prefer === null ? '' : ', ≥ current best item'}${within < 1 ? `, within ${within} of best` : ''}`, m))
    }
  }
}

console.log(`\n## Combined: budget\n\n${header}`)
for (const items of [1, 2, 3]) {
  for (const parts of [1, 2]) {
    if (parts > items) continue
    const base = RETRIEVAL_POLICY.crossVideo
    const m = score(withPolicy(variant({ budget: { items, tokens: items * 225 }, passage: { ...base.passage, limit: parts } })))
    console.log(row(`adopted floors, budget ${items} item(s) / ${items * 225} tokens, at most ${parts} part(s)`, m))
  }
}

const adopted = score(withPolicy(RETRIEVAL_POLICY))
console.log(`\n## Adopted policy (RETRIEVAL_POLICY.crossVideo)\n\n${header}`)
console.log(row('adopted', adopted))
console.log('\n| category | queries | needed cross and got it | false positives | needing nothing but got something |\n|---|---|---|---|---|')
for (const [cat, c] of Object.entries(adopted.byCategory).sort()) {
  console.log(`| ${cat} | ${c.total} | ${c.needed > 0 ? `${c.found}/${c.needed}` : '—'} | ${c.fp} | ${c.total - c.needed > 0 ? `${c.unneeded}/${c.total - c.needed}` : '—'} |`)
}

// Layer 4: conversations of earlier sessions of the same video (direction 2: the real GPT threads).
{
  console.log('\n## Earlier conversations of the same video (layer 4, direction 2)\n')
  console.log('| rule | queries whose earlier conversation came | earlier conversations sent when not relevant |\n|---|---|---|')
  for (const floor of [0.4, 0.45, 0.5, 0.55]) {
    const policy: RetrievalPolicy = { ...RETRIEVAL_POLICY, earlierThreads: { ...RETRIEVAL_POLICY.earlierThreads, minSimilarity: floor } }
    let needed = 0
    let found = 0
    let wrong = 0
    for (const q of dataset.queries.filter((x) => x.dir === 2)) {
      const input = candidates.get(q.id)
      if (!input) continue
      const relevant = q.earlier ? (dataset.itemSets[q.earlier] ?? []) : []
      const sent = selectContext(input, policy).priorStudy.filter((p) => p.scope === 'video')
      if (relevant.length > 0) {
        needed++
        if (sent.some((p) => relevant.some((prefix) => p.id.startsWith(prefix)))) found++
      }
      wrong += sent.filter((p) => !relevant.some((prefix) => p.id.startsWith(prefix))).length
    }
    console.log(`| ≥ ${floor.toFixed(2)}, top ${policy.earlierThreads.limit}${floor === RETRIEVAL_POLICY.earlierThreads.minSimilarity ? ' (adopted)' : ''} | ${found}/${needed} | ${wrong} |`)
  }
}

console.log('\n## Adopted policy, per query: what other videos sent and why the rest was dropped\n')
console.log('| id | cat | sent (sim, expected?) | dropped (reason) |')
console.log('|---|---|---|---|')
for (const q of dataset.queries) {
  const input = candidates.get(q.id)
  if (!input) continue
  const selection = selectContext(input, RETRIEVAL_POLICY)
  const picks = crossPicks(q, selection)
  const dropped = selection.trace.discarded
    .filter((d) => d.scope === 'cross_video')
    .slice(0, 4)
    .map((d) => `${d.kind === 'transcript' ? `#${seqOf.get((input.cross?.passages ?? []).find((p) => d.ref.endsWith(`${formatTimestamp(p.startMs ?? 0)}–${formatTimestamp(p.endMs ?? 0)}`))?.id ?? '') ?? '?'}` : `${d.kind}:${d.ref.slice(0, 8)}`} ${d.score.toFixed(2)} ${d.reason}`)
    .join(', ')
  console.log(`| ${q.id} | ${q.category} | ${picks.map((p) => `${p.label} ${p.similarity.toFixed(2)} ${p.expected ? 'yes' : 'NO'}`).join(', ') || '—'} | ${dropped || '—'} |`)
}

