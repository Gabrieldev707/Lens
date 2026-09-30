import { TelemetryBatchSchema } from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppContext } from '../../context'
import { parseInput } from '../../lib/errors'
import { countEvents, recordEvents, summarizeTimings } from './repository'

const SummaryQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) })

export function telemetryRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/v1/telemetry/events', async (request, reply) => {
    const { events } = parseInput(TelemetryBatchSchema, request.body)
    await recordEvents(ctx.db, request.userId, events)
    return reply.code(204).send()
  })

  app.get('/v1/telemetry/summary', async (request) => {
    const { days } = parseInput(SummaryQuerySchema, request.query)
    const [metrics, counts] = await Promise.all([summarizeTimings(ctx.db, request.userId, days), countEvents(ctx.db, request.userId, days)])
    return { sinceDays: days, metrics, counts }
  })
}
