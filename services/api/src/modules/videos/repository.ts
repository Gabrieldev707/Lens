import type { TranscriptSource, TranscriptStatus, Video, VideoChapter, VideoLibraryItem } from '@lens/schemas'
import { toIso, type Queryable } from '../../db/pool'

interface VideoRow {
  id: string
  source_type: 'youtube'
  source_id: string
  source_url: string
  title: string
  channel_name: string | null
  duration_ms: number | null
  thumbnail_url: string | null
  transcript_status: TranscriptStatus
  transcript_source: TranscriptSource | null
  transcript_language: string | null
  transcript_error: string | null
  created_at: Date
}

export function mapVideo(row: VideoRow): Video {
  return {
    id: row.id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    sourceUrl: row.source_url,
    title: row.title,
    channelName: row.channel_name,
    durationMs: row.duration_ms,
    thumbnailUrl: row.thumbnail_url,
    transcriptStatus: row.transcript_status,
    transcriptSource: row.transcript_source,
    transcriptLanguage: row.transcript_language,
    transcriptError: row.transcript_error,
    createdAt: toIso(row.created_at),
  }
}

export async function getVideo(db: Queryable, id: string): Promise<Video | null> {
  const { rows } = await db.query<VideoRow>('SELECT * FROM videos WHERE id = $1', [id])
  return rows[0] ? mapVideo(rows[0]) : null
}

/** Library (spec §5.1): videos ordered by recent study, each with its latest session. */
export async function listLibrary(db: Queryable, userId: string, limit = 100): Promise<VideoLibraryItem[]> {
  const { rows } = await db.query<
    VideoRow & { s_id: string | null; s_position: number | null; s_last: Date | null; s_completed: Date | null }
  >(
    `SELECT v.*, s.id AS s_id, s.current_position_ms AS s_position, s.last_active_at AS s_last, s.completed_at AS s_completed
     FROM videos v
     LEFT JOIN LATERAL (
       SELECT * FROM study_sessions s WHERE s.video_id = v.id AND s.user_id = $1
       ORDER BY s.last_active_at DESC LIMIT 1
     ) s ON true
     ORDER BY COALESCE(s.last_active_at, v.created_at) DESC
     LIMIT $2`,
    [userId, limit],
  )
  return rows.map((row) => ({
    video: mapVideo(row),
    lastSession:
      row.s_id && row.s_last
        ? {
            id: row.s_id,
            currentPositionMs: row.s_position ?? 0,
            lastActiveAt: toIso(row.s_last),
            completedAt: row.s_completed ? toIso(row.s_completed) : null,
          }
        : null,
  }))
}

export async function findVideoBySource(db: Queryable, sourceType: 'youtube', sourceId: string): Promise<Video | null> {
  const { rows } = await db.query<VideoRow>('SELECT * FROM videos WHERE source_type = $1 AND source_id = $2', [
    sourceType,
    sourceId,
  ])
  return rows[0] ? mapVideo(rows[0]) : null
}

export interface NewVideo {
  sourceId: string
  sourceUrl: string
  title: string
  channelName: string | null
  durationMs: number | null
  thumbnailUrl: string | null
}

/** Inserts or returns the existing row for the same source (idempotent under races). */
export async function upsertYouTubeVideo(db: Queryable, video: NewVideo): Promise<{ video: Video; created: boolean }> {
  const { rows } = await db.query<VideoRow & { inserted: boolean }>(
    `INSERT INTO videos (source_type, source_id, source_url, title, channel_name, duration_ms, thumbnail_url)
     VALUES ('youtube', $1, $2, $3, $4, $5, $6)
     ON CONFLICT (source_type, source_id) DO UPDATE SET source_type = EXCLUDED.source_type
     RETURNING *, (xmax = 0) AS inserted`,
    [video.sourceId, video.sourceUrl, video.title, video.channelName, video.durationMs, video.thumbnailUrl],
  )
  const row = rows[0]
  if (!row) throw new Error('upsert returned no row')
  return { video: mapVideo(row), created: row.inserted }
}

export async function setTranscriptStatus(
  db: Queryable,
  id: string,
  status: TranscriptStatus,
  fields: { error?: string | null; source?: TranscriptSource; language?: string | null } = {},
): Promise<void> {
  await db.query(
    `UPDATE videos SET
       transcript_status = $2,
       transcript_error = $3,
       transcript_source = COALESCE($4, transcript_source),
       transcript_language = CASE WHEN $5::boolean THEN $6 ELSE transcript_language END
     WHERE id = $1`,
    [id, status, fields.error ?? null, fields.source ?? null, fields.language !== undefined, fields.language ?? null],
  )
}

/** Fills the duration when metadata lacked it (the player reports it reliably). */
export async function setDurationIfUnknown(db: Queryable, id: string, durationMs: number): Promise<void> {
  await db.query('UPDATE videos SET duration_ms = $2 WHERE id = $1 AND duration_ms IS NULL', [id, durationMs])
}

export async function listVideosInStatus(db: Queryable, statuses: readonly TranscriptStatus[]): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>('SELECT id FROM videos WHERE transcript_status = ANY($1)', [statuses])
  return rows.map((row) => row.id)
}

export async function replaceChapters(
  db: Queryable,
  videoId: string,
  chapters: readonly { startMs: number; endMs: number | null; title: string }[],
): Promise<void> {
  await db.query('DELETE FROM video_chapters WHERE video_id = $1', [videoId])
  if (chapters.length === 0) return
  await db.query(
    `INSERT INTO video_chapters (video_id, start_ms, end_ms, title)
     SELECT $1, c.start_ms, c.end_ms, c.title
     FROM jsonb_to_recordset($2::jsonb) AS c(start_ms bigint, end_ms bigint, title text)`,
    [videoId, JSON.stringify(chapters.map((c) => ({ start_ms: c.startMs, end_ms: c.endMs, title: c.title })))],
  )
}

export async function listChapters(db: Queryable, videoId: string): Promise<VideoChapter[]> {
  const { rows } = await db.query<{ id: string; start_ms: number; end_ms: number | null; title: string }>(
    'SELECT id, start_ms, end_ms, title FROM video_chapters WHERE video_id = $1 ORDER BY start_ms',
    [videoId],
  )
  return rows.map((row) => ({ id: row.id, startMs: row.start_ms, endMs: row.end_ms, title: row.title }))
}
