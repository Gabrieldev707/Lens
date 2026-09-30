import type { Health } from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import type { AppContext } from '../../context'

export const API_VERSION = '0.1.0'

export function healthRoutes(app: FastifyInstance, ctx: AppContext, deps: { aiConfigured: boolean }): void {
  app.get('/health', async (_request, reply) => {
    const health = await checkHealth(ctx, deps.aiConfigured)
    return reply.code(health.db ? 200 : 503).send(health)
  })
}

export async function checkHealth(ctx: AppContext, aiConfigured: boolean): Promise<Health> {
  let db = false
  let pgvector = false
  let embeddingDimensions: number | null = null
  try {
    await ctx.db.query('SELECT 1')
    db = true
    const ext = await ctx.db.query("SELECT 1 FROM pg_extension WHERE extname = 'vector'")
    pgvector = ext.rowCount === 1
    embeddingDimensions = await readEmbeddingDimensions(ctx)
  } catch (error) {
    ctx.log.error({ err: error }, 'health check failed')
  }
  return {
    status: db && pgvector && aiConfigured ? 'ok' : 'degraded',
    db,
    pgvector,
    embeddingDimensions,
    ai: { configured: aiConfigured, companionModel: ctx.ai.models.companion },
    version: API_VERSION,
  }
}

/** Dimension of `transcript_chunks.embedding` as declared in the schema, or null before it exists. */
export async function readEmbeddingDimensions(ctx: Pick<AppContext, 'db'>): Promise<number | null> {
  const { rows } = await ctx.db.query<{ dims: number }>(
    `SELECT a.atttypmod AS dims
     FROM pg_attribute a
     JOIN pg_class c ON c.oid = a.attrelid
     WHERE c.relname = 'transcript_chunks' AND a.attname = 'embedding' AND NOT a.attisdropped`,
  )
  const dims = rows[0]?.dims
  return dims === undefined || dims < 0 ? null : dims
}
