import type { FastifyInstance } from 'fastify'
import type { EmbeddingProvider } from '../src/ai/embeddings'
import { buildApp, CLIENT_HEADER } from '../src/app'
import { loadAiConfig } from '../src/config/ai'
import { loadEnv, type Env } from '../src/config/env'
import { migrate } from '../src/db/migrate'
import { createPool, type Db } from '../src/db/pool'
import type { YouTubeSource } from '../src/modules/transcripts/youtube-source'
import { FakeEmbeddingProvider, FakeVoice, FakeYouTubeSource, ScriptedModel } from './fakes'

export interface TestContext {
  env: Env
  db: Db
  app: FastifyInstance
  youtube: FakeYouTubeSource
  embeddings: FakeEmbeddingProvider | null
  model: ScriptedModel
  voice: FakeVoice
  /** Deletes all user data, keeping schema, migrations and the seeded local user. */
  reset: () => Promise<void>
  close: () => Promise<void>
}

const KEEP_TABLES = new Set(['schema_migrations', 'users'])

export interface TestOptions {
  env?: Partial<Env>
  /** Pass null to simulate a missing OPENAI_API_KEY. */
  embeddings?: FakeEmbeddingProvider | null
  /** Pass null to simulate the companion being unavailable. */
  model?: ScriptedModel | null
}

export async function createTestContext(options: TestOptions = {}): Promise<TestContext> {
  const base = loadEnv()
  const env: Env = {
    ...base,
    NODE_ENV: 'test',
    OPENAI_API_KEY: undefined,
    OPENROUTER_API_KEY: undefined,
    LENS_AI_PROVIDER: undefined,
    // A made-up id and price: tests never reach a provider, but turns record model and cost.
    OPENAI_CHAT_MODEL: 'test-chat-model',
    OPENAI_CHAT_PRICING: { input: 0.1, cachedInput: 0.01, output: 0.5 },
    ...options.env,
  }
  const db = createPool(env.TEST_DATABASE_URL, { max: 4 })
  await migrate(db)
  const youtube = new FakeYouTubeSource()
  const embeddings = options.embeddings === undefined ? new FakeEmbeddingProvider() : options.embeddings
  const model = options.model === undefined ? new ScriptedModel() : options.model
  const voice = new FakeVoice()
  const app = await buildApp({
    env,
    ai: loadAiConfig(env),
    db,
    youtube: youtube as YouTubeSource,
    embeddings: embeddings as EmbeddingProvider | null,
    companion: model,
    structured: model,
    voice: options.model === null ? null : voice,
  })
  await app.ready()

  const reset = async () => {
    await app.lens.ingestion.idle()
    const { rows } = await db.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
    const tables = rows.map((row) => row.tablename).filter((name) => !KEEP_TABLES.has(name))
    if (tables.length > 0) await db.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`)
  }

  return {
    env,
    db,
    app,
    youtube,
    embeddings,
    model: model ?? new ScriptedModel(),
    voice,
    reset,
    close: async () => {
      await app.close()
      await db.end()
    },
  }
}

export const clientHeaders = { [CLIENT_HEADER]: 'test' } as const
