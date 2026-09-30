import type { Memory } from '@lens/schemas'
import type { Queryable } from '../../db/pool'
import { toVectorLiteral } from '../../db/vector'
import type { MemoryHit } from './store'

/**
 * Where a context item sits relative to the turn (Etapa 3.2, ADR-020): this session, earlier
 * sessions of this video, other videos, or the user in general. Retrieval runs per layer and
 * each layer has its own policy; nothing is ranked in one global top-k.
 */
export type ContextScope = 'session' | 'video' | 'cross_video' | 'global'

/**
 * Something from earlier study offered to a turn, with its provenance: which video, which
 * session, when in that video, where the content came from and how similar it is. Similarity
 * says it may be related, never that it is true.
 */
export interface PriorStudyItem {
  kind: 'passage' | 'memory' | 'thread'
  id: string
  scope: ContextScope
  /** "transcript" for a passage, the memory type ("insight"…), "conversation" for a thread. */
  label: string
  text: string
  videoId: string | null
  videoTitle: string | null
  /** YouTube id, to reopen that video. */
  sourceId: string | null
  sessionId: string | null
  startMs: number | null
  endMs: number | null
  /** Where the content came from (ADR-017). A passage is the video itself. */
  origin: Memory['origin'] | null
  similarity: number
  createdAt: string
  updatedAt: string
  /** Other sources saying the same thing, kept when near-duplicates are merged (Etapa 3.2). */
  alsoFrom?: { videoId: string | null; videoTitle: string | null; startMs: number | null }[]
}

/**
 * Memory kinds about the user rather than about some content: they apply in any video and
 * are not connections to another study.
 */
const PROFILE_KINDS = new Set(['explanation_preference'])

/** A global memory whose content came from another video is prior study of that video. */
export function isFromOtherVideo(memory: Pick<Memory, 'scope' | 'sourceVideoId' | 'memoryType'>, videoId: string): boolean {
  return memory.scope === 'global' && memory.sourceVideoId !== null && memory.sourceVideoId !== videoId && !PROFILE_KINDS.has(memory.memoryType)
}

/**
 * The videos the user studied, except this one, with how far they got: the furthest position
 * any session reached or asked about. Only that part counts as studied.
 */
const STUDIED = `
  studied AS (
    SELECT s.video_id, v.title, v.source_id,
           max(greatest(s.current_position_ms, COALESCE(m.max_ms, 0))) AS horizon_ms,
           (array_agg(s.id ORDER BY s.last_active_at DESC))[1] AS session_id,
           max(s.last_active_at) AS studied_at
    FROM study_sessions s
    JOIN videos v ON v.id = s.video_id
    LEFT JOIN LATERAL (SELECT max(video_timestamp_ms) AS max_ms FROM messages WHERE session_id = s.id) m ON true
    WHERE s.user_id = $1 AND s.video_id <> $3
    GROUP BY s.video_id, v.title, v.source_id
  )`

/** Parts of other videos the user already watched, by meaning (Etapa 3.2 layer 5). */
export async function priorPassages(
  db: Queryable,
  userId: string,
  embedding: readonly number[],
  options: { excludeVideoId: string; k: number },
): Promise<PriorStudyItem[]> {
  const { rows } = await db.query<{
    id: string
    video_id: string
    start_ms: number
    end_ms: number
    text: string
    title: string
    source_id: string
    session_id: string
    studied_at: Date
    distance: number
  }>(
    `WITH ${STUDIED},
     candidates AS MATERIALIZED (
       SELECT c.id, c.video_id, c.start_ms, c.end_ms, c.text, c.embedding <=> $2::vector AS distance
       FROM transcript_chunks c JOIN studied s ON s.video_id = c.video_id
       WHERE c.embedding IS NOT NULL AND c.start_ms <= s.horizon_ms
       ORDER BY c.embedding <=> $2::vector
       LIMIT $4
     )
     SELECT c.*, s.title, s.source_id, s.session_id, s.studied_at
     FROM candidates c JOIN studied s ON s.video_id = c.video_id ORDER BY c.distance`,
    [userId, toVectorLiteral(embedding), options.excludeVideoId, options.k],
  )
  return rows.map((row) => ({
    kind: 'passage',
    id: row.id,
    scope: 'cross_video',
    label: 'transcript',
    text: row.text,
    videoId: row.video_id,
    videoTitle: row.title,
    sourceId: row.source_id,
    sessionId: row.session_id,
    startMs: row.start_ms,
    endMs: row.end_ms,
    origin: 'video_transcript',
    similarity: 1 - row.distance,
    createdAt: row.studied_at.toISOString(),
    updatedAt: row.studied_at.toISOString(),
  }))
}

interface PriorMemoryRow {
  id: string
  memory_type: string
  content: string
  origin: Memory['origin']
  video_id: string | null
  video_title: string | null
  source_id: string | null
  source_session_id: string | null
  source_timestamp_ms: number | null
  created_at: Date
  updated_at: Date
  distance: number
}

/** Memories saved while studying other videos (video scope), by meaning. */
export async function priorMemories(
  db: Queryable,
  userId: string,
  embedding: readonly number[],
  options: { excludeVideoId: string; k: number },
): Promise<PriorStudyItem[]> {
  const { rows } = await db.query<PriorMemoryRow>(
    `WITH candidates AS MATERIALIZED (
       SELECT m.*, m.embedding <=> $2::vector AS distance FROM memories m
       WHERE m.user_id = $1 AND m.embedding IS NOT NULL AND m.scope = 'video' AND m.scope_id <> $3
       ORDER BY m.embedding <=> $2::vector LIMIT $4
     )
     SELECT c.id, c.memory_type, c.content, c.origin, c.source_video_id AS video_id, v.title AS video_title, v.source_id,
            c.source_session_id, c.source_timestamp_ms, c.created_at, c.updated_at, c.distance
     FROM candidates c LEFT JOIN videos v ON v.id = c.source_video_id ORDER BY c.distance`,
    [userId, toVectorLiteral(embedding), options.excludeVideoId, options.k],
  )
  return rows.map((row) => ({
    kind: 'memory',
    id: row.id,
    scope: 'cross_video',
    label: row.memory_type,
    text: row.content,
    videoId: row.video_id,
    videoTitle: row.video_title,
    sourceId: row.source_id,
    sessionId: row.source_session_id,
    startMs: row.source_timestamp_ms,
    endMs: null,
    origin: row.origin,
    similarity: 1 - row.distance,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }))
}

/**
 * A global memory found by the memory layer whose content came from another video, as a
 * prior-study item of that video (Etapa 3.2: it gets the cross-video policy, not the memory one).
 */
export async function globalAsPriorStudy(db: Queryable, memories: readonly MemoryHit[]): Promise<PriorStudyItem[]> {
  if (memories.length === 0) return []
  const videoIds = [...new Set(memories.map((m) => m.sourceVideoId).filter((id): id is string => id !== null))]
  const { rows } = await db.query<{ id: string; title: string; source_id: string }>('SELECT id, title, source_id FROM videos WHERE id = ANY($1)', [videoIds])
  const videos = new Map(rows.map((row) => [row.id, row]))
  return memories.map((memory) => {
    const video = memory.sourceVideoId ? videos.get(memory.sourceVideoId) : undefined
    return {
      kind: 'memory',
      id: memory.id,
      scope: 'cross_video',
      label: memory.memoryType,
      text: memory.content,
      videoId: memory.sourceVideoId,
      videoTitle: video?.title ?? null,
      sourceId: video?.source_id ?? null,
      sessionId: memory.sourceSessionId ?? null,
      startMs: memory.sourceTimestampMs,
      endMs: null,
      origin: memory.origin,
      similarity: memory.similarity,
      createdAt: memory.createdAt,
      updatedAt: memory.createdAt,
    }
  })
}

/**
 * Earlier lines of thought (threads) of other sessions, by meaning: an earlier session of this
 * video is scope "video", another video is "cross_video".
 */
export async function priorThreads(
  db: Queryable,
  userId: string,
  embedding: readonly number[],
  options: { videoId: string; excludeSessionId: string; k: number },
): Promise<PriorStudyItem[]> {
  const { rows } = await db.query<{
    id: string
    title: string
    summary: string
    video_id: string
    session_id: string
    video_title: string
    source_id: string
    position_ms: number | null
    created_at: Date
    last_message_at: Date
    distance: number
  }>(
    `WITH candidates AS MATERIALIZED (
       SELECT t.*, t.embedding <=> $2::vector AS distance FROM threads t
       WHERE t.user_id = $1 AND t.embedding IS NOT NULL AND t.session_id <> $3
       ORDER BY t.embedding <=> $2::vector LIMIT $4
     )
     SELECT c.id, c.title, c.summary, c.video_id, c.session_id, v.title AS video_title, v.source_id, c.created_at,
            c.last_message_at, c.distance,
            (SELECT max(m.video_timestamp_ms) FROM messages m WHERE m.thread_id = c.id) AS position_ms
     FROM candidates c JOIN videos v ON v.id = c.video_id ORDER BY c.distance`,
    [userId, toVectorLiteral(embedding), options.excludeSessionId, options.k],
  )
  return rows.map((row) => ({
    kind: 'thread',
    id: row.id,
    scope: row.video_id === options.videoId ? 'video' : 'cross_video',
    label: 'conversation',
    text: `${row.title}: ${row.summary}`,
    videoId: row.video_id,
    videoTitle: row.video_title,
    sourceId: row.source_id,
    sessionId: row.session_id,
    startMs: row.position_ms,
    endMs: null,
    origin: null,
    similarity: 1 - row.distance,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.last_message_at.toISOString(),
  }))
}
