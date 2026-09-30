import type { Hypothesis, HypothesisEvent, HypothesisEventKind, HypothesisStatus, Evidence } from '@lens/schemas'
import { toIso, type Queryable } from '../../db/pool'
import { toVectorLiteral } from '../../db/vector'

interface HypothesisRow {
  id: string
  session_id: string | null
  video_id: string | null
  video_title: string | null
  timestamp_ms: number | null
  statement: string
  status: HypothesisStatus
  confidence: number | null
  created_at: Date
  updated_at: Date
}

const SELECT = `SELECT h.*, v.title AS video_title FROM hypotheses h LEFT JOIN videos v ON v.id = h.video_id`

function mapHypothesis(row: HypothesisRow): Hypothesis {
  return {
    id: row.id,
    sessionId: row.session_id,
    videoId: row.video_id,
    videoTitle: row.video_title,
    timestampMs: row.timestamp_ms,
    statement: row.statement,
    status: row.status,
    confidence: row.confidence,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

export interface HypothesisHit extends Hypothesis {
  similarity: number
}

export async function getHypothesis(db: Queryable, userId: string, id: string): Promise<Hypothesis | null> {
  const { rows } = await db.query<HypothesisRow>(`${SELECT} WHERE h.id = $1 AND h.user_id = $2`, [id, userId])
  return rows[0] ? mapHypothesis(rows[0]) : null
}

export async function listHypotheses(
  db: Queryable,
  userId: string,
  filter: { videoId?: string; statuses?: HypothesisStatus[] } = {},
): Promise<Hypothesis[]> {
  const { rows } = await db.query<HypothesisRow>(
    `${SELECT}
     WHERE h.user_id = $1 AND ($2::uuid IS NULL OR h.video_id = $2) AND ($3::text[] IS NULL OR h.status = ANY($3))
     ORDER BY h.updated_at DESC LIMIT 100`,
    [userId, filter.videoId ?? null, filter.statuses ?? null],
  )
  return rows.map(mapHypothesis)
}

/**
 * Which part of the user's study a search covers (Etapa 3.2 layers): "here" is this video,
 * this session (whatever video an item came from) and items with no video; "elsewhere" is
 * everything else, i.e. other videos.
 */
export interface StudySide {
  videoId: string
  sessionId: string
  side: 'here' | 'elsewhere'
}

/** Hypotheses are user-level: any video can support or challenge them (§15). */
export async function relevantHypotheses(
  db: Queryable,
  userId: string,
  embedding: readonly number[],
  options: { k?: number; minSimilarity: number; includeRetired?: boolean; side?: StudySide },
): Promise<HypothesisHit[]> {
  const { rows } = await db.query<HypothesisRow & { distance: number }>(
    `WITH candidates AS MATERIALIZED (
       SELECT h.*, h.embedding <=> $2::vector AS distance FROM hypotheses h
       WHERE h.user_id = $1 AND h.embedding IS NOT NULL AND ($4 OR h.status <> 'retired')
         AND ($7::text IS NULL OR COALESCE(
           h.video_id IS NULL OR h.video_id = $5 OR h.session_id = $6
           OR EXISTS (SELECT 1 FROM hypothesis_events e WHERE e.hypothesis_id = h.id AND e.session_id = $6),
         false) = ($7 = 'here'))
       ORDER BY h.embedding <=> $2::vector LIMIT $3
     )
     SELECT c.*, v.title AS video_title FROM candidates c LEFT JOIN videos v ON v.id = c.video_id ORDER BY c.distance`,
    [
      userId,
      toVectorLiteral(embedding),
      options.k ?? 3,
      options.includeRetired ?? false,
      options.side?.videoId ?? null,
      options.side?.sessionId ?? null,
      options.side?.side ?? null,
    ],
  )
  return rows
    .map((row) => ({ ...mapHypothesis(row), similarity: 1 - row.distance }))
    .filter((hit) => hit.similarity >= options.minSimilarity)
}

export interface HypothesisOrigin {
  userId: string
  sessionId: string | null
  videoId: string | null
  threadId: string | null
  timestampMs: number | null
}

export async function createHypothesis(
  db: Queryable,
  origin: HypothesisOrigin,
  fields: { statement: string; confidence: number | null; embedding: readonly number[] | null; note: string | null; source: 'reflection' | 'user' },
): Promise<Hypothesis> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO hypotheses (user_id, session_id, video_id, thread_id, timestamp_ms, statement, confidence, embedding)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector) RETURNING id`,
    [
      origin.userId,
      origin.sessionId,
      origin.videoId,
      origin.threadId,
      origin.timestampMs,
      fields.statement,
      fields.confidence,
      fields.embedding ? toVectorLiteral(fields.embedding) : null,
    ],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('hypothesis insert returned no row')
  await insertEvent(db, id, origin, { kind: 'created', previousStatement: null, newStatement: fields.statement, note: fields.note, source: fields.source })
  const created = await getHypothesis(db, origin.userId, id)
  if (!created) throw new Error('hypothesis vanished')
  return created
}

const STATUS_BY_EVENT: Record<Exclude<HypothesisEventKind, 'created'>, HypothesisStatus> = {
  supported: 'supported',
  challenged: 'challenged',
  revised: 'revised',
  retired: 'retired',
  reopened: 'open',
}

/** Records how a hypothesis changed: status, optional new wording, and why (§15). */
export async function changeHypothesis(
  db: Queryable,
  userId: string,
  id: string,
  change: {
    kind: Exclude<HypothesisEventKind, 'created'>
    statement?: string | null
    confidence?: number | null
    note: string | null
    source: 'reflection' | 'user'
    embedding?: readonly number[] | null
    /** What justified the change (ADR-017). */
    evidence?: readonly Evidence[]
  },
  origin: Omit<HypothesisOrigin, 'userId' | 'threadId'>,
): Promise<Hypothesis | null> {
  const current = await getHypothesis(db, userId, id)
  if (!current) return null
  const newStatement = change.statement && change.statement !== current.statement ? change.statement : null
  await db.query(
    `UPDATE hypotheses SET status = $3,
       statement = COALESCE($4, statement),
       confidence = CASE WHEN $5::boolean THEN $6 ELSE confidence END,
       embedding = CASE WHEN $4::text IS NULL THEN embedding ELSE $7::vector END
     WHERE id = $1 AND user_id = $2`,
    [
      id,
      userId,
      STATUS_BY_EVENT[change.kind],
      newStatement,
      change.confidence !== undefined,
      change.confidence ?? null,
      newStatement && change.embedding ? toVectorLiteral(change.embedding) : null,
    ],
  )
  await insertEvent(db, id, { ...origin, userId, threadId: null }, {
    kind: change.kind,
    previousStatement: newStatement ? current.statement : null,
    newStatement,
    note: change.note,
    source: change.source,
    evidence: change.evidence ?? [],
  })
  return getHypothesis(db, userId, id)
}

async function insertEvent(
  db: Queryable,
  hypothesisId: string,
  origin: HypothesisOrigin,
  event: {
    kind: HypothesisEventKind
    previousStatement: string | null
    newStatement: string | null
    note: string | null
    source: 'reflection' | 'user'
    evidence?: readonly Evidence[]
  },
): Promise<void> {
  await db.query(
    `INSERT INTO hypothesis_events (hypothesis_id, session_id, video_id, timestamp_ms, kind, previous_statement, new_statement, note, source, evidence)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
    [
      hypothesisId,
      origin.sessionId,
      origin.videoId,
      origin.timestampMs,
      event.kind,
      event.previousStatement,
      event.newStatement,
      event.note,
      event.source,
      JSON.stringify(event.evidence ?? []),
    ],
  )
}

/**
 * Evidence already used for a hypothesis: the same evidence never counts twice (ADR-017).
 * Transcript evidence recorded before Etapa 3.2 has no video: it came from the event's video.
 */
export async function usedEvidence(db: Queryable, hypothesisId: string): Promise<Evidence[]> {
  const { rows } = await db.query<{ evidence: Evidence[]; video_id: string | null }>(
    'SELECT evidence, video_id FROM hypothesis_events WHERE hypothesis_id = $1',
    [hypothesisId],
  )
  return rows.flatMap((row) =>
    (row.evidence ?? []).map((e) => (e.source === 'video_transcript' && !e.videoId && row.video_id ? { ...e, videoId: row.video_id } : e)),
  )
}

export async function listHypothesisEvents(db: Queryable, userId: string, id: string): Promise<HypothesisEvent[]> {
  const { rows } = await db.query<{
    id: string
    kind: HypothesisEventKind
    previous_statement: string | null
    new_statement: string | null
    note: string | null
    video_title: string | null
    timestamp_ms: number | null
    source: 'reflection' | 'user'
    evidence: Evidence[] | null
    created_at: Date
  }>(
    `SELECT e.*, v.title AS video_title FROM hypothesis_events e
     JOIN hypotheses h ON h.id = e.hypothesis_id LEFT JOIN videos v ON v.id = e.video_id
     WHERE e.hypothesis_id = $1 AND h.user_id = $2 ORDER BY e.created_at`,
    [id, userId],
  )
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    previousStatement: row.previous_statement,
    newStatement: row.new_statement,
    note: row.note,
    videoTitle: row.video_title,
    timestampMs: row.timestamp_ms,
    source: row.source,
    evidence: row.evidence ?? [],
    createdAt: toIso(row.created_at),
  }))
}

/** What happened to hypotheses during one session (feeds the §24 "hypothesis revised"). */
export async function sessionHypothesisChanges(db: Queryable, sessionId: string): Promise<string[]> {
  const { rows } = await db.query<{ kind: string; statement: string; previous_statement: string | null }>(
    `SELECT e.kind, h.statement, e.previous_statement FROM hypothesis_events e
     JOIN hypotheses h ON h.id = e.hypothesis_id
     WHERE e.session_id = $1 ORDER BY e.created_at`,
    [sessionId],
  )
  return rows.map((r) =>
    r.previous_statement ? `${r.kind}: "${r.previous_statement}" → "${r.statement}"` : `${r.kind}: "${r.statement}"`,
  )
}

/**
 * The hypotheses a session summary reports (Etapa 3.1): those of this video and those touched in
 * this session, with their recorded status. Retired ones are left out.
 */
export async function sessionHypotheses(db: Queryable, userId: string, sessionId: string, videoId: string): Promise<Hypothesis[]> {
  const { rows } = await db.query<HypothesisRow>(
    `${SELECT}
     WHERE h.user_id = $1 AND h.status <> 'retired'
       AND (h.video_id = $2 OR h.id IN (SELECT hypothesis_id FROM hypothesis_events WHERE session_id = $3))
     ORDER BY h.created_at`,
    [userId, videoId, sessionId],
  )
  return rows.map(mapHypothesis)
}

/** The latest hypothesis touched in a session (return-to-context, §28). */
export async function latestSessionHypothesis(db: Queryable, userId: string, sessionId: string): Promise<Hypothesis | null> {
  const { rows } = await db.query<HypothesisRow>(
    `${SELECT} WHERE h.user_id = $1 AND h.id IN (SELECT hypothesis_id FROM hypothesis_events WHERE session_id = $2)
       AND h.status <> 'retired'
     ORDER BY h.updated_at DESC LIMIT 1`,
    [userId, sessionId],
  )
  return rows[0] ? mapHypothesis(rows[0]) : null
}

/**
 * The hypotheses a conversation is on (pre-dogfood): those its recent answers were shown, and those
 * its reflections touched in this session since the last message that had a subject. Most recently
 * changed first; retired ones are left out.
 */
export async function conversationHypotheses(
  db: Queryable,
  userId: string,
  since: { sessionId: string; at: string; shownIds: readonly string[] },
  limit: number,
): Promise<Hypothesis[]> {
  const { rows } = await db.query<HypothesisRow>(
    `${SELECT}
     WHERE h.user_id = $1 AND h.status <> 'retired'
       AND (h.id = ANY($2::uuid[]) OR h.id IN (SELECT hypothesis_id FROM hypothesis_events WHERE session_id = $3 AND created_at >= $4))
     ORDER BY h.updated_at DESC LIMIT $5`,
    [userId, since.shownIds, since.sessionId, since.at, limit],
  )
  return rows.map(mapHypothesis)
}

/** Hypotheses as they are now, in the order asked, retired ones left out (dogfood RC). */
export async function hypothesesByIds(db: Queryable, userId: string, ids: readonly string[]): Promise<Hypothesis[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  const { rows } = await db.query<HypothesisRow>(`${SELECT} WHERE h.user_id = $1 AND h.id = ANY($2::uuid[]) AND h.status <> 'retired'`, [userId, unique])
  const byId = new Map(rows.map((row) => [row.id, mapHypothesis(row)]))
  return unique.flatMap((id) => byId.get(id) ?? [])
}
