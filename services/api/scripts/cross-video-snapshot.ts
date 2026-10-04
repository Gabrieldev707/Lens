/**
 * Freezes what the cross-video benchmark reads (pre-dogfood): the dev database as it was when Etapa
 * 3.2 measured the policy (videos, transcripts and study created before the cutoff: the 3.2 run was
 * at 04:57–04:59 UTC on 2026-09-29, before its own Luna validation added items at 05:20), and the
 * vectors of every text in bench/cross-video.json. The
 * benchmark then runs on this file alone, in a database of its own, so its numbers no longer depend
 * on what the dev database holds when it runs.
 *
 * Messages keep only what retrieval reads (session, thread, video time): their text is not stored.
 *
 *   pnpm --filter @lens/api bench:cross-video:snapshot -- --cutoff 2026-09-29T05:00:00Z
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { loadAiConfig } from '../src/config/ai'
import { loadEnv } from '../src/config/env'
import { createPool } from '../src/db/pool'
import { LOCAL_USER_ID } from '../src/modules/users/current-user'

const cutoffArg = process.argv.indexOf('--cutoff')
const cutoff = cutoffArg > 0 ? process.argv[cutoffArg + 1] : undefined
if (!cutoff || Number.isNaN(Date.parse(cutoff))) throw new Error('usage: cross-video-snapshot --cutoff <ISO date>')

interface Dataset {
  fixture: {
    memories: { content: string }[]
    hypotheses: { statement: string }[]
    openQuestions: { question: string }[]
    threads: { title: string; summary: string }[]
  }
  queries: { query: string }[]
}
const dataset = JSON.parse(readFileSync(new URL('../bench/cross-video.json', import.meta.url), 'utf8')) as Dataset
const env = loadEnv()
const ai = loadAiConfig(env)
const pool = createPool(env.DATABASE_URL, { max: 1 })

// Every text the benchmark embeds, with the vector the 3.2 run used (the local cache it wrote).
const cache = JSON.parse(readFileSync(new URL('../.cache/bench-embeddings.json', import.meta.url), 'utf8')) as Record<string, number[]>
const texts = [
  ...dataset.queries.map((q) => q.query),
  ...dataset.fixture.memories.map((m) => m.content),
  ...dataset.fixture.hypotheses.map((h) => h.statement),
  ...dataset.fixture.openQuestions.map((q) => q.question),
  ...dataset.fixture.threads.map((t) => `${t.title}: ${t.summary}`),
]
const vectors: Record<string, string> = {}
for (const text of texts) {
  const vector = cache[createHash('sha1').update(`${ai.models.embedding}\n${text}`).digest('hex')]
  if (!vector) throw new Error(`no cached vector for: ${text}`)
  // As stored by pgvector (float4): the benchmark computes nothing else with it.
  vectors[text] = Buffer.from(new Float32Array(vector).buffer).toString('base64')
}

const user = LOCAL_USER_ID
const rows = async (sql: string, params: unknown[]) => (await pool.query<{ row: Record<string, unknown> }>(sql, params)).rows.map((r) => r.row)
const videos = `SELECT id FROM videos WHERE created_at < $2`
const sessions = `SELECT id FROM study_sessions WHERE user_id = $1 AND started_at < $2`
const threads = `SELECT id FROM threads WHERE user_id = $1 AND created_at < $2`
const tables = {
  videos: await rows(`SELECT to_jsonb(v) AS row FROM videos v WHERE v.id IN (${videos}) AND $1::uuid IS NOT NULL ORDER BY v.created_at`, [user, cutoff]),
  transcript_chunks: await rows(
    `SELECT to_jsonb(c) - 'chapter_id' AS row FROM transcript_chunks c WHERE c.video_id IN (${videos}) AND $1::uuid IS NOT NULL ORDER BY c.video_id, c.seq`,
    [user, cutoff],
  ),
  study_sessions: await rows(`SELECT to_jsonb(s) - 'active_thread_id' AS row FROM study_sessions s WHERE s.id IN (${sessions}) ORDER BY s.started_at`, [user, cutoff]),
  threads: await rows(`SELECT to_jsonb(t) AS row FROM threads t WHERE t.id IN (${threads}) ORDER BY t.created_at`, [user, cutoff]),
  messages: await rows(
    `SELECT jsonb_build_object('id', m.id, 'session_id', m.session_id, 'thread_id', CASE WHEN m.thread_id IN (${threads}) THEN m.thread_id END,
       'role', m.role, 'text', '', 'video_timestamp_ms', m.video_timestamp_ms, 'input_mode', m.input_mode, 'mode', m.mode, 'status', m.status,
       'metadata', '{}'::jsonb, 'created_at', m.created_at) AS row
     FROM messages m WHERE m.session_id IN (${sessions}) AND m.created_at < $2 ORDER BY m.created_at`,
    [user, cutoff],
  ),
  memories: await rows(`SELECT to_jsonb(m) AS row FROM memories m WHERE m.user_id = $1 AND m.created_at < $2 ORDER BY m.created_at`, [user, cutoff]),
  hypotheses: await rows(
    `SELECT to_jsonb(h) || jsonb_build_object('thread_id', CASE WHEN h.thread_id IN (${threads}) THEN h.thread_id END) AS row
     FROM hypotheses h WHERE h.user_id = $1 AND h.created_at < $2 ORDER BY h.created_at`,
    [user, cutoff],
  ),
  hypothesis_events: await rows(
    `SELECT to_jsonb(e) AS row FROM hypothesis_events e JOIN hypotheses h ON h.id = e.hypothesis_id
     WHERE h.user_id = $1 AND h.created_at < $2 AND e.created_at < $2 ORDER BY e.created_at`,
    [user, cutoff],
  ),
  open_questions: await rows(
    `SELECT to_jsonb(q) || jsonb_build_object('thread_id', CASE WHEN q.thread_id IN (${threads}) THEN q.thread_id END,
       'surfaced_session', CASE WHEN q.surfaced_session IN (${sessions}) THEN q.surfaced_session END) AS row
     FROM open_questions q WHERE q.user_id = $1 AND q.created_at < $2 ORDER BY q.created_at`,
    [user, cutoff],
  ),
}
await pool.end()

const state = {
  description:
    'Frozen input of the cross-video benchmark (pre-dogfood): the study state before the Etapa 3.3 validation, and the vectors of the dataset texts. Generated by scripts/cross-video-snapshot.ts.',
  cutoff: new Date(cutoff).toISOString(),
  embedding: { model: ai.models.embedding, dimensions: ai.embeddingDimensions },
  tables,
  vectors,
}
// A raw development snapshot contains personal study history. Never overwrite the
// public synthetic fixture with it; this output is ignored and must be sanitized.
const file = new URL('../.cache/cross-video-private-state.json.gz', import.meta.url)
const body = gzipSync(JSON.stringify(state), { level: 9 })
writeFileSync(file, body)
console.log(`wrote ${file.pathname} (${(body.length / 1e6).toFixed(1)} MB)`)
for (const [table, list] of Object.entries(tables)) console.log(`  ${table}: ${list.length}`)
console.log(`  vectors: ${Object.keys(vectors).length}`)
