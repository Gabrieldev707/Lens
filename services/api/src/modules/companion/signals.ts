import type { Queryable } from '../../db/pool'
import { recentQuizGaps } from '../quizzes/repository'

/**
 * Spec §25 Next Step inputs: concepts studied, unanswered questions, quiz errors, repeated
 * confusion, video history, current learning path. Read only for next-step turns, so the
 * cost stays off ordinary questions. Hypotheses and open questions join in Phase 7.
 */
export interface StudySignals {
  quizGaps: { prompt: string; missing: string }[]
  weaknesses: string[]
  uncertainPoints: string[]
  openQuestions: string[]
  threads: { title: string; summary: string; status: string }[]
  recentVideos: string[]
}

export async function gatherStudySignals(db: Queryable, userId: string, videoId: string): Promise<StudySignals> {
  const [gaps, weaknesses, summary, threads, videos] = await Promise.all([
    recentQuizGaps(db, userId, videoId, 5),
    db.query<{ content: string }>(
      `SELECT content FROM memories
       WHERE user_id = $1 AND scope = 'video' AND scope_id = $2 AND memory_type = 'weakness'
       ORDER BY importance DESC, updated_at DESC LIMIT 3`,
      [userId, videoId],
    ),
    db.query<{ content: { uncertainPoints?: string[]; openQuestions?: string[] } }>(
      `SELECT content FROM session_summaries WHERE user_id = $1 AND video_id = $2 ORDER BY created_at DESC LIMIT 1`,
      [userId, videoId],
    ),
    db.query<{ title: string; summary: string; status: string }>(
      `SELECT title, summary, status FROM threads WHERE user_id = $1 AND video_id = $2 ORDER BY last_message_at DESC LIMIT 5`,
      [userId, videoId],
    ),
    db.query<{ title: string }>(
      `SELECT v.title FROM videos v
       JOIN LATERAL (SELECT max(last_active_at) AS at FROM study_sessions s WHERE s.video_id = v.id AND s.user_id = $1) s ON s.at IS NOT NULL
       WHERE v.id <> $2 ORDER BY s.at DESC LIMIT 5`,
      [userId, videoId],
    ),
  ])
  const latest = summary.rows[0]?.content
  return {
    quizGaps: gaps.map((g) => ({ prompt: g.prompt, missing: g.missing })),
    weaknesses: weaknesses.rows.map((r) => r.content),
    uncertainPoints: latest?.uncertainPoints ?? [],
    openQuestions: latest?.openQuestions ?? [],
    threads: threads.rows,
    recentVideos: videos.rows.map((r) => r.title),
  }
}

export function renderStudySignals(signals: StudySignals): string | null {
  const lines: string[] = []
  const section = (label: string, items: string[]) => {
    if (items.length > 0) lines.push(`${label}:`, ...items.map((item) => `- ${item}`))
  }
  section('Weaknesses found in quizzes', signals.weaknesses)
  section(
    'Quiz answers that missed something',
    signals.quizGaps.map((g) => `${g.prompt}${g.missing ? ` (missing: ${g.missing})` : ''}`),
  )
  section('Still uncertain (last session summary)', signals.uncertainPoints)
  section('Open questions (last session summary)', signals.openQuestions)
  section('Lines of thought on this video', signals.threads.map((t) => `${t.title} (${t.status}): ${t.summary}`))
  section('Other videos studied recently', signals.recentVideos)
  if (lines.length === 0) return null
  return ['<study_signals note="use these to recommend the next step; do not recommend by popularity">', ...lines, '</study_signals>'].join('\n')
}
