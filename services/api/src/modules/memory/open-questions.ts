import type { OpenQuestion, OpenQuestionStatus } from '@lens/schemas'
import { toIso, toIsoOrNull, type Queryable } from '../../db/pool'
import { toVectorLiteral } from '../../db/vector'
import type { StudySide } from './hypotheses'

interface OpenQuestionRow {
  id: string
  session_id: string | null
  video_id: string | null
  video_title: string | null
  timestamp_ms: number | null
  question: string
  status: OpenQuestionStatus
  resolution: string | null
  created_at: Date
  resolved_at: Date | null
  reopens_id: string | null
}

const SELECT = `SELECT q.*, v.title AS video_title FROM open_questions q LEFT JOIN videos v ON v.id = q.video_id`

function mapQuestion(row: OpenQuestionRow): OpenQuestion {
  return {
    id: row.id,
    sessionId: row.session_id,
    videoId: row.video_id,
    videoTitle: row.video_title,
    timestampMs: row.timestamp_ms,
    question: row.question,
    status: row.status,
    resolution: row.resolution,
    createdAt: toIso(row.created_at),
    resolvedAt: toIsoOrNull(row.resolved_at),
    reopensId: row.reopens_id,
  }
}

export interface OpenQuestionHit extends OpenQuestion {
  similarity: number
}

export async function getOpenQuestion(db: Queryable, userId: string, id: string): Promise<OpenQuestion | null> {
  const { rows } = await db.query<OpenQuestionRow>(`${SELECT} WHERE q.id = $1 AND q.user_id = $2`, [id, userId])
  return rows[0] ? mapQuestion(rows[0]) : null
}

export async function listOpenQuestions(
  db: Queryable,
  userId: string,
  filter: { videoId?: string; statuses?: OpenQuestionStatus[] } = {},
): Promise<OpenQuestion[]> {
  const { rows } = await db.query<OpenQuestionRow>(
    `${SELECT}
     WHERE q.user_id = $1 AND ($2::uuid IS NULL OR q.video_id = $2) AND ($3::text[] IS NULL OR q.status = ANY($3))
     ORDER BY q.created_at DESC LIMIT 100`,
    [userId, filter.videoId ?? null, filter.statuses ?? null],
  )
  return rows.map(mapQuestion)
}

/** Open questions relevant to a query vector, across all videos (§11.3 "open questions across videos"). */
export async function relevantOpenQuestions(
  db: Queryable,
  userId: string,
  embedding: readonly number[],
  options: { k?: number; minSimilarity: number; side?: StudySide },
): Promise<OpenQuestionHit[]> {
  const { rows } = await db.query<OpenQuestionRow & { distance: number }>(
    `WITH candidates AS MATERIALIZED (
       SELECT q.*, q.embedding <=> $2::vector AS distance FROM open_questions q
       WHERE q.user_id = $1 AND q.status = 'open' AND q.embedding IS NOT NULL
         AND ($6::text IS NULL OR COALESCE(q.video_id IS NULL OR q.video_id = $4 OR q.session_id = $5, false) = ($6 = 'here'))
       ORDER BY q.embedding <=> $2::vector LIMIT $3
     )
     SELECT c.*, v.title AS video_title FROM candidates c LEFT JOIN videos v ON v.id = c.video_id ORDER BY c.distance`,
    [userId, toVectorLiteral(embedding), options.k ?? 2, options.side?.videoId ?? null, options.side?.sessionId ?? null, options.side?.side ?? null],
  )
  return rows
    .map((row) => ({ ...mapQuestion(row), similarity: 1 - row.distance }))
    .filter((hit) => hit.similarity >= options.minSimilarity)
}

/**
 * The user's questions like a new one, whatever their status and video, most similar first
 * (pre-dogfood). By meaning when there is a vector, else by the same words.
 */
export async function similarQuestions(
  db: Queryable,
  userId: string,
  question: { text: string; embedding: readonly number[] | null },
  minSimilarity: number,
): Promise<OpenQuestionHit[]> {
  if (!question.embedding) {
    const { rows } = await db.query<OpenQuestionRow>(
      `${SELECT} WHERE q.user_id = $1 AND lower(btrim(q.question)) = lower(btrim($2)) ORDER BY q.created_at DESC LIMIT 5`,
      [userId, question.text],
    )
    return rows.map((row) => ({ ...mapQuestion(row), similarity: 1 }))
  }
  const { rows } = await db.query<OpenQuestionRow & { distance: number }>(
    `WITH candidates AS MATERIALIZED (
       SELECT q.*, q.embedding <=> $2::vector AS distance FROM open_questions q
       WHERE q.user_id = $1 AND q.embedding IS NOT NULL
       ORDER BY q.embedding <=> $2::vector LIMIT 5
     )
     SELECT c.*, v.title AS video_title FROM candidates c LEFT JOIN videos v ON v.id = c.video_id ORDER BY c.distance`,
    [userId, toVectorLiteral(question.embedding)],
  )
  return rows.map((row) => ({ ...mapQuestion(row), similarity: 1 - row.distance })).filter((hit) => hit.similarity >= minSimilarity)
}

/**
 * Whether a question the reflection wants to open is new, the same as one the user already has, or
 * a settled one deliberately brought back (pre-dogfood). An open question like it makes it a
 * duplicate; a settled one too, unless the user said the doubt is back. Nothing is ever erased: a
 * reopened question is a question of its own pointing at the settled one.
 */
export type QuestionNovelty = { decision: 'new' } | { decision: 'duplicate' | 'reopened'; of: OpenQuestionHit }

export function questionNovelty(similar: readonly OpenQuestionHit[], userReopens: boolean): QuestionNovelty {
  const open = similar.find((q) => q.status === 'open')
  if (open) return { decision: 'duplicate', of: open }
  const settled = similar[0]
  if (!settled) return { decision: 'new' }
  return { decision: userReopens ? 'reopened' : 'duplicate', of: settled }
}

/**
 * The open questions a conversation is on (pre-dogfood): those its recent answers were shown, and
 * those opened in this session since the last message that had a subject. Newest first.
 */
export async function conversationQuestions(
  db: Queryable,
  userId: string,
  since: { sessionId: string; at: string; shownIds: readonly string[] },
  limit: number,
): Promise<OpenQuestion[]> {
  const { rows } = await db.query<OpenQuestionRow>(
    `${SELECT}
     WHERE q.user_id = $1 AND q.status = 'open'
       AND (q.id = ANY($2::uuid[]) OR (q.session_id = $3 AND q.created_at >= $4))
     ORDER BY q.created_at DESC LIMIT $5`,
    [userId, since.shownIds, since.sessionId, since.at, limit],
  )
  return rows.map(mapQuestion)
}

/** Questions that are still open, in the order asked (dogfood RC): one resolved meanwhile drops out. */
export async function openQuestionsByIds(db: Queryable, userId: string, ids: readonly string[]): Promise<OpenQuestion[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  const { rows } = await db.query<OpenQuestionRow>(`${SELECT} WHERE q.user_id = $1 AND q.id = ANY($2::uuid[]) AND q.status = 'open'`, [userId, unique])
  const byId = new Map(rows.map((row) => [row.id, mapQuestion(row)]))
  return unique.flatMap((id) => byId.get(id) ?? [])
}

export async function createOpenQuestion(
  db: Queryable,
  fields: {
    userId: string
    sessionId: string | null
    videoId: string | null
    threadId: string | null
    timestampMs: number | null
    question: string
    embedding: readonly number[] | null
    /** The settled question the user deliberately brought back. */
    reopensId?: string | null
  },
): Promise<OpenQuestion> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO open_questions (user_id, session_id, video_id, thread_id, timestamp_ms, question, embedding, reopens_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7::vector, $8) RETURNING id`,
    [
      fields.userId,
      fields.sessionId,
      fields.videoId,
      fields.threadId,
      fields.timestampMs,
      fields.question,
      fields.embedding ? toVectorLiteral(fields.embedding) : null,
      fields.reopensId ?? null,
    ],
  )
  const created = rows[0] ? await getOpenQuestion(db, fields.userId, rows[0].id) : null
  if (!created) throw new Error('open question insert failed')
  return created
}

export async function setOpenQuestionStatus(
  db: Queryable,
  userId: string,
  id: string,
  status: OpenQuestionStatus,
  resolution: string | null,
): Promise<OpenQuestion | null> {
  await db.query(
    `UPDATE open_questions SET status = $3, resolution = COALESCE($4, resolution),
       resolved_at = CASE WHEN $3 = 'open' THEN NULL ELSE COALESCE(resolved_at, now()) END
     WHERE id = $1 AND user_id = $2`,
    [id, userId, status, resolution],
  )
  return getOpenQuestion(db, userId, id)
}

/**
 * Spec §16: "future content can trigger" an open question. Compares the transcript chunk
 * at the current position with open questions, vector to vector in SQL (no API call).
 * Never the same question twice in a session, never questions asked in this session.
 */
export async function openQuestionForPosition(
  db: Queryable,
  userId: string,
  session: { id: string; videoId: string },
  positionMs: number,
  minSimilarity: number,
): Promise<OpenQuestionHit | null> {
  const { rows } = await db.query<OpenQuestionRow & { distance: number }>(
    `WITH chunk AS (
       SELECT embedding FROM transcript_chunks
       WHERE video_id = $2 AND start_ms <= $3 AND end_ms >= $3 AND embedding IS NOT NULL
       ORDER BY start_ms DESC LIMIT 1
     ),
     candidates AS MATERIALIZED (
       SELECT q.*, q.embedding <=> (SELECT embedding FROM chunk) AS distance FROM open_questions q
       WHERE q.user_id = $1 AND q.status = 'open' AND q.embedding IS NOT NULL
         AND q.session_id IS DISTINCT FROM $4
         AND q.surfaced_session IS DISTINCT FROM $4
       ORDER BY q.embedding <=> (SELECT embedding FROM chunk) LIMIT 1
     )
     SELECT c.*, v.title AS video_title FROM candidates c LEFT JOIN videos v ON v.id = c.video_id
     WHERE c.distance IS NOT NULL`,
    [userId, session.videoId, positionMs, session.id],
  )
  const row = rows[0]
  if (!row) return null
  const similarity = 1 - row.distance
  return similarity >= minSimilarity ? { ...mapQuestion(row), similarity } : null
}

export async function markSurfaced(db: Queryable, userId: string, id: string, sessionId: string): Promise<void> {
  await db.query('UPDATE open_questions SET last_surfaced_at = now(), surfaced_session = $3 WHERE id = $1 AND user_id = $2', [
    id,
    userId,
    sessionId,
  ])
}
