import type { TranscriptSegment } from '@lens/schemas'
import type { Queryable } from '../../db/pool'
import { toVectorLiteral } from '../../db/vector'
import type { TranscriptChunkDraft } from './chunking'
import type { RawSegment } from './segments'

export async function replaceSegments(db: Queryable, videoId: string, segments: readonly RawSegment[]): Promise<void> {
  await db.query('DELETE FROM transcript_segments WHERE video_id = $1', [videoId])
  if (segments.length === 0) return
  await db.query(
    `INSERT INTO transcript_segments (video_id, seq, start_ms, end_ms, text)
     SELECT $1, s.seq, s.start_ms, s.end_ms, s.text
     FROM jsonb_to_recordset($2::jsonb) AS s(seq int, start_ms bigint, end_ms bigint, text text)`,
    [videoId, JSON.stringify(segments.map((s, seq) => ({ seq, start_ms: s.startMs, end_ms: s.endMs, text: s.text })))],
  )
}

export async function listSegments(
  db: Queryable,
  videoId: string,
  range: { fromMs?: number; toMs?: number } = {},
): Promise<TranscriptSegment[]> {
  const { rows } = await db.query<{ seq: number; start_ms: number; end_ms: number; text: string }>(
    `SELECT seq, start_ms, end_ms, text FROM transcript_segments
     WHERE video_id = $1 AND end_ms >= $2 AND start_ms <= $3
     ORDER BY start_ms`,
    [videoId, range.fromMs ?? 0, range.toMs ?? Number.MAX_SAFE_INTEGER],
  )
  return rows.map((row) => ({ seq: row.seq, startMs: row.start_ms, endMs: row.end_ms, text: row.text }))
}

export async function countSegments(db: Queryable, videoId: string): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM transcript_segments WHERE video_id = $1',
    [videoId],
  )
  return rows[0]?.count ?? 0
}

/** Replaces chunks, linking each to its chapter row by start time. */
export async function replaceChunks(
  db: Queryable,
  videoId: string,
  chunks: readonly TranscriptChunkDraft[],
  chapterIds: readonly string[],
): Promise<void> {
  await db.query('DELETE FROM transcript_chunks WHERE video_id = $1', [videoId])
  if (chunks.length === 0) return
  await db.query(
    `INSERT INTO transcript_chunks (video_id, seq, start_ms, end_ms, text, token_estimate, chapter_id)
     SELECT $1, c.seq, c.start_ms, c.end_ms, c.text, c.token_estimate, c.chapter_id
     FROM jsonb_to_recordset($2::jsonb) AS c(seq int, start_ms bigint, end_ms bigint, text text, token_estimate int, chapter_id uuid)`,
    [
      videoId,
      JSON.stringify(
        chunks.map((c) => ({
          seq: c.seq,
          start_ms: c.startMs,
          end_ms: c.endMs,
          text: c.text,
          token_estimate: c.tokenEstimate,
          chapter_id: c.chapterIndex === null ? null : (chapterIds[c.chapterIndex] ?? null),
        })),
      ),
    ],
  )
}

export async function chunksMissingEmbeddings(
  db: Queryable,
  videoId: string,
  limit: number,
): Promise<{ id: string; text: string }[]> {
  const { rows } = await db.query<{ id: string; text: string }>(
    'SELECT id, text FROM transcript_chunks WHERE video_id = $1 AND embedding IS NULL ORDER BY seq LIMIT $2',
    [videoId, limit],
  )
  return rows
}

export async function setChunkEmbeddings(
  db: Queryable,
  items: readonly { id: string; embedding: readonly number[] }[],
): Promise<void> {
  if (items.length === 0) return
  await db.query(
    `UPDATE transcript_chunks AS t SET embedding = u.embedding::vector
     FROM unnest($1::uuid[], $2::text[]) AS u(id, embedding)
     WHERE t.id = u.id`,
    [items.map((item) => item.id), items.map((item) => toVectorLiteral(item.embedding))],
  )
}
