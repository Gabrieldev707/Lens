import { parseYouTubeUrl, youTubeWatchUrl } from '@lens/domain'
import { CreateVideoRequestSchema, ImportTranscriptRequestSchema, type Video } from '@lens/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { AppContext } from '../../context'
import { withTransaction } from '../../db/pool'
import { AppError, notFound, parseInput } from '../../lib/errors'
import { chapterAt, semanticTranscriptSearch, temporalWindow } from '../retrieval/transcript'
import { parseDescriptionChapters } from '../transcripts/chapters'
import { listSegments, replaceChunks, replaceSegments } from '../transcripts/repository'
import { getSettings } from '../settings/repository'
import { parseSubtitles } from '../transcripts/subtitles'
import {
  findVideoBySource,
  getVideo,
  listChapters,
  listLibrary,
  replaceChapters,
  setDurationIfUnknown,
  setTranscriptStatus,
  upsertYouTubeVideo,
} from './repository'

const IdParamsSchema = z.object({ id: z.uuid() })
const PatchVideoSchema = z.object({ durationMs: z.number().int().positive().max(86_400_000) })
const ContextQuerySchema = z.object({
  positionMs: z.coerce.number().int().nonnegative(),
  q: z.string().max(2000).optional(),
})

export function videoRoutes(app: FastifyInstance, ctx: AppContext): void {
  const requireVideo = async (id: string): Promise<Video> => {
    const video = await getVideo(ctx.db, id)
    if (!video) throw notFound('Video')
    return video
  }

  /** Spec §7.1: paste URL → resolve metadata → start transcript ingestion. */
  app.post('/v1/videos', async (request, reply) => {
    const { url } = parseInput(CreateVideoRequestSchema, request.body)
    const parsed = parseYouTubeUrl(url)
    if (!parsed) throw new AppError('unsupported_source', 'Cole um link de vídeo do YouTube.')

    const existing = await findVideoBySource(ctx.db, 'youtube', parsed.videoId)
    if (existing) return reply.code(200).send(existing)

    const info = await ctx.youtube.getVideo(parsed.videoId)
    if (info.isLive) throw new AppError('unsupported_source', 'Transmissões ao vivo ainda não são suportadas.')

    const { video, created } = await upsertYouTubeVideo(ctx.db, {
      sourceId: parsed.videoId,
      sourceUrl: youTubeWatchUrl(parsed.videoId),
      title: info.title,
      channelName: info.channelName,
      durationMs: info.durationMs,
      thumbnailUrl: info.thumbnailUrl,
    })
    if (created) {
      await replaceChapters(ctx.db, video.id, parseDescriptionChapters(info.description, info.durationMs))
      // §49 "preload transcript": off → fetch and embed only when the video is opened.
      if ((await getSettings(ctx.db, request.userId)).performance.preloadTranscript) ctx.ingestion.enqueue(video.id)
    }
    return reply.code(created ? 201 : 200).send(video)
  })

  /** Library (spec §5.1): most recently studied first, with where each video stopped. */
  app.get('/v1/videos', async (request) => listLibrary(ctx.db, request.userId))

  app.get('/v1/videos/:id', async (request) => requireVideo(parseInput(IdParamsSchema, request.params).id))

  /** The player knows the exact duration even when metadata did not. */
  app.patch('/v1/videos/:id', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const { durationMs } = parseInput(PatchVideoSchema, request.body)
    await requireVideo(id)
    await setDurationIfUnknown(ctx.db, id, durationMs)
    return requireVideo(id)
  })

  app.get('/v1/videos/:id/chapters', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    await requireVideo(id)
    return listChapters(ctx.db, id)
  })

  app.get('/v1/videos/:id/transcript', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const video = await requireVideo(id)
    return { videoId: id, status: video.transcriptStatus, segments: await listSegments(ctx.db, id) }
  })

  /** Spec §65 "Transcript unavailable → import path". Replaces any existing transcript. */
  app.post('/v1/videos/:id/transcript/import', { bodyLimit: 6 * 1024 * 1024 }, async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const body = parseInput(ImportTranscriptRequestSchema, request.body)
    await requireVideo(id)
    let segments
    try {
      segments = parseSubtitles(body.format, body.content)
    } catch (error) {
      throw new AppError('bad_request', `Arquivo de legenda inválido: ${(error as Error).message}`)
    }
    await withTransaction(ctx.db, async (tx) => {
      await replaceSegments(tx, id, segments)
      await replaceChunks(tx, id, [], [])
      await setTranscriptStatus(tx, id, 'chunking', { source: 'user_import', language: body.language ?? null })
    })
    ctx.ingestion.enqueue(id)
    return requireVideo(id)
  })

  app.post('/v1/videos/:id/transcript/retry', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const video = await requireVideo(id)
    if (video.transcriptStatus === 'ready') return video
    await setTranscriptStatus(ctx.db, id, 'pending')
    ctx.ingestion.enqueue(id)
    return requireVideo(id)
  })

  /**
   * Retrieval inspection (spec §56 evals, §32 latency budget): what the companion would
   * see for a position and query. Temporal lookup and query embedding run in parallel.
   */
  app.get('/v1/videos/:id/context', async (request) => {
    const { id } = parseInput(IdParamsSchema, request.params)
    const { positionMs, q } = parseInput(ContextQuerySchema, request.query)
    await requireVideo(id)

    const started = performance.now()
    const timings: Record<string, number> = {}
    const timed = async <T>(name: string, work: Promise<T>): Promise<T> => {
      const t0 = performance.now()
      const result = await work
      timings[name] = Math.round((performance.now() - t0) * 10) / 10
      return result
    }

    const [temporal, chapter, semantic] = await Promise.all([
      timed('temporalMs', temporalWindow(ctx.db, id, positionMs)),
      timed('chapterMs', chapterAt(ctx.db, id, positionMs)),
      q && ctx.embeddings
        ? (async () => {
            const [vector] = await timed('embeddingMs', ctx.embeddings?.embed([q]) ?? Promise.resolve([]))
            return vector ? timed('vectorMs', semanticTranscriptSearch(ctx.db, id, vector, { positionMs })) : []
          })()
        : Promise.resolve([]),
    ])
    timings.totalMs = Math.round((performance.now() - started) * 10) / 10
    return { positionMs, chapter, temporal, semantic, semanticAvailable: Boolean(ctx.embeddings), timings }
  })
}
