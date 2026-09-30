import type { TranscriptStatus } from '@lens/schemas'
import type { FastifyBaseLogger } from 'fastify'
import type { EmbeddingProvider } from '../../ai/embeddings'
import { withTransaction, type Db } from '../../db/pool'
import { AppError } from '../../lib/errors'
import { getVideo, listChapters, listVideosInStatus, setTranscriptStatus } from '../videos/repository'
import { chunkSegments } from './chunking'
import {
  chunksMissingEmbeddings,
  countSegments,
  listSegments,
  replaceChunks,
  replaceSegments,
  setChunkEmbeddings,
} from './repository'
import { selectCaptionTrack, type YouTubeSource } from './youtube-source'

export interface IngestionDeps {
  db: Db
  youtube: YouTubeSource
  embeddings: EmbeddingProvider | null
  log: FastifyBaseLogger
  embeddingBatchSize: number
}

export const NO_CAPTIONS_MESSAGE =
  'Este vídeo não tem legendas disponíveis. Importe um arquivo VTT ou SRT para estudar com o companion.'
export const WAITING_FOR_KEY_MESSAGE = 'Embeddings aguardando OPENAI_API_KEY. O contexto por timestamp já funciona.'

/**
 * Spec §7.1 steps 4–6: acquire transcript → timestamped chunks → embeddings.
 * Idempotent and resumable: each step skips work that is already persisted.
 */
export async function ingestTranscript(deps: IngestionDeps, videoId: string): Promise<void> {
  const video = await getVideo(deps.db, videoId)
  if (!video) return

  try {
    let segmentsChanged = false
    if ((await countSegments(deps.db, videoId)) === 0) {
      await setTranscriptStatus(deps.db, videoId, 'fetching')
      const info = await deps.youtube.getVideo(video.sourceId)
      const track = selectCaptionTrack(info.captionTracks, info.defaultCaptionIndex)
      const segments = track ? await deps.youtube.fetchCaptions(track) : []
      if (!track || segments.length === 0) {
        await setTranscriptStatus(deps.db, videoId, 'unavailable', { error: NO_CAPTIONS_MESSAGE })
        return
      }
      await withTransaction(deps.db, async (tx) => {
        await replaceSegments(tx, videoId, segments)
        await setTranscriptStatus(tx, videoId, 'chunking', {
          source: track.kind === 'asr' ? 'youtube_asr' : 'youtube_manual',
          language: track.languageCode,
        })
      })
      segmentsChanged = true
    }

    const { rows } = await deps.db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM transcript_chunks WHERE video_id = $1',
      [videoId],
    )
    if (segmentsChanged || (rows[0]?.count ?? 0) === 0) {
      await setTranscriptStatus(deps.db, videoId, 'chunking')
      const [segments, chapters] = await Promise.all([listSegments(deps.db, videoId), listChapters(deps.db, videoId)])
      const chunks = chunkSegments(
        segments,
        chapters.map((c) => c.startMs),
      )
      await replaceChunks(
        deps.db,
        videoId,
        chunks,
        chapters.map((c) => c.id),
      )
    }

    if (!deps.embeddings) {
      await setTranscriptStatus(deps.db, videoId, 'embedding', { error: WAITING_FOR_KEY_MESSAGE })
      return
    }
    await setTranscriptStatus(deps.db, videoId, 'embedding')
    const started = performance.now()
    let embedded = 0
    for (;;) {
      const batch = await chunksMissingEmbeddings(deps.db, videoId, deps.embeddingBatchSize)
      if (batch.length === 0) break
      const vectors = await deps.embeddings.embed(batch.map((chunk) => chunk.text))
      await setChunkEmbeddings(
        deps.db,
        batch.map((chunk, i) => ({ id: chunk.id, embedding: vectors[i] ?? [] })),
      )
      embedded += batch.length
    }
    await setTranscriptStatus(deps.db, videoId, 'ready')
    deps.log.info({ videoId, embedded, ms: Math.round(performance.now() - started) }, 'transcript ready')
  } catch (error) {
    const message = error instanceof AppError ? error.message : 'Falha ao preparar a transcrição. Tente novamente.'
    deps.log.error({ err: error, videoId }, 'transcript ingestion failed')
    await setTranscriptStatus(deps.db, videoId, 'failed', { error: message }).catch(() => undefined)
  }
}

/**
 * In-process, one-at-a-time job queue (spec §62: no Redis until measured need).
 * Deduplicates by video id; a video re-enqueued while running runs again afterwards.
 */
export class IngestionQueue {
  private readonly pending: string[] = []
  private readonly queued = new Set<string>()
  private running: Promise<void> | null = null

  constructor(
    private readonly worker: (videoId: string) => Promise<void>,
    private readonly log: FastifyBaseLogger,
  ) {}

  enqueue(videoId: string): void {
    if (this.queued.has(videoId)) return
    this.queued.add(videoId)
    this.pending.push(videoId)
    this.drain()
  }

  /** Resolves when the queue is empty (tests, graceful shutdown). */
  async idle(): Promise<void> {
    while (this.running) await this.running
  }

  private drain(): void {
    if (this.running) return
    this.running = (async () => {
      for (let id = this.pending.shift(); id !== undefined; id = this.pending.shift()) {
        this.queued.delete(id)
        try {
          await this.worker(id)
        } catch (error) {
          this.log.error({ err: error, videoId: id }, 'ingestion worker crashed')
        }
      }
    })().finally(() => {
      this.running = null
      if (this.pending.length > 0) this.drain()
    })
  }
}

/**
 * Crash recovery: resume anything that was mid-pipeline when the API stopped. Videos that
 * never started stay deferred when "preload transcript" is off (§49): they start on open.
 */
export async function resumePendingIngestions(db: Db, queue: IngestionQueue, options: { includeNotStarted?: boolean } = {}): Promise<number> {
  const started: TranscriptStatus[] = ['fetching', 'chunking', 'embedding']
  const statuses: TranscriptStatus[] = options.includeNotStarted === false ? started : ['pending', ...started]
  const ids = await listVideosInStatus(db, statuses)
  for (const id of ids) queue.enqueue(id)
  return ids.length
}
