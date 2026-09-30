import { z } from 'zod'

/** An optional value where an empty line in .env (`KEY=`) means "not set". */
const optionalText = z
  .string()
  .optional()
  .transform((value) => (value && value.trim() !== '' ? value.trim() : undefined))

const emptyAsUnset = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value)

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().default('postgres://lens:lens@127.0.0.1:5433/lens'),
  TEST_DATABASE_URL: z.string().default('postgres://lens:lens@127.0.0.1:5433/lens_test'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(4010),
  OPENAI_API_KEY: optionalText,
  OPENROUTER_API_KEY: optionalText,
  /**
   * Which provider answers the companion (ADR-015, ADR-018). Default: openai once its key and
   * chat model are both set; otherwise openrouter when its key exists.
   */
  LENS_AI_PROVIDER: z.preprocess(emptyAsUnset, z.enum(['openai', 'openrouter']).optional()),
  /** OpenAI chat model id for the companion. No default: the exact id is confirmed with the API (ADR-018). */
  OPENAI_CHAT_MODEL: optionalText,
  /** USD per 1M tokens for the OpenAI chat model, "input,cached_input,output" (cost estimates only). */
  OPENAI_CHAT_PRICING: z.preprocess(
    emptyAsUnset,
    z
      .string()
      .regex(/^\s*\d+(\.\d+)?\s*,\s*\d+(\.\d+)?\s*,\s*\d+(\.\d+)?\s*$/, 'expected "input,cached_input,output" in USD per 1M tokens')
      .transform((value) => {
        const [input = 0, cachedInput = 0, output = 0] = value.split(',').map(Number)
        return { input, cachedInput, output }
      })
      .optional(),
  ),
  /** USD per 1M input tokens for the embedding model (cost estimates only). */
  OPENAI_EMBEDDING_PRICING: z.preprocess(emptyAsUnset, z.coerce.number().nonnegative().optional()),
  /** Embedding model; it must produce the dimension of the vector(N) columns (1536). */
  OPENAI_EMBEDDING_MODEL: optionalText,
  /** off: no embeddings (nor their boot backfill) even with OPENAI_API_KEY (ADR-018). */
  LENS_EMBEDDINGS: z.preprocess(emptyAsUnset, z.enum(['on', 'off']).default('on')),
  /** OpenRouter models, primary first, comma separated (fallbacks are tried in order). */
  LENS_OPENROUTER_MODELS: optionalText,
  LENS_OPENROUTER_DATA_COLLECTION: z.enum(['deny', 'allow']).default('deny'),
  /** Legacy override: forces the companion model id whatever the provider. */
  LENS_COMPANION_MODEL: optionalText,
  LENS_REFLECTION_MODEL: optionalText,
  LENS_RELATION_MODEL: optionalText,
  LENS_TRANSCRIBE_MODEL: optionalText,
  LENS_LIVE_TRANSCRIBE_MODEL: optionalText,
  /** Legacy name of OPENAI_EMBEDDING_MODEL. */
  LENS_EMBEDDING_MODEL: optionalText,
  LENS_TTS_MODEL: optionalText,
  LENS_CORS_ORIGINS: z.string().optional(),
  /** Development only: holds every post-turn reflection back this long, to try follow-ups sent while one runs. */
  LENS_DEBUG_REFLECTION_DELAY_MS: z.preprocess(emptyAsUnset, z.coerce.number().int().min(0).max(60_000).optional()),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
})

export type Env = z.infer<typeof EnvSchema>

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = EnvSchema.safeParse(source)
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`).join('\n')
    throw new Error(`Invalid environment configuration:\n${issues}`)
  }
  return result.data
}
