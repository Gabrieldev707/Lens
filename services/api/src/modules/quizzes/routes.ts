import { CreateQuizRequestSchema, QuizAnswerRequestSchema } from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppContext } from '../../context'
import { withTransaction } from '../../db/pool'
import { AppError, notFound, parseInput } from '../../lib/errors'
import { getSession } from '../sessions/repository'
import { recordEvents } from '../telemetry/repository'
import { getVideo } from '../videos/repository'
import {
  completeQuiz,
  createQuiz,
  getActiveQuizId,
  getQuestionForUser,
  getQuiz,
  insertAttempt,
  mapQuestion,
  recentQuizGaps,
  type QuestionRow,
} from './repository'
import { buildQuizContext, evaluateAnswer, generateQuestions, identifyWeakness, rememberWeakness } from './service'

const IdParamsSchema = z.object({ id: z.uuid() })

export function quizRoutes(app: FastifyInstance, ctx: AppContext): void {
  const requireModel = () => {
    if (!ctx.structured) throw new AppError('ai_not_configured', 'Configure um provedor de IA (OPENAI_API_KEY ou OPENROUTER_API_KEY) para gerar e corrigir quizzes.')
    return { model: ctx.structured, ai: ctx.ai }
  }

  /** Spec §44.1: manual, post-video (scope video) or after a section (scope recent). */
  app.post('/v1/sessions/:id/quizzes', async (request, reply) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const body = parseInput(CreateQuizRequestSchema, request.body)
    const session = await getSession(ctx.db, request.userId, id)
    if (!session) throw notFound('Session')
    const video = await getVideo(ctx.db, session.videoId)
    if (!video) throw notFound('Video')
    const deps = requireModel()

    const gaps = (await recentQuizGaps(ctx.db, request.userId, video.id)).map((g) => `${g.prompt} (faltou: ${g.missing})`)
    const context = await buildQuizContext(ctx.db, video, body.scope, body.positionMs, gaps)
    const questions = await generateQuestions(deps, video, body.scope, body.positionMs, context)
    const quizId = await withTransaction(ctx.db, (tx) =>
      createQuiz(tx, { sessionId: session.id, userId: request.userId, videoId: video.id, scope: body.scope, positionMs: body.positionMs }, questions),
    )
    return reply.code(201).send(await getQuiz(ctx.db, request.userId, quizId))
  })

  app.get('/v1/sessions/:id/quizzes/active', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const quizId = await getActiveQuizId(ctx.db, request.userId, id)
    return { quiz: quizId ? await getQuiz(ctx.db, request.userId, quizId) : null }
  })

  app.post('/v1/quiz-questions/:id/attempts', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const body = parseInput(QuizAnswerRequestSchema, request.body)
    const question = await getQuestionForUser(ctx.db, request.userId, id)
    if (!question) throw notFound('Question')
    if (question.quiz_status !== 'active') throw new AppError('conflict', 'Este quiz já foi encerrado.')

    const evaluation = await evaluateAnswer(requireModel(), question, { text: body.answer, choiceIndex: body.choiceIndex })
    const attempt = await insertAttempt(ctx.db, {
      questionId: question.id,
      userId: request.userId,
      answer: body.answer,
      inputMode: body.inputMode,
      verdict: evaluation.verdict,
      feedback: evaluation.feedback,
    })
    const updated = mapQuestion(question, attempt)
    if (!updated.attempt) throw new Error('attempt missing after insert')
    return { attempt: updated.attempt, question: updated }
  })

  /** Ends the quiz and identifies at most one real weakness, remembered selectively. */
  app.post('/v1/quizzes/:id/complete', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const quiz = await getQuiz(ctx.db, request.userId, id)
    if (!quiz) throw notFound('Quiz')
    if (quiz.status !== 'active') return quiz
    const session = await getSession(ctx.db, request.userId, quiz.sessionId)
    if (!session) throw notFound('Session')

    const answered = quiz.questions.filter((q) => q.attempt)
    let weakness = null
    if (answered.length > 0) {
      const rows = await ctx.db.query<QuestionRow>('SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY seq', [quiz.id])
      const byId = new Map(rows.rows.map((row) => [row.id, row]))
      weakness = await identifyWeakness(
        requireModel(),
        answered.flatMap((q) => {
          const row = byId.get(q.id)
          return row && q.attempt
            ? [{ question: row, answer: q.attempt.answer, verdict: q.attempt.verdict, missing: q.attempt.feedback.whatWasMissing }]
            : []
        }),
      )
      if (weakness) {
        const embeddings = ctx.embeddings
        await rememberWeakness(
          {
            memory: ctx.memory,
            embed: embeddings ? async (text) => (await embeddings.embed([text]))[0] ?? null : null,
          },
          session,
          weakness,
        )
      }
    }
    await completeQuiz(ctx.db, quiz.id, weakness)
    const correct = answered.filter((q) => q.attempt?.verdict === 'correct').length
    await recordEvents(ctx.db, request.userId, [
      { name: 'quiz.completed', sessionId: session.id, videoId: session.videoId, props: { answered: answered.length, correct, weakness: weakness !== null } },
    ]).catch(() => undefined)
    return getQuiz(ctx.db, request.userId, quiz.id)
  })
}
