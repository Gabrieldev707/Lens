import { OpenSessionRequestSchema, UpdatePositionRequestSchema } from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppContext } from '../../context'
import { AppError, notFound, parseInput } from '../../lib/errors'
import { getVideo } from '../videos/repository'
import { completeSession, getSession, listMessages, listThreads, openSession, updatePosition } from './repository'
import { buildResumeBundle, findResumeCandidate } from './resume'
import { summarizeSession } from './summary'

const IdParamsSchema = z.object({ id: z.uuid() })
const MessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.iso.datetime({ offset: true }).optional(),
})

export function sessionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const requireSession = async (userId: string, id: string) => {
    const session = await getSession(ctx.db, userId, id)
    if (!session) throw notFound('Session')
    return session
  }

  /** What LENS offers to continue when it opens (spec §12.2). */
  app.get('/v1/sessions/resume-candidate', async (request) => {
    const session = await findResumeCandidate(ctx.db, request.userId)
    return { bundle: session ? await buildResumeBundle(ctx.db, session) : null }
  })

  app.get('/v1/sessions/:id/resume', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const bundle = await buildResumeBundle(ctx.db, await requireSession(request.userId, id))
    if (!bundle) throw notFound('Video')
    return bundle
  })

  app.get('/v1/sessions/:id/threads', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    await requireSession(request.userId, id)
    return listThreads(ctx.db, id)
  })

  /** Spec §24 smart ending: summary persisted as video memory. */
  app.post('/v1/sessions/:id/summary', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const session = await requireSession(request.userId, id)
    if (!ctx.structured) throw new AppError('ai_not_configured', 'Configure um provedor de IA (OPENAI_API_KEY ou OPENROUTER_API_KEY) para gerar o resumo da sessão.')
    return summarizeSession({ db: ctx.db, model: ctx.structured, memory: ctx.memory, ai: ctx.ai }, session)
  })

  app.post('/v1/sessions/:id/complete', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    await requireSession(request.userId, id)
    const session = await completeSession(ctx.db, request.userId, id)
    if (!session) throw notFound('Session')
    return session
  })

  /** Opens the study session for a video: the existing open one, or a new one (§65). */
  app.post('/v1/sessions', async (request, reply) => {
    const { videoId } = parseInput(OpenSessionRequestSchema, request.body)
    const video = await getVideo(ctx.db, videoId)
    if (!video) throw notFound('Video')
    // A transcript deferred by "preload transcript: off" (§49) starts when the video is opened.
    if (video.transcriptStatus === 'pending') ctx.ingestion.enqueue(videoId)
    const { session, created } = await openSession(ctx.db, request.userId, videoId)
    return reply.code(created ? 201 : 200).send(session)
  })

  app.get('/v1/sessions/:id', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const session = await getSession(ctx.db, request.userId, id)
    if (!session) throw notFound('Session')
    return session
  })

  /** Frequent, cheap position sync; stale writes never win (§64). */
  app.patch('/v1/sessions/:id/position', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const body = parseInput(UpdatePositionRequestSchema, request.body)
    const observedAt = body.observedAt ? new Date(body.observedAt) : new Date()
    const session = await updatePosition(ctx.db, request.userId, id, body.positionMs, observedAt)
    if (!session) throw notFound('Session')
    return session
  })

  app.get('/v1/sessions/:id/messages', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const query = parseInput(MessagesQuerySchema, request.query)
    if (!(await getSession(ctx.db, request.userId, id))) throw notFound('Session')
    return listMessages(ctx.db, id, { limit: query.limit, ...(query.before ? { before: query.before } : {}) })
  })
}
