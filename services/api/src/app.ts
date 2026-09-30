import cors from '@fastify/cors'
import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from 'fastify'
import { chatConfigured } from './config/ai'
import type { AppContext } from './context'
import { AppError } from './lib/errors'
import { SessionReflections } from './modules/companion/reflection-queue'
import { companionRoutes } from './modules/companion/routes'
import { healthRoutes } from './modules/health/routes'
import { markerRoutes } from './modules/markers/routes'
import { memoryRoutes } from './modules/memory/routes'
import { PgVectorMemoryStore } from './modules/memory/store'
import { quizRoutes } from './modules/quizzes/routes'
import { sessionRoutes } from './modules/sessions/routes'
import { settingsRoutes } from './modules/settings/routes'
import { telemetryRoutes } from './modules/telemetry/routes'
import { IngestionQueue, ingestTranscript } from './modules/transcripts/ingestion'
import { LOCAL_USER_ID } from './modules/users/current-user'
import { videoRoutes } from './modules/videos/routes'
import { voiceRoutes } from './modules/voice/routes'

declare module 'fastify' {
  interface FastifyRequest {
    userId: string
  }
  interface FastifyInstance {
    /** The app's dependency container (tests use it to await background work). */
    lens: AppContext
  }
}

/** Custom header required on every /v1 call: forces a CORS preflight, blocking CSRF (ADR-007). */
export const CLIENT_HEADER = 'x-lens-client'

/** Fixed port used by tauri-plugin-localhost in production builds (ADR-002). */
export const DESKTOP_LOCALHOST_PORT = 14210

const BUILT_IN_ORIGINS = [
  'http://localhost:1420', // Vite dev server (tauri dev)
  'http://127.0.0.1:1420',
  `http://localhost:${DESKTOP_LOCALHOST_PORT}`, // production webview via tauri-plugin-localhost
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]

export interface BuildAppOptions {
  /** Replaces the context logger with Fastify's own; tests pass `false`. */
  logger?: FastifyServerOptions['logger']
}

export type AppContextInput = Omit<AppContext, 'log' | 'ingestion' | 'memory' | 'reflections'>

export async function buildApp(input: AppContextInput, options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 3_200_000, // one bounded image in a companion turn
    routerOptions: { ignoreTrailingSlash: true },
  })
  const ingestion = new IngestionQueue(
    (videoId) =>
      ingestTranscript(
        {
          db: input.db,
          youtube: input.youtube,
          embeddings: input.embeddings,
          log: app.log,
          embeddingBatchSize: input.ai.embeddingBatchSize,
        },
        videoId,
      ),
    app.log,
  )
  const memory = new PgVectorMemoryStore(input.db, input.embeddings)
  const reflections = new SessionReflections(input.env.NODE_ENV === 'development' ? (input.env.LENS_DEBUG_REFLECTION_DELAY_MS ?? 0) : 0)
  const ctx: AppContext = { ...input, log: app.log, ingestion, memory, reflections }
  app.decorate('lens', ctx)
  app.addHook('onClose', async () => {
    await ingestion.idle()
  })

  const allowedOrigins = new Set([
    ...BUILT_IN_ORIGINS,
    ...(input.env.LENS_CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  ])
  await app.register(cors, {
    origin: (origin, callback) => {
      // Non-browser callers (curl, tests) send no Origin; they still need the client header.
      callback(null, origin === undefined || allowedOrigins.has(origin))
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', CLIENT_HEADER],
    maxAge: 600,
  })

  app.decorateRequest('userId', '')
  app.addHook('onRequest', async (request) => {
    request.userId = LOCAL_USER_ID
    if (request.method === 'OPTIONS' || !request.url.startsWith('/v1/')) return
    if (!request.headers[CLIENT_HEADER]) {
      throw new AppError('forbidden', `Missing ${CLIENT_HEADER} header`)
    }
  })

  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) {
      if (error.statusCode >= 500) request.log.error({ err: error }, error.message)
      return reply.code(error.statusCode).send(error.toJSON())
    }
    const status = error.statusCode ?? 500
    if (status >= 400 && status < 500) {
      const code = status === 404 ? 'not_found' : status === 429 ? 'rate_limited' : 'bad_request'
      return reply.code(status).send(new AppError(code, error.message).toJSON())
    }
    request.log.error({ err: error }, 'unhandled error')
    return reply.code(500).send(new AppError('internal', 'Internal server error').toJSON())
  })

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send(new AppError('not_found', `Route ${request.method} ${request.url} not found`).toJSON()),
  )

  healthRoutes(app, ctx, { aiConfigured: chatConfigured(input.env, input.ai) })
  settingsRoutes(app, ctx)
  telemetryRoutes(app, ctx)
  videoRoutes(app, ctx)
  sessionRoutes(app, ctx)
  companionRoutes(app, ctx)
  markerRoutes(app, ctx)
  quizRoutes(app, ctx)
  memoryRoutes(app, ctx)
  await voiceRoutes(app, ctx)

  return app
}
