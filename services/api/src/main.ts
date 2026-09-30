import type { UsageSink } from './ai/companion-model'
import { createAiProvider } from './ai/providers'
import { buildApp } from './app'
import { estimateCostUsd, loadAiConfig } from './config/ai'
import { loadEnv } from './config/env'
import { migrate } from './db/migrate'
import { createPool } from './db/pool'
import { readEmbeddingDimensions } from './modules/health/routes'
import { backfillLongMemory } from './modules/memory/apply-reflection'
import { resumePendingIngestions } from './modules/transcripts/ingestion'
import { getSettings } from './modules/settings/repository'
import { LOCAL_USER_ID } from './modules/users/current-user'
import { InnertubeYouTubeSource } from './modules/transcripts/youtube-source'

const env = loadEnv()
const ai = loadAiConfig(env)
const db = createPool(env.DATABASE_URL)
// Every OpenAI request is logged as billed (tokens, tier, latency, estimated cost); the sink
// is attached once the app's logger exists.
let logUsage: UsageSink = () => {}
const provider = createAiProvider(env, ai, { onUsage: (record) => logUsage(record) })

const app = await buildApp(
  {
    env,
    ai,
    db,
    youtube: new InnertubeYouTubeSource(),
    embeddings: provider.embeddings,
    companion: provider.companion,
    structured: provider.structured,
    voice: provider.voice,
  },
  {
    logger:
      env.NODE_ENV === 'production'
        ? { level: env.LOG_LEVEL }
        : { level: env.LOG_LEVEL, transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss' } } },
  },
)

try {
  const result = await migrate(db)
  for (const name of result.applied) app.log.info(`migration applied: ${name}`)

  const dims = await readEmbeddingDimensions({ db })
  if (dims !== null && dims !== ai.embeddingDimensions) {
    throw new Error(
      `embedding dimension mismatch: database has vector(${dims}) but config expects ${ai.embeddingDimensions}. ` +
        'Changing the embedding model requires a migration.',
    )
  }
  app.log.info(`AI provider: ${provider.name} (companion model ${ai.models.companion || 'não configurado'})`)
  if (provider.embeddings) app.log.info(`embeddings: ${ai.models.embedding} (${ai.embeddingDimensions} dimensões)`)
  if (provider.missing.length > 0) app.log.warn(`AI capabilities unavailable: ${provider.missing.join('; ')}`)

  logUsage = (record) => app.log.info({ ai: { ...record, costUsd: estimateCostUsd(record.model, record.usage, ai.pricing) } }, 'ai usage')
  await app.listen({ host: env.API_HOST, port: env.API_PORT })
  const { performance } = await getSettings(db, LOCAL_USER_ID)
  const bootStarted = globalThis.performance.now()
  const resumed = await resumePendingIngestions(db, app.lens.ingestion, { includeNotStarted: performance.preloadTranscript })
  if (resumed > 0) app.log.info(`resumed ${resumed} transcript ingestion(s)`)
  // Memories saved while no key was configured become searchable once one is.
  const memories = app.lens.memory
    .backfillEmbeddings()
    .then((count) => {
      if (count > 0) app.log.info(`embedded ${count} memory(ies)`)
      return count
    })
    .catch((error: unknown) => {
      app.log.warn({ err: error }, 'memory embedding backfill failed')
      return 0
    })
  const longMemory = backfillLongMemory({ db, embeddings: app.lens.embeddings })
    .then((count) => {
      if (count > 0) app.log.info(`embedded ${count} hypothesis/question/thread row(s)`)
      return count
    })
    .catch((error: unknown) => {
      app.log.warn({ err: error }, 'long-memory embedding backfill failed')
      return 0
    })
  if (app.lens.embeddings) {
    void Promise.all([memories, longMemory, app.lens.ingestion.idle()]).then(([memoryRows, longRows]) =>
      app.log.info({ memoryRows, longRows, ms: Math.round(globalThis.performance.now() - bootStarted) }, 'boot embedding backfill finished'),
    )
  }
} catch (error) {
  app.log.fatal({ err: error }, 'failed to start')
  await db.end().catch(() => undefined)
  process.exit(1)
}

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`)
  await app.close()
  await db.end()
  process.exit(0)
}
process.once('SIGINT', () => void shutdown('SIGINT'))
process.once('SIGTERM', () => void shutdown('SIGTERM'))
