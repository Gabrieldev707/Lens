import { TurnRequestSchema } from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppContext } from '../../context'
import { AppError, notFound, parseInput } from '../../lib/errors'
import { openSse } from '../../lib/sse'
import { getSettings } from '../settings/repository'
import { getMessage, getSession } from '../sessions/repository'
import { getVideo } from '../videos/repository'
import { runTurn } from './turn'

const IdParamsSchema = z.object({ id: z.uuid() })

export function companionRoutes(app: FastifyInstance, ctx: AppContext): void {
  /**
   * One companion turn, answered as a server-sent event stream (ADR-004). Everything that
   * can fail fast (session, retry target, AI configuration) fails before the stream opens.
   */
  app.post('/v1/sessions/:id/turns', async (request, reply) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const body = parseInput(TurnRequestSchema, request.body)
    const session = await getSession(ctx.db, request.userId, id)
    if (!session) throw notFound('Session')
    const video = await getVideo(ctx.db, session.videoId)
    if (!video) throw notFound('Video')
    if (!ctx.companion) {
      throw new AppError('ai_not_configured', 'Configure um provedor de IA no serviço local (OPENAI_API_KEY ou OPENROUTER_API_KEY) para conversar com o companion.')
    }
    if (body.image && ctx.ai.provider !== 'openai') {
      throw new AppError('bad_request', 'Imagens no chat requerem o provedor OpenAI.')
    }
    const retryOf = body.retryOfMessageId ? await getMessage(ctx.db, session.id, body.retryOfMessageId) : null
    if (body.retryOfMessageId && (!retryOf || retryOf.role !== 'user')) throw notFound('Message to retry')
    const settings = await getSettings(ctx.db, request.userId)

    const model = ctx.companion
    const sse = openSse(reply)
    const abort = new AbortController()
    // The client closing the stream (stop button, navigation) cancels the model call.
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) abort.abort()
    })
    try {
      await runTurn(
        { db: ctx.db, embeddings: ctx.embeddings, model, structured: ctx.structured, memory: ctx.memory, reflections: ctx.reflections, ai: ctx.ai, log: request.log },
        { userId: request.userId, session, video, request: body, settings, retryOf },
        (event) => sse.send(event),
        abort.signal,
      )
    } catch (error) {
      request.log.error({ err: error }, 'turn crashed')
      sse.send({
        type: 'error',
        code: 'internal',
        message: 'Algo deu errado ao responder. Tente de novo.',
        retryable: true,
        userMessageId: null,
      })
    } finally {
      sse.close()
    }
  })
}
