import type {
  InputMode,
  Quiz,
  QuizAttempt,
  QuizFeedback,
  QuizFormat,
  QuizLevel,
  QuizQuestion,
  QuizVerdict,
  QuizWeakness,
} from '@lens/schemas'
import { toIso, toIsoOrNull, type Queryable } from '../../db/pool'

interface QuizRow {
  id: string
  session_id: string
  scope: 'recent' | 'video'
  status: 'active' | 'completed' | 'abandoned'
  weakness: QuizWeakness | null
  position_ms: number
  created_at: Date
  completed_at: Date | null
}

export interface QuestionRow {
  id: string
  quiz_id: string
  seq: number
  level: QuizLevel
  format: QuizFormat
  prompt: string
  choices: string[]
  answer_key: string
  correct_choice: number | null
  explanation: string
  source_start_ms: number | null
}

interface AttemptRow {
  id: string
  question_id: string
  answer: string
  input_mode: InputMode
  verdict: QuizVerdict
  feedback: QuizFeedback
  created_at: Date
}

function mapAttempt(row: AttemptRow): QuizAttempt {
  return {
    id: row.id,
    questionId: row.question_id,
    answer: row.answer,
    inputMode: row.input_mode,
    verdict: row.verdict,
    feedback: row.feedback,
    createdAt: toIso(row.created_at),
  }
}

export function mapQuestion(row: QuestionRow, attempt: AttemptRow | null): QuizQuestion {
  return {
    id: row.id,
    seq: row.seq,
    level: row.level,
    format: row.format,
    prompt: row.prompt,
    choices: row.choices,
    sourceStartMs: row.source_start_ms,
    attempt: attempt ? mapAttempt(attempt) : null,
    reveal: attempt ? { answerKey: row.answer_key, explanation: row.explanation, correctChoice: row.correct_choice } : null,
  }
}

export interface NewQuestion {
  level: QuizLevel
  format: QuizFormat
  prompt: string
  choices: string[]
  correctChoice: number | null
  answerKey: string
  explanation: string
  sourceStartMs: number | null
}

export async function createQuiz(
  db: Queryable,
  quiz: { sessionId: string; userId: string; videoId: string; scope: 'recent' | 'video'; positionMs: number },
  questions: readonly NewQuestion[],
): Promise<string> {
  // A new quiz replaces an unfinished one (the partial unique index allows one active).
  await db.query("UPDATE quizzes SET status = 'abandoned' WHERE session_id = $1 AND status = 'active'", [quiz.sessionId])
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO quizzes (session_id, user_id, video_id, scope, position_ms) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [quiz.sessionId, quiz.userId, quiz.videoId, quiz.scope, quiz.positionMs],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('quiz insert returned no row')
  await db.query(
    `INSERT INTO quiz_questions (quiz_id, seq, level, format, prompt, choices, correct_choice, answer_key, explanation, source_start_ms)
     SELECT $1, q.seq, q.level, q.format, q.prompt, q.choices, q.correct_choice, q.answer_key, q.explanation, q.source_start_ms
     FROM jsonb_to_recordset($2::jsonb) AS q(seq int, level text, format text, prompt text, choices jsonb, correct_choice int,
                                           answer_key text, explanation text, source_start_ms bigint)`,
    [
      id,
      JSON.stringify(
        questions.map((q, seq) => ({
          seq,
          level: q.level,
          format: q.format,
          prompt: q.prompt,
          choices: q.choices,
          correct_choice: q.correctChoice,
          answer_key: q.answerKey,
          explanation: q.explanation,
          source_start_ms: q.sourceStartMs,
        })),
      ),
    ],
  )
  return id
}

export async function getQuiz(db: Queryable, userId: string, quizId: string): Promise<Quiz | null> {
  const { rows } = await db.query<QuizRow>('SELECT * FROM quizzes WHERE id = $1 AND user_id = $2', [quizId, userId])
  const quiz = rows[0]
  if (!quiz) return null
  const [questions, attempts] = await Promise.all([
    db.query<QuestionRow>('SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY seq', [quizId]),
    db.query<AttemptRow>(
      `SELECT DISTINCT ON (a.question_id) a.* FROM quiz_attempts a
       JOIN quiz_questions q ON q.id = a.question_id
       WHERE q.quiz_id = $1 ORDER BY a.question_id, a.created_at DESC`,
      [quizId],
    ),
  ])
  const latest = new Map(attempts.rows.map((a) => [a.question_id, a]))
  return {
    id: quiz.id,
    sessionId: quiz.session_id,
    scope: quiz.scope,
    status: quiz.status,
    positionMs: quiz.position_ms,
    questions: questions.rows.map((q) => mapQuestion(q, latest.get(q.id) ?? null)),
    weakness: quiz.weakness,
    createdAt: toIso(quiz.created_at),
    completedAt: toIsoOrNull(quiz.completed_at),
  }
}

export async function getActiveQuizId(db: Queryable, userId: string, sessionId: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM quizzes WHERE session_id = $1 AND user_id = $2 AND status = 'active'",
    [sessionId, userId],
  )
  return rows[0]?.id ?? null
}

export async function getQuestionForUser(
  db: Queryable,
  userId: string,
  questionId: string,
): Promise<(QuestionRow & { quiz_status: string; session_id: string; video_id: string }) | null> {
  const { rows } = await db.query<QuestionRow & { quiz_status: string; session_id: string; video_id: string }>(
    `SELECT q.*, z.status AS quiz_status, z.session_id, z.video_id
     FROM quiz_questions q JOIN quizzes z ON z.id = q.quiz_id
     WHERE q.id = $1 AND z.user_id = $2`,
    [questionId, userId],
  )
  return rows[0] ?? null
}

export async function insertAttempt(
  db: Queryable,
  attempt: { questionId: string; userId: string; answer: string; inputMode: InputMode; verdict: QuizVerdict; feedback: QuizFeedback },
): Promise<AttemptRow> {
  const { rows } = await db.query<AttemptRow>(
    `INSERT INTO quiz_attempts (question_id, user_id, answer, input_mode, verdict, feedback)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [attempt.questionId, attempt.userId, attempt.answer, attempt.inputMode, attempt.verdict, JSON.stringify(attempt.feedback)],
  )
  const row = rows[0]
  if (!row) throw new Error('attempt insert returned no row')
  return row
}

export async function completeQuiz(db: Queryable, quizId: string, weakness: QuizWeakness | null): Promise<void> {
  await db.query(
    "UPDATE quizzes SET status = 'completed', completed_at = now(), weakness = $2 WHERE id = $1",
    [quizId, weakness ? JSON.stringify(weakness) : null],
  )
}

/** Recent quiz gaps for a video (spec §25 next-step inputs: quiz errors). */
export async function recentQuizGaps(
  db: Queryable,
  userId: string,
  videoId: string,
  limit = 5,
): Promise<{ prompt: string; verdict: QuizVerdict; missing: string }[]> {
  const { rows } = await db.query<{ prompt: string; verdict: QuizVerdict; missing: string }>(
    `SELECT q.prompt, a.verdict, a.feedback->>'whatWasMissing' AS missing
     FROM quiz_attempts a
     JOIN quiz_questions q ON q.id = a.question_id
     JOIN quizzes z ON z.id = q.quiz_id
     WHERE a.user_id = $1 AND z.video_id = $2 AND a.verdict <> 'correct'
     ORDER BY a.created_at DESC LIMIT $3`,
    [userId, videoId, limit],
  )
  return rows
}
