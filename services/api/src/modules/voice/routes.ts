import { Readable } from 'node:stream'
import multipart from '@fastify/multipart'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { AppContext } from '../../context'
import { AppError, parseInput } from '../../lib/errors'
import { chapterAt } from '../retrieval/transcript'
import { getSession } from '../sessions/repository'
import { getSettings } from '../settings/repository'
import { recordEvents } from '../telemetry/repository'
import { listSegments } from '../transcripts/repository'
import { getVideo, listChapters } from '../videos/repository'
import { buildKeywords, buildPrompt } from './hints'

/** OpenAI's upload limit for transcription. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024
const ACCEPTED_AUDIO = /^audio\/(webm|mp4|mpeg|mpga|m4a|ogg|wav|x-wav|aac)(;.*)?$|^video\/(webm|mp4)(;.*)?$/

const TranscriptionFieldsSchema = z.object({
  sessionId: z.uuid().optional(),
  positionMs: z.coerce.number().int().nonnegative().optional(),
})

const SpeechRequestSchema = z.object({
  text: z.string().trim().min(1).max(4_000),
})

const EXTENSION: Record<string, string> = { webm: 'webm', mp4: 'm4a', mpeg: 'mp3', ogg: 'ogg', wav: 'wav', aac: 'aac' }

/** A canceled upload or response must also stop the upstream voice request. */
function voiceSignal(request: FastifyRequest, reply: FastifyReply): AbortSignal {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const close = () => {
    if (!reply.raw.writableFinished) abort()
    cleanup()
  }
  const cleanup = () => {
    request.raw.off('aborted', abort)
    reply.raw.off('close', close)
    reply.raw.off('finish', cleanup)
  }
  request.raw.once('aborted', abort)
  reply.raw.once('close', close)
  reply.raw.once('finish', cleanup)
  if (request.raw.aborted || reply.raw.destroyed) abort()
  return controller.signal
}

export async function voiceRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  await app.register(multipart, { limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 4 } })

  /**
   * Spec §6.1 steps 5–6: the recording becomes text. The audio lives only in memory for
   * the duration of this request and is never written to disk or logs (§54).
   */
  app.post('/v1/voice/transcriptions', async (request, reply) => {
    const signal = voiceSignal(request, reply)
    if (!ctx.voice) throw new AppError('ai_not_configured', 'Configure OPENAI_API_KEY para usar a voz.')
    const fields: Record<string, string> = {}
    let audio: { buffer: Buffer; mimeType: string } | null = null
    for await (const part of request.parts()) {
      if (part.type === 'field') {
        fields[part.fieldname] = String(part.value)
      } else if (part.fieldname === 'audio') {
        const mimeType = part.mimetype
        if (!ACCEPTED_AUDIO.test(mimeType)) throw new AppError('bad_request', `Formato de áudio não suportado: ${mimeType}`)
        const buffer = await part.toBuffer()
        if (part.file.truncated) throw new AppError('bad_request', 'Gravação longa demais (limite de 25 MB).')
        audio = { buffer, mimeType }
      }
    }
    if (!audio || audio.buffer.length < 1_000) throw new AppError('bad_request', 'A gravação veio vazia. Tente de novo.')
    const { sessionId, positionMs } = parseInput(TranscriptionFieldsSchema, fields)

    // Hints come from the study context: the video's own terms and what it just said.
    let prompt = buildPrompt(null, '')
    let keywordSources: string[] = []
    let videoId: string | undefined
    const session = sessionId ? await getSession(ctx.db, request.userId, sessionId) : null
    if (session) {
      videoId = session.videoId
      const at = positionMs ?? session.currentPositionMs
      const [video, chapters, window, chapter] = await Promise.all([
        getVideo(ctx.db, session.videoId),
        listChapters(ctx.db, session.videoId),
        listSegments(ctx.db, session.videoId, { fromMs: Math.max(0, at - 90_000), toMs: at }),
        chapterAt(ctx.db, session.videoId, at),
      ])
      const recent = window.map((s) => s.text).join(' ')
      prompt = buildPrompt(video?.title ?? null, recent)
      keywordSources = [video?.title ?? '', chapter?.title ?? '', ...chapters.map((c) => c.title), recent]
    }
    const settings = await getSettings(ctx.db, request.userId)
    const subtype = audio.mimeType.split(/[/;]/)[1] ?? 'webm'

    const started = performance.now()
    const { text } = await ctx.voice.transcribe({
      audio: audio.buffer,
      filename: `recording.${EXTENSION[subtype] ?? 'webm'}`,
      mimeType: audio.mimeType,
      prompt,
      keywords: buildKeywords(keywordSources),
      languages: settings.general.language === 'en' ? ['en', 'pt'] : ['pt', 'en'],
    }, signal)
    const durationMs = performance.now() - started
    await recordEvents(ctx.db, request.userId, [
      { name: 'voice.transcript_final', durationMs, ...(session ? { sessionId: session.id } : {}), ...(videoId ? { videoId } : {}), props: { bytes: audio.buffer.length } },
    ]).catch(() => undefined)

    if (text === '') throw new AppError('bad_request', 'Não consegui entender a gravação. Tente falar de novo.')
    return { text, durationMs: Math.round(durationMs) }
  })

  /** Optional spoken companion reply (spec §6.1 step 9), streamed as MP3. */
  app.post('/v1/voice/speech', async (request, reply) => {
    const signal = voiceSignal(request, reply)
    if (!ctx.voice) throw new AppError('ai_not_configured', 'Configure OPENAI_API_KEY para usar a voz.')
    const { text } = parseInput(SpeechRequestSchema, request.body)
    const settings = await getSettings(ctx.db, request.userId)
    const started = performance.now()
    const audio = await ctx.voice.speak({ text, voice: settings.voice.companionVoice, speed: settings.voice.voiceSpeed }, signal)
    void recordEvents(ctx.db, request.userId, [{ name: 'voice.tts_start', durationMs: performance.now() - started }]).catch(() => undefined)
    return reply.header('content-type', audio.contentType).header('cache-control', 'no-store').send(Readable.from(audio.body))
  })
}
