import { SettingsPatchSchema } from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import type { AppContext } from '../../context'
import { parseInput } from '../../lib/errors'
import { getSettings, updateSettings } from './repository'

export function settingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/settings', async (request) => getSettings(ctx.db, request.userId))

  app.patch('/v1/settings', async (request) => {
    const patch = parseInput(SettingsPatchSchema, request.body)
    return updateSettings(ctx.db, request.userId, patch)
  })
}
