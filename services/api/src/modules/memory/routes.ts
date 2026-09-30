import {
  HypothesisStatusSchema,
  OpenQuestionStatusSchema,
  UpdateHypothesisRequestSchema,
  UpdateOpenQuestionRequestSchema,
  type HypothesisEventKind,
  type Memory,
} from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppContext } from '../../context'
import { MEMORY_THRESHOLDS } from '../../config/ai'
import { toIso } from '../../db/pool'
import { AppError, notFound, parseInput } from '../../lib/errors'
import { getSession } from '../sessions/repository'
import { changeHypothesis, getHypothesis, listHypotheses, listHypothesisEvents } from './hypotheses'
import { getOpenQuestion, listOpenQuestions, markSurfaced, openQuestionForPosition, setOpenQuestionStatus } from './open-questions'

const IdParamsSchema = z.object({ id: z.uuid() })
const ListQuerySchema = z.object({
  videoId: z.uuid().optional(),
  status: z.string().optional(),
})
const RelevantQuerySchema = z.object({ positionMs: z.coerce.number().int().nonnegative() })
const SurfacedSchema = z.object({ sessionId: z.uuid() })

const EVENT_BY_STATUS: Record<z.infer<typeof HypothesisStatusSchema>, Exclude<HypothesisEventKind, 'created'>> = {
  open: 'reopened',
  supported: 'supported',
  challenged: 'challenged',
  revised: 'revised',
  retired: 'retired',
}

export function memoryRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/hypotheses', async (request) => {
    const query = parseInput(ListQuerySchema, request.query)
    const statuses = query.status?.split(',').map((s) => HypothesisStatusSchema.parse(s))
    return listHypotheses(ctx.db, request.userId, { ...(query.videoId ? { videoId: query.videoId } : {}), ...(statuses ? { statuses } : {}) })
  })

  /** How a hypothesis evolved (the raw material of the Thought Trail, §48). */
  app.get('/v1/hypotheses/:id/events', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    if (!(await getHypothesis(ctx.db, request.userId, id))) throw notFound('Hypothesis')
    return listHypothesisEvents(ctx.db, request.userId, id)
  })

  /** The user revises, supports, challenges or retires a hypothesis themselves (§15). */
  app.patch('/v1/hypotheses/:id', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const body = parseInput(UpdateHypothesisRequestSchema, request.body)
    const current = await getHypothesis(ctx.db, request.userId, id)
    if (!current) throw notFound('Hypothesis')
    const kind = body.status ? EVENT_BY_STATUS[body.status] : body.statement ? 'revised' : null
    if (!kind) throw new AppError('bad_request', 'Nada para mudar na hipótese.')
    const embedding = body.statement && ctx.embeddings ? ((await ctx.embeddings.embed([body.statement]))[0] ?? null) : null
    const updated = await changeHypothesis(
      ctx.db,
      request.userId,
      id,
      {
        kind,
        statement: body.statement ?? null,
        ...(body.confidence !== undefined ? { confidence: body.confidence } : {}),
        note: body.note ?? null,
        source: 'user',
        embedding,
      },
      { sessionId: null, videoId: null, timestampMs: null },
    )
    return updated
  })

  app.get('/v1/open-questions', async (request) => {
    const query = parseInput(ListQuerySchema, request.query)
    const statuses = query.status?.split(',').map((s) => OpenQuestionStatusSchema.parse(s))
    return listOpenQuestions(ctx.db, request.userId, { ...(query.videoId ? { videoId: query.videoId } : {}), ...(statuses ? { statuses } : {}) })
  })

  app.patch('/v1/open-questions/:id', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const body = parseInput(UpdateOpenQuestionRequestSchema, request.body)
    if (!(await getOpenQuestion(ctx.db, request.userId, id))) throw notFound('Open question')
    return setOpenQuestionStatus(ctx.db, request.userId, id, body.status, body.resolution ?? null)
  })

  /**
   * Spec §16: does the part of the video being watched touch a question the user left
   * open? Vector-to-vector in SQL (no API call); strong relevance only; once per session.
   */
  app.get('/v1/sessions/:id/open-questions/relevant', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const { positionMs } = parseInput(RelevantQuerySchema, request.query)
    const session = await getSession(ctx.db, request.userId, id)
    if (!session) throw notFound('Session')
    const hit = await openQuestionForPosition(ctx.db, request.userId, session, positionMs, MEMORY_THRESHOLDS.openQuestionSurface)
    if (!hit) return { question: null, similarity: null }
    const { similarity, ...question } = hit
    return { question, similarity }
  })

  app.post('/v1/open-questions/:id/surfaced', async (request, reply) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const { sessionId } = parseInput(SurfacedSchema, request.body)
    await markSurfaced(ctx.db, request.userId, id, sessionId)
    return reply.code(204).send()
  })

  /** What LENS remembers for a video plus global memories; the user can remove any (§54). */
  app.get('/v1/memories', async (request) => {
    const { videoId } = parseInput(ListQuerySchema, request.query)
    const { rows } = await ctx.db.query<{
      id: string
      scope: Memory['scope']
      scope_id: string | null
      memory_type: string
      content: string
      importance: number
      source_video_id: string | null
      source_session_id: string | null
      source_timestamp_ms: number | null
      origin: Memory['origin']
      created_at: Date
    }>(
      `SELECT * FROM memories WHERE user_id = $1 AND (scope = 'global' OR ($2::uuid IS NOT NULL AND scope = 'video' AND scope_id = $2))
       ORDER BY importance DESC, updated_at DESC LIMIT 200`,
      [request.userId, videoId ?? null],
    )
    return rows.map(
      (row): Memory => ({
        id: row.id,
        scope: row.scope,
        scopeId: row.scope_id,
        memoryType: row.memory_type,
        content: row.content,
        importance: row.importance,
        sourceVideoId: row.source_video_id,
        sourceSessionId: row.source_session_id,
        sourceTimestampMs: row.source_timestamp_ms,
        origin: row.origin,
        createdAt: toIso(row.created_at),
      }),
    )
  })

  app.delete('/v1/memories/:id', async (request, reply) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    await ctx.memory.deleteMemory(id, request.userId)
    return reply.code(204).send()
  })
}
