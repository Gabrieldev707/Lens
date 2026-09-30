import type { FastifyBaseLogger } from 'fastify'
import type { CompanionModel, StructuredModel } from './ai/companion-model'
import type { EmbeddingProvider } from './ai/embeddings'
import type { Speaker, Transcriber } from './ai/voice'
import type { AiConfig } from './config/ai'
import type { Env } from './config/env'
import type { Db } from './db/pool'
import type { SessionReflections } from './modules/companion/reflection-queue'
import type { PgVectorMemoryStore } from './modules/memory/store'
import type { IngestionQueue } from './modules/transcripts/ingestion'
import type { YouTubeSource } from './modules/transcripts/youtube-source'

/**
 * Explicit dependency container passed to every module. Tests build their own
 * (real Postgres, deterministic AI doubles) instead of patching modules.
 */
export interface AppContext {
  env: Env
  ai: AiConfig
  db: Db
  log: FastifyBaseLogger
  youtube: YouTubeSource
  /** Null when no AI provider is configured (ADR-015). */
  embeddings: EmbeddingProvider | null
  ingestion: IngestionQueue
  /** Null when no AI provider is configured (ADR-015). */
  companion: CompanionModel | null
  /** Structured-output calls (reflection, summaries, quizzes). Null without a key. */
  structured: StructuredModel | null
  /** Recorded-audio transcription and TTS (spec §6). Null without a key. */
  voice: (Transcriber & Speaker) | null
  /** Spec §10.5 memory boundary (pgvector implementation). */
  memory: PgVectorMemoryStore
  /** Post-turn reflections, one at a time per session, in turn order (dogfood RC). */
  reflections: SessionReflections
}
