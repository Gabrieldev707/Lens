import type {
  CompanionMode,
  InputMode,
  Message,
  MessageMetadata,
  MessageStatus,
  StudySession,
  Thread,
} from '@lens/schemas'
import { toIso, toIsoOrNull, type Queryable } from '../../db/pool'

interface SessionRow {
  id: string
  user_id: string
  video_id: string
  current_position_ms: number
  active_thread_id: string | null
  current_mode: CompanionMode
  study_mode_enabled: boolean
  learning_goal: string | null
  started_at: Date
  last_active_at: Date
  completed_at: Date | null
}

function mapSession(row: SessionRow): StudySession {
  return {
    id: row.id,
    userId: row.user_id,
    videoId: row.video_id,
    currentPositionMs: row.current_position_ms,
    activeThreadId: row.active_thread_id,
    currentMode: row.current_mode,
    studyModeEnabled: row.study_mode_enabled,
    learningGoal: row.learning_goal,
    startedAt: toIso(row.started_at),
    lastActiveAt: toIso(row.last_active_at),
    completedAt: toIsoOrNull(row.completed_at),
  }
}

export async function getSession(db: Queryable, userId: string, id: string): Promise<StudySession | null> {
  const { rows } = await db.query<SessionRow>('SELECT * FROM study_sessions WHERE id = $1 AND user_id = $2', [id, userId])
  return rows[0] ? mapSession(rows[0]) : null
}

/** Returns the open session for this video, creating it if needed (race-safe via the partial unique index). */
export async function openSession(db: Queryable, userId: string, videoId: string): Promise<{ session: StudySession; created: boolean }> {
  const inserted = await db.query<SessionRow>(
    `INSERT INTO study_sessions (user_id, video_id) VALUES ($1, $2)
     ON CONFLICT (user_id, video_id) WHERE completed_at IS NULL DO NOTHING
     RETURNING *`,
    [userId, videoId],
  )
  if (inserted.rows[0]) return { session: mapSession(inserted.rows[0]), created: true }
  const { rows } = await db.query<SessionRow>(
    'SELECT * FROM study_sessions WHERE user_id = $1 AND video_id = $2 AND completed_at IS NULL',
    [userId, videoId],
  )
  const row = rows[0]
  if (!row) throw new Error('open session vanished during creation')
  return { session: mapSession(row), created: false }
}

/**
 * Persists the playback position. Writes carry the client's observation time so a late,
 * offline-queued write can never move the session backwards (spec §64).
 */
export async function updatePosition(
  db: Queryable,
  userId: string,
  id: string,
  positionMs: number,
  observedAt: Date = new Date(),
): Promise<StudySession | null> {
  const { rows } = await db.query<SessionRow>(
    `UPDATE study_sessions
     SET current_position_ms = CASE WHEN $4 >= position_observed_at THEN $3 ELSE current_position_ms END,
         position_observed_at = GREATEST(position_observed_at, $4),
         last_active_at = GREATEST(last_active_at, $4)
     WHERE id = $1 AND user_id = $2
     RETURNING *`,
    [id, userId, positionMs, observedAt],
  )
  return rows[0] ? mapSession(rows[0]) : null
}

export async function completeSession(db: Queryable, userId: string, id: string): Promise<StudySession | null> {
  const { rows } = await db.query<SessionRow>(
    'UPDATE study_sessions SET completed_at = COALESCE(completed_at, now()), last_active_at = now() WHERE id = $1 AND user_id = $2 RETURNING *',
    [id, userId],
  )
  return rows[0] ? mapSession(rows[0]) : null
}

export async function setSessionMode(db: Queryable, id: string, mode: CompanionMode): Promise<void> {
  await db.query('UPDATE study_sessions SET current_mode = $2, last_active_at = now() WHERE id = $1', [id, mode])
}

// ---------------------------------------------------------------- messages

interface MessageRow {
  id: string
  session_id: string
  thread_id: string | null
  role: 'user' | 'assistant'
  text: string
  video_timestamp_ms: number | null
  input_mode: InputMode
  mode: CompanionMode | null
  status: MessageStatus
  reply_to_id: string | null
  metadata: MessageMetadata
  created_at: Date
}

function mapMessage(row: MessageRow): Message {
  return {
    id: row.id,
    sessionId: row.session_id,
    threadId: row.thread_id,
    role: row.role,
    text: row.text,
    videoTimestampMs: row.video_timestamp_ms,
    inputMode: row.input_mode,
    mode: row.mode,
    status: row.status,
    replyToId: row.reply_to_id,
    metadata: row.metadata,
    createdAt: toIso(row.created_at),
  }
}

export interface NewMessage {
  sessionId: string
  threadId?: string | null
  role: 'user' | 'assistant'
  text: string
  videoTimestampMs: number | null
  inputMode?: InputMode
  mode?: CompanionMode | null
  status?: MessageStatus
  replyToId?: string | null
  metadata?: MessageMetadata
}

export async function insertMessage(db: Queryable, message: NewMessage): Promise<Message> {
  const { rows } = await db.query<MessageRow>(
    `INSERT INTO messages (session_id, thread_id, role, text, video_timestamp_ms, input_mode, mode, status, reply_to_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      message.sessionId,
      message.threadId ?? null,
      message.role,
      message.text,
      message.videoTimestampMs,
      message.inputMode ?? 'text',
      message.mode ?? null,
      message.status ?? 'complete',
      message.replyToId ?? null,
      JSON.stringify(message.metadata ?? {}),
    ],
  )
  const row = rows[0]
  if (!row) throw new Error('message insert returned no row')
  return mapMessage(row)
}

/** Adds keys to a message's metadata after it was finished (the post-turn reflection's trace, Etapa 3.3). */
export async function mergeMessageMetadata(db: Queryable, id: string, patch: Record<string, unknown>): Promise<void> {
  await db.query('UPDATE messages SET metadata = metadata || $2::jsonb WHERE id = $1', [id, JSON.stringify(patch)])
}

export async function finishMessage(
  db: Queryable,
  id: string,
  fields: { text: string; status: MessageStatus; metadata: MessageMetadata; threadId?: string | null },
): Promise<Message> {
  const { rows } = await db.query<MessageRow>(
    `UPDATE messages SET text = $2, status = $3, metadata = $4, thread_id = COALESCE($5, thread_id)
     WHERE id = $1 RETURNING *`,
    [id, fields.text, fields.status, JSON.stringify(fields.metadata), fields.threadId ?? null],
  )
  const row = rows[0]
  if (!row) throw new Error(`message ${id} not found`)
  return mapMessage(row)
}

export async function getMessage(db: Queryable, sessionId: string, id: string): Promise<Message | null> {
  const { rows } = await db.query<MessageRow>('SELECT * FROM messages WHERE id = $1 AND session_id = $2', [id, sessionId])
  return rows[0] ? mapMessage(rows[0]) : null
}

/** The latest complete companion answer: conversational modes carry over from it. */
export async function lastAssistantMessage(db: Queryable, sessionId: string): Promise<Message | null> {
  const { rows } = await db.query<MessageRow>(
    `SELECT * FROM messages WHERE session_id = $1 AND role = 'assistant' AND status = 'complete'
     ORDER BY created_at DESC LIMIT 1`,
    [sessionId],
  )
  return rows[0] ? mapMessage(rows[0]) : null
}

/** Removes previous failed/cancelled answers to a user message before retrying it. */
export async function deleteFailedReplies(db: Queryable, userMessageId: string): Promise<void> {
  await db.query("DELETE FROM messages WHERE reply_to_id = $1 AND status IN ('error', 'cancelled', 'streaming')", [
    userMessageId,
  ])
}

/** Most recent messages, oldest first. */
export async function listMessages(
  db: Queryable,
  sessionId: string,
  options: { limit?: number; before?: string; onlyComplete?: boolean } = {},
): Promise<Message[]> {
  const { rows } = await db.query<MessageRow>(
    `SELECT * FROM (
       SELECT * FROM messages
       WHERE session_id = $1
         AND ($2::timestamptz IS NULL OR created_at < $2)
         AND (NOT $4 OR status = 'complete')
       ORDER BY created_at DESC
       LIMIT $3
     ) recent ORDER BY created_at ASC`,
    [sessionId, options.before ?? null, options.limit ?? 50, options.onlyComplete ?? false],
  )
  return rows.map(mapMessage)
}

// ---------------------------------------------------------------- threads

interface ThreadRow {
  id: string
  session_id: string
  title: string
  summary: string
  status: Thread['status']
  created_at: Date
  updated_at: Date
}

export function mapThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    sessionId: row.session_id,
    title: row.title,
    summary: row.summary,
    status: row.status,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

export async function listThreads(db: Queryable, sessionId: string): Promise<Thread[]> {
  const { rows } = await db.query<ThreadRow>('SELECT * FROM threads WHERE session_id = $1 ORDER BY last_message_at DESC', [sessionId])
  return rows.map(mapThread)
}

export async function getThread(db: Queryable, id: string): Promise<Thread | null> {
  const { rows } = await db.query<ThreadRow>('SELECT * FROM threads WHERE id = $1', [id])
  return rows[0] ? mapThread(rows[0]) : null
}
