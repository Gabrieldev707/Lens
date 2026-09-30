import { TurnEventSchema, type TurnEvent } from '@lens/schemas'
import type { ModelEvent, ModelRequest, StructuredRequest } from '../src/ai/companion-model'
import type { EmbeddingProvider } from '../src/ai/embeddings'
import type { SpeechRequest, TranscriptionRequest } from '../src/ai/voice'
import { AppError } from '../src/lib/errors'
import type { RawSegment } from '../src/modules/transcripts/segments'
import type { CaptionTrack, YouTubeSource, YouTubeVideoInfo } from '../src/modules/transcripts/youtube-source'

/**
 * Test double: deterministic bag-of-words vectors. Texts that share words are close in
 * cosine space, which is enough to exercise pgvector/HNSW retrieval end to end.
 * It is NOT a semantic model; production uses OpenAI embeddings.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly model = 'fake-bag-of-words'
  readonly dimensions = 1536
  calls = 0

  async embed(texts: readonly string[]): Promise<number[][]> {
    this.calls++
    return texts.map((text) => bagOfWords(text, this.dimensions))
  }
}

function bagOfWords(text: string, dimensions: number): number[] {
  const vector = new Array<number>(dimensions).fill(0)
  for (const token of text.toLowerCase().match(/\p{L}{3,}/gu) ?? []) {
    let hash = 2166136261
    for (const char of token) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
    const index = Math.abs(hash) % dimensions
    vector[index] = (vector[index] ?? 0) + 1
  }
  const norm = Math.hypot(...vector) || 1
  return vector.map((value) => value / norm)
}

interface FakeVideo {
  info: YouTubeVideoInfo
  captions: Map<string, RawSegment[]>
}

export class FakeYouTubeSource implements YouTubeSource {
  private readonly videos = new Map<string, FakeVideo>()
  getVideoCalls = 0

  add(
    sourceId: string,
    options: {
      title?: string
      durationMs?: number
      description?: string
      tracks?: { track: Omit<CaptionTrack, 'baseUrl'>; segments: RawSegment[] }[]
      defaultCaptionIndex?: number | null
    } = {},
  ): void {
    const captions = new Map<string, RawSegment[]>()
    const captionTracks = (options.tracks ?? []).map(({ track, segments }, i) => {
      const baseUrl = `fake://${sourceId}/${i}`
      captions.set(baseUrl, segments)
      return { ...track, baseUrl }
    })
    this.videos.set(sourceId, {
      captions,
      info: {
        sourceId,
        title: options.title ?? `Video ${sourceId}`,
        channelName: 'Test channel',
        durationMs: options.durationMs ?? null,
        thumbnailUrl: null,
        description: options.description ?? null,
        isLive: false,
        captionTracks,
        defaultCaptionIndex: options.defaultCaptionIndex ?? (captionTracks.length > 0 ? 0 : null),
      },
    })
  }

  async getVideo(sourceId: string): Promise<YouTubeVideoInfo> {
    this.getVideoCalls++
    const video = this.videos.get(sourceId)
    if (!video) throw new AppError('not_found', 'Vídeo indisponível')
    return video.info
  }

  async fetchCaptions(track: CaptionTrack): Promise<RawSegment[]> {
    for (const video of this.videos.values()) {
      const segments = video.captions.get(track.baseUrl)
      if (segments) return segments
    }
    throw new AppError('upstream_unavailable', 'caption track not found')
  }
}

/**
 * A synthetic ~6 minute lecture with three clearly separated topics, 4 s per line.
 * Used to check that temporal and semantic retrieval land in the right region.
 */
export function syntheticLecture(): RawSegment[] {
  const topics = [
    'Authentication verifies identity with passwords and login factors before any session exists.',
    'Authorization decides access using roles and permissions, which is what RBAC models for each user.',
    'Kerberos issues a ticket granting ticket from the KDC so services never see the password.',
  ]
  const segments: RawSegment[] = []
  for (let i = 0; i < 90; i++) {
    const topic = topics[Math.floor(i / 30)] ?? ''
    segments.push({ startMs: i * 4_000, endMs: i * 4_000 + 3_800, text: `${topic.replace(/\.$/, '')} point ${i}.` })
  }
  return segments
}

export type ScriptStep = ModelEvent | { type: 'wait'; ms: number } | { type: 'throw'; error: Error }

const done = (outputTokens = 12): ScriptStep => ({
  type: 'completed',
  usage: { inputTokens: 1_000, cachedInputTokens: 400, outputTokens },
  truncated: false,
})

/**
 * Test double for the companion model: replays a script of stream events and records
 * every request, so tests can assert on the exact context the model would receive.
 */
export class ScriptedModel {
  readonly requests: ModelRequest[] = []
  readonly structuredRequests: StructuredRequest[] = []
  private scripts: ((request: ModelRequest) => ScriptStep[])[] = []
  private structuredHandler: (request: StructuredRequest) => unknown = () => ({})
  // A handler may return a promise: tests hold a reflection back with it (a barrier, never a timer).
  /** Evidence relation checks (Etapa 3.3); by default unusable, so no change can happen (fail closed). */
  private relationHandler: (request: StructuredRequest) => unknown = () => ({})

  /** Queues the script for the next stream call; without one, answers "Resposta curta." */
  next(script: ScriptStep[] | ((request: ModelRequest) => ScriptStep[])): this {
    this.scripts.push(typeof script === 'function' ? script : () => script)
    return this
  }

  onStructured(handler: (request: StructuredRequest) => unknown): this {
    this.structuredHandler = handler
    return this
  }

  /** What the evidence relation check answers (Etapa 3.3). */
  onRelation(handler: (request: StructuredRequest) => unknown): this {
    this.relationHandler = handler
    return this
  }

  reset(): void {
    this.requests.length = 0
    this.structuredRequests.length = 0
    this.scripts = []
    this.structuredHandler = () => ({})
    this.relationHandler = () => ({})
  }

  async *stream(request: ModelRequest, signal: AbortSignal) {
    this.requests.push(request)
    const script = this.scripts.shift() ?? (() => [{ type: 'text_delta', delta: 'Resposta ' }, { type: 'text_delta', delta: 'curta.' }, done()])
    for (const step of script(request)) {
      if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      if (step.type === 'wait') {
        await new Promise((resolve) => setTimeout(resolve, step.ms))
        if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        continue
      }
      if (step.type === 'throw') throw step.error
      yield step
    }
  }

  async complete(request: StructuredRequest) {
    this.structuredRequests.push(request)
    const output: unknown = await (request.schemaName === 'evidence_relation' ? this.relationHandler(request) : this.structuredHandler(request))
    return { output, usage: { inputTokens: 500, cachedInputTokens: 0, outputTokens: 80 } }
  }
}

export const completed = done

/** Parses a buffered SSE body, validating every event against the public contract. */
export function parseSse(body: string): TurnEvent[] {
  return body
    .split(/\n\n/)
    .map((block) => block.split(/\n/).find((line) => line.startsWith('data: ')))
    .filter((line): line is string => line !== undefined)
    .map((line) => TurnEventSchema.parse(JSON.parse(line.slice('data: '.length))))
}

export function ofType<K extends TurnEvent['type']>(events: readonly TurnEvent[], type: K): Extract<TurnEvent, { type: K }>[] {
  return events.filter((event): event is Extract<TurnEvent, { type: K }> => event.type === type)
}

/** Voice double: records transcription hints; returns scripted text and fake MP3 bytes. */
export class FakeVoice {
  readonly transcriptions: TranscriptionRequest[] = []
  readonly speeches: SpeechRequest[] = []
  nextText = 'o que ele quis dizer com isso?'

  async transcribe(request: TranscriptionRequest) {
    this.transcriptions.push(request)
    return { text: this.nextText }
  }

  async speak(request: SpeechRequest) {
    this.speeches.push(request)
    return {
      contentType: 'audio/mpeg',
      body: (async function* () {
        yield new Uint8Array([0xff, 0xfb, 0x90, 0x64])
        yield new Uint8Array([0x00, 0x01])
      })(),
    }
  }
}

/** Builds a multipart/form-data body by hand (fields first, then the audio file). */
export function multipartBody(fields: Record<string, string>, file: { name: string; type: string; data: Buffer } | null) {
  const boundary = '----lens-test-boundary'
  const parts: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  if (file) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`),
      file.data,
      Buffer.from('\r\n'),
    )
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

/** A promise the test resolves when it decides (a barrier, never a timer). */
export function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
