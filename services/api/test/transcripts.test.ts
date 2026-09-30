import { VideoSchema } from '@lens/schemas'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resumePendingIngestions } from '../src/modules/transcripts/ingestion'
import { selectCaptionTrack } from '../src/modules/transcripts/youtube-source'
import { syntheticLecture } from './fakes'
import { clientHeaders, createTestContext, type TestContext } from './helpers'

const VIDEO_URL = 'https://www.youtube.com/watch?v=AAAAAAAAAAA'
const DESCRIPTION = '0:00 Authentication\n2:00 Authorization\n4:00 Kerberos'

let t: TestContext

beforeAll(async () => {
  t = await createTestContext()
})
beforeEach(async () => {
  await t.reset()
})
afterAll(async () => {
  await t.close()
})

const post = (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers: clientHeaders, payload })
const get = (url: string) => t.app.inject({ method: 'GET', url, headers: clientHeaders })

async function createLectureVideo() {
  t.youtube.add('AAAAAAAAAAA', {
    title: 'Auth lecture',
    durationMs: 360_000,
    description: DESCRIPTION,
    tracks: [{ track: { languageCode: 'en', kind: 'manual', name: 'English' }, segments: syntheticLecture() }],
  })
  const res = await post('/v1/videos', { url: VIDEO_URL })
  expect(res.statusCode).toBe(201)
  await t.app.lens.ingestion.idle()
  return VideoSchema.parse(res.json())
}

describe('video creation and ingestion (spec §7.1)', () => {
  it('resolves metadata, stores chapters, then segments → chunks → embeddings → ready', async () => {
    const video = await createLectureVideo()
    expect(video.title).toBe('Auth lecture')

    const ready = VideoSchema.parse((await get(`/v1/videos/${video.id}`)).json())
    expect(ready).toMatchObject({ transcriptStatus: 'ready', transcriptSource: 'youtube_manual', transcriptLanguage: 'en' })

    const chapters = (await get(`/v1/videos/${video.id}/chapters`)).json()
    expect(chapters.map((c: { title: string }) => c.title)).toEqual(['Authentication', 'Authorization', 'Kerberos'])

    const transcript = (await get(`/v1/videos/${video.id}/transcript`)).json()
    expect(transcript.segments).toHaveLength(90)

    const { rows } = await t.db.query<{ chunks: number; embedded: number; chaptered: number }>(
      `SELECT count(*)::int AS chunks, count(embedding)::int AS embedded, count(chapter_id)::int AS chaptered
       FROM transcript_chunks WHERE video_id = $1`,
      [video.id],
    )
    expect(rows[0]?.chunks).toBeGreaterThan(5)
    expect(rows[0]?.embedded).toBe(rows[0]?.chunks)
    expect(rows[0]?.chaptered).toBe(rows[0]?.chunks)
  })

  it('is idempotent for the same video and rejects non-YouTube links', async () => {
    const video = await createLectureVideo()
    const again = await post('/v1/videos', { url: 'https://youtu.be/AAAAAAAAAAA?t=30' })
    expect(again.statusCode).toBe(200)
    expect(again.json().id).toBe(video.id)

    const bad = await post('/v1/videos', { url: 'https://vimeo.com/1234' })
    expect(bad.statusCode).toBe(422)
    expect(bad.json().error.code).toBe('unsupported_source')
  })

  it('defers ingestion to the first open when "preload transcript" is off (§49)', async () => {
    await t.app.inject({ method: 'PATCH', url: '/v1/settings', headers: clientHeaders, payload: { performance: { preloadTranscript: false } } })
    t.youtube.add('AAAAAAAAAAA', {
      title: 'Auth lecture',
      durationMs: 360_000,
      tracks: [{ track: { languageCode: 'en', kind: 'manual', name: 'English' }, segments: syntheticLecture() }],
    })
    const video = VideoSchema.parse((await post('/v1/videos', { url: VIDEO_URL })).json())
    await t.app.lens.ingestion.idle()
    expect(VideoSchema.parse((await get(`/v1/videos/${video.id}`)).json()).transcriptStatus).toBe('pending')
    // A restart does not start it either.
    expect(await resumePendingIngestions(t.db, t.app.lens.ingestion, { includeNotStarted: false })).toBe(0)

    await post('/v1/sessions', { videoId: video.id })
    await t.app.lens.ingestion.idle()
    expect(VideoSchema.parse((await get(`/v1/videos/${video.id}`)).json()).transcriptStatus).toBe('ready')
  })

  it('maps an unavailable video to 404', async () => {
    const res = await post('/v1/videos', { url: 'https://youtu.be/ZZZZZZZZZZZ' })
    expect(res.statusCode).toBe(404)
  })

  it('marks videos without captions unavailable, then accepts a manual VTT import (§65)', async () => {
    t.youtube.add('BBBBBBBBBBB', { title: 'No captions' })
    const created = await post('/v1/videos', { url: 'https://youtu.be/BBBBBBBBBBB' })
    await t.app.lens.ingestion.idle()
    const unavailable = (await get(`/v1/videos/${created.json().id}`)).json()
    expect(unavailable.transcriptStatus).toBe('unavailable')
    expect(unavailable.transcriptError).toMatch(/VTT ou SRT/)

    const vtt = ['WEBVTT', '', '00:00:01.000 --> 00:00:05.000', 'Trust boundaries separate components.', '',
      '00:00:05.000 --> 00:00:09.000', 'Policy enforcement belongs outside the model.'].join('\n')
    const imported = await post(`/v1/videos/${created.json().id}/transcript/import`, { format: 'vtt', content: vtt })
    expect(imported.statusCode).toBe(200)
    await t.app.lens.ingestion.idle()
    const ready = (await get(`/v1/videos/${created.json().id}`)).json()
    expect(ready).toMatchObject({ transcriptStatus: 'ready', transcriptSource: 'user_import', transcriptError: null })
  })

  it('rejects malformed subtitle files with a clear 400', async () => {
    const video = await createLectureVideo()
    const res = await post(`/v1/videos/${video.id}/transcript/import`, { format: 'vtt', content: 'not subtitles' })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toMatch(/WEBVTT/)
  })
})

describe('without an embedding provider', () => {
  let noKey: TestContext
  beforeAll(async () => {
    noKey = await createTestContext({ embeddings: null })
    await noKey.reset()
  })
  afterAll(async () => {
    await noKey.close()
  })

  it('stops at "embedding" with a clear message, keeps temporal context working, and resumes', async () => {
    noKey.youtube.add('CCCCCCCCCCC', {
      tracks: [{ track: { languageCode: 'en', kind: 'asr', name: 'auto' }, segments: syntheticLecture() }],
    })
    const created = await noKey.app.inject({
      method: 'POST',
      url: '/v1/videos',
      headers: clientHeaders,
      payload: { url: 'https://youtu.be/CCCCCCCCCCC' },
    })
    await noKey.app.lens.ingestion.idle()
    const id = created.json().id as string
    const video = (await noKey.app.inject({ method: 'GET', url: `/v1/videos/${id}`, headers: clientHeaders })).json()
    expect(video).toMatchObject({ transcriptStatus: 'embedding', transcriptSource: 'youtube_asr' })
    expect(video.transcriptError).toMatch(/OPENAI_API_KEY/)

    const context = (
      await noKey.app.inject({ method: 'GET', url: `/v1/videos/${id}/context?positionMs=150000&q=roles`, headers: clientHeaders })
    ).json()
    expect(context.temporal.segments.length).toBeGreaterThan(0)
    expect(context.semanticAvailable).toBe(false)

    expect(await resumePendingIngestions(noKey.db, noKey.app.lens.ingestion)).toBe(1)
    await noKey.app.lens.ingestion.idle()
  })
})

describe('retrieval (spec §13)', () => {
  it('temporal window returns what was said just before the position', async () => {
    const video = await createLectureVideo()
    const res = (await get(`/v1/videos/${video.id}/context?positionMs=150000`)).json()
    const segments = res.temporal.segments as { startMs: number; text: string }[]
    expect(segments[0]?.startMs).toBeGreaterThanOrEqual(28_000)
    expect(segments.at(-1)?.startMs).toBeLessThanOrEqual(160_000)
    expect(segments.some((s) => s.text.includes('Authorization'))).toBe(true)
    expect(res.chapter.title).toBe('Authorization')
  })

  it('semantic search finds the right region and flags parts not yet watched', async () => {
    const video = await createLectureVideo()
    const res = (
      await get(`/v1/videos/${video.id}/context?positionMs=60000&q=${encodeURIComponent('kerberos ticket granting KDC')}`)
    ).json()
    const top = res.semantic[0]
    expect(top.text).toContain('Kerberos')
    expect(top.startMs).toBeGreaterThanOrEqual(235_000)
    expect(top.watched).toBe(false)
    expect(res.timings.totalMs).toBeGreaterThan(0)
  })

  it('uses the HNSW index for filtered vector search', async () => {
    await createLectureVideo()
    const { rows } = await t.db.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE indexname = 'transcript_chunks_embedding_hnsw'",
    )
    expect(rows[0]?.indexdef).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/)
    const setting = await t.db.query<Record<string, string>>('SHOW hnsw.iterative_scan')
    expect(setting.rows[0]?.['hnsw.iterative_scan']).toBe('relaxed_order')
  })
})

describe('selectCaptionTrack (ADR-003)', () => {
  const track = (languageCode: string, kind: 'asr' | 'manual') => ({ languageCode, kind, name: languageCode, baseUrl: languageCode })

  it('prefers a manual track in the spoken language over ASR and other languages', () => {
    const tracks = [track('ar', 'manual'), track('en', 'asr'), track('en-US', 'manual')]
    expect(selectCaptionTrack(tracks, 1)?.languageCode).toBe('en-US')
  })

  it('ignores dubbed-audio ASR tracks by following the default audio track', () => {
    const tracks = [track('fr-FR', 'asr'), track('de-DE', 'asr'), track('en', 'asr')]
    expect(selectCaptionTrack(tracks, 2)?.languageCode).toBe('en')
  })

  it('falls back to preferred languages, then anything', () => {
    expect(selectCaptionTrack([track('ja', 'manual'), track('pt-BR', 'manual')], null)?.languageCode).toBe('pt-BR')
    expect(selectCaptionTrack([track('ja', 'manual')], null)?.languageCode).toBe('ja')
    expect(selectCaptionTrack([], null)).toBeNull()
  })
})
