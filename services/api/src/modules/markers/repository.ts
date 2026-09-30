import type { MarkerType, TimelineMarker, UpdateMarkerRequest } from '@lens/schemas'
import { toIso, type Queryable } from '../../db/pool'

interface MarkerRow {
  id: string
  session_id: string
  video_id: string
  timestamp_ms: number
  type: MarkerType
  title: string
  content: string | null
  created_by: 'user' | 'assistant'
  created_at: Date
}

function mapMarker(row: MarkerRow): TimelineMarker {
  return {
    id: row.id,
    sessionId: row.session_id,
    videoId: row.video_id,
    timestampMs: row.timestamp_ms,
    type: row.type,
    title: row.title,
    content: row.content,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
  }
}

export interface NewMarker {
  sessionId: string
  videoId: string
  userId: string
  threadId: string | null
  messageId?: string | null
  timestampMs: number
  type: MarkerType
  title: string
  content: string | null
  createdBy: 'user' | 'assistant'
}

export async function insertMarker(db: Queryable, marker: NewMarker): Promise<TimelineMarker> {
  const { rows } = await db.query<MarkerRow>(
    `INSERT INTO timeline_markers (session_id, video_id, user_id, thread_id, message_id, timestamp_ms, type, title, content, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [
      marker.sessionId,
      marker.videoId,
      marker.userId,
      marker.threadId,
      marker.messageId ?? null,
      marker.timestampMs,
      marker.type,
      marker.title,
      marker.content,
      marker.createdBy,
    ],
  )
  const row = rows[0]
  if (!row) throw new Error('marker insert returned no row')
  return mapMarker(row)
}

/**
 * A marker the companion places: when it already placed one of this type at this moment in this
 * session (a retry of a reply that failed after its tool ran, or the same request twice), that one
 * is kept, and attached to the new reply if its own reply was discarded. Never two markers.
 */
export async function placeAssistantMarker(db: Queryable, marker: NewMarker): Promise<TimelineMarker> {
  const { rows } = await db.query<MarkerRow>(
    `UPDATE timeline_markers SET message_id = COALESCE(message_id, $4)
     WHERE id = (SELECT id FROM timeline_markers WHERE session_id = $1 AND timestamp_ms = $2 AND type = $3 AND created_by = 'assistant' ORDER BY created_at LIMIT 1)
     RETURNING *`,
    [marker.sessionId, marker.timestampMs, marker.type, marker.messageId ?? null],
  )
  const existing = rows[0]
  return existing ? mapMarker(existing) : insertMarker(db, { ...marker, createdBy: 'assistant' })
}

/** All of the user's markers on a video, across sessions (video memory, §11.2). */
export async function listVideoMarkers(db: Queryable, userId: string, videoId: string): Promise<TimelineMarker[]> {
  const { rows } = await db.query<MarkerRow>(
    'SELECT * FROM timeline_markers WHERE user_id = $1 AND video_id = $2 ORDER BY timestamp_ms',
    [userId, videoId],
  )
  return rows.map(mapMarker)
}

export async function countSessionMarkers(db: Queryable, sessionId: string): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM timeline_markers WHERE session_id = $1',
    [sessionId],
  )
  return rows[0]?.count ?? 0
}

export async function updateMarker(
  db: Queryable,
  userId: string,
  id: string,
  patch: UpdateMarkerRequest,
): Promise<TimelineMarker | null> {
  const { rows } = await db.query<MarkerRow>(
    `UPDATE timeline_markers SET
       type = COALESCE($3, type),
       title = COALESCE($4, title),
       content = CASE WHEN $5::boolean THEN $6 ELSE content END
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [id, userId, patch.type ?? null, patch.title ?? null, patch.content !== undefined, patch.content ?? null],
  )
  return rows[0] ? mapMarker(rows[0]) : null
}

export async function deleteMarker(db: Queryable, userId: string, id: string): Promise<boolean> {
  const result = await db.query('DELETE FROM timeline_markers WHERE id = $1 AND user_id = $2', [id, userId])
  return (result.rowCount ?? 0) > 0
}
