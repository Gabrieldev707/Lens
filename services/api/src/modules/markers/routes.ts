import { CreateMarkerRequestSchema, UpdateMarkerRequestSchema } from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppContext } from '../../context'
import { notFound, parseInput } from '../../lib/errors'
import { getSession } from '../sessions/repository'
import { deleteMarker, listVideoMarkers, updateMarker } from './repository'
import { createUserMarker } from './service'

const IdParamsSchema = z.object({ id: z.uuid() })

export function markerRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/videos/:id/markers', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    return listVideoMarkers(ctx.db, request.userId, id)
  })

  app.post('/v1/sessions/:id/markers', async (request, reply) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const body = parseInput(CreateMarkerRequestSchema, request.body)
    const session = await getSession(ctx.db, request.userId, id)
    if (!session) throw notFound('Session')
    const marker = await createUserMarker(ctx, request.userId, session, body)
    return reply.code(201).send(marker)
  })

  app.patch('/v1/markers/:id', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const marker = await updateMarker(ctx.db, request.userId, id, parseInput(UpdateMarkerRequestSchema, request.body))
    if (!marker) throw notFound('Marker')
    return marker
  })

  app.delete('/v1/markers/:id', async (request, reply) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    if (!(await deleteMarker(ctx.db, request.userId, id))) throw notFound('Marker')
    return reply.code(204).send()
  })
}
