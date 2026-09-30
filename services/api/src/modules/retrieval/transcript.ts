import type { TranscriptSegment, VideoChapter } from '@lens/schemas'
import type { Queryable } from '../../db/pool'
import { toVectorLiteral } from '../../db/vector'
import { listSegments } from '../transcripts/repository'

/**
 * Temporal retrieval (spec §13.5): what was just said around the current position.
 * Deictic questions ("isso", "o que ele falou agora?") resolve against this first.
 */
export interface TemporalWindow {
  fromMs: number
  toMs: number
  segments: TranscriptSegment[]
}

export async function temporalWindow(
  db: Queryable,
  videoId: string,
  positionMs: number,
  options: { beforeMs?: number; afterMs?: number } = {},
): Promise<TemporalWindow> {
  const fromMs = Math.max(0, positionMs - (options.beforeMs ?? 120_000))
  const toMs = positionMs + (options.afterMs ?? 10_000)
  return { fromMs, toMs, segments: await listSegments(db, videoId, { fromMs, toMs }) }
}

export interface ChunkHit {
  id: string
  seq: number
  startMs: number
  endMs: number
  text: string
  similarity: number
  /** Whether the user has already reached this part of the video (spoiler awareness, §41). */
  watched: boolean
}

/** Semantic retrieval over one video's chunks via pgvector HNSW (cosine). */
export async function semanticTranscriptSearch(
  db: Queryable,
  videoId: string,
  embedding: readonly number[],
  options: { k?: number; minSimilarity?: number; positionMs?: number } = {},
): Promise<ChunkHit[]> {
  const { rows } = await db.query<{
    id: string
    seq: number
    start_ms: number
    end_ms: number
    text: string
    distance: number
  }>(
    `WITH candidates AS MATERIALIZED (
       SELECT id, seq, start_ms, end_ms, text, embedding <=> $2::vector AS distance
       FROM transcript_chunks
       WHERE video_id = $1 AND embedding IS NOT NULL
       ORDER BY embedding <=> $2::vector
       LIMIT $3
     )
     SELECT * FROM candidates ORDER BY distance`,
    [videoId, toVectorLiteral(embedding), options.k ?? 6],
  )
  const position = options.positionMs ?? Number.MAX_SAFE_INTEGER
  return rows
    .map((row) => ({
      id: row.id,
      seq: row.seq,
      startMs: row.start_ms,
      endMs: row.end_ms,
      text: row.text,
      similarity: 1 - row.distance,
      watched: row.start_ms <= position,
    }))
    .filter((hit) => hit.similarity >= (options.minSimilarity ?? 0.2))
}

export async function chapterAt(db: Queryable, videoId: string, positionMs: number): Promise<VideoChapter | null> {
  const { rows } = await db.query<{ id: string; start_ms: number; end_ms: number | null; title: string }>(
    `SELECT id, start_ms, end_ms, title FROM video_chapters
     WHERE video_id = $1 AND start_ms <= $2
     ORDER BY start_ms DESC LIMIT 1`,
    [videoId, positionMs],
  )
  const row = rows[0]
  return row ? { id: row.id, startMs: row.start_ms, endMs: row.end_ms, title: row.title } : null
}
