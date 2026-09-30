import type { ResumeBundle, StudySession } from '@lens/schemas'
import type { Queryable } from '../../db/pool'
import { countSessionMarkers } from '../markers/repository'
import { latestSessionHypothesis } from '../memory/hypotheses'
import { chapterAt } from '../retrieval/transcript'
import { listSegments } from '../transcripts/repository'
import { getVideo } from '../videos/repository'
import { getSession, getThread, listMessages } from './repository'

const LOCAL_TRANSCRIPT_MS = 40_000
const EARLIER_FALLBACK_MS = 120_000
const CHAPTER_REACH_MS = 10 * 60_000

/**
 * Spec §12.2 / §28: reconstruct the mental state, not just the playback position —
 * saved timestamp, thread summary, latest question, transcript around the position.
 */
export async function buildResumeBundle(db: Queryable, session: StudySession): Promise<ResumeBundle | null> {
  const position = session.currentPositionMs
  const [video, thread, recent, localTranscript, markerCount, chapter, hypothesis] = await Promise.all([
    getVideo(db, session.videoId),
    session.activeThreadId ? getThread(db, session.activeThreadId) : Promise.resolve(null),
    listMessages(db, session.id, { limit: 6, onlyComplete: true }),
    listSegments(db, session.videoId, { fromMs: Math.max(0, position - LOCAL_TRANSCRIPT_MS), toMs: position + 2_000 }),
    countSessionMarkers(db, session.id),
    chapterAt(db, session.videoId, position),
    latestSessionHypothesis(db, session.userId, session.id),
  ])
  if (!video) return null

  const nearChapterStart =
    chapter !== null && position - chapter.startMs <= CHAPTER_REACH_MS && chapter.startMs < position - 5_000
  return {
    session,
    video,
    thread,
    lastUserMessage: recent.findLast((m) => m.role === 'user') ?? null,
    hypothesis,
    localTranscript,
    markerCount,
    earlierStartMs: nearChapterStart ? chapter.startMs : Math.max(0, position - EARLIER_FALLBACK_MS),
  }
}

/** The most recent unfinished session worth returning to (spec §12.2 "LENS opens and shows"). */
export async function findResumeCandidate(db: Queryable, userId: string): Promise<StudySession | null> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT s.id FROM study_sessions s
     WHERE s.user_id = $1
       AND s.completed_at IS NULL
       AND s.last_active_at > now() - interval '60 days'
       AND (s.current_position_ms > 15000 OR EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id))
     ORDER BY s.last_active_at DESC
     LIMIT 1`,
    [userId],
  )
  return rows[0] ? getSession(db, userId, rows[0].id) : null
}
