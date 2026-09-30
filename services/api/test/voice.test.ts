import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildKeywords, extractTerms } from '../src/modules/voice/hints'
import { multipartBody, syntheticLecture } from './fakes'
import { clientHeaders, createTestContext, type TestContext } from './helpers'

let t: TestContext

beforeAll(async () => {
  t = await createTestContext()
})
beforeEach(async () => {
  await t.reset()
  t.voice.transcriptions.length = 0
  t.voice.speeches.length = 0
})
afterAll(async () => {
  await t.close()
})

const audio = { name: 'rec.webm', type: 'audio/webm;codecs=opus', data: Buffer.alloc(4_096, 7) }

async function transcribe(fields: Record<string, string>, file: typeof audio | null = audio) {
  const body = multipartBody(fields, file)
  return t.app.inject({
    method: 'POST',
    url: '/v1/voice/transcriptions',
    headers: { ...clientHeaders, 'content-type': body.contentType },
    payload: body.payload,
  })
}

describe('voice transcription (spec §6.1, §6.2)', () => {
  it('transcribes with study-context hints: domain terms, video terms and what was just said', async () => {
    t.youtube.add('LECTURE0001', {
      title: 'Kerberos and RBAC in Active Directory',
      durationMs: 360_000,
      description: '0:00 Authentication\n2:00 Authorization\n4:00 Kerberos',
      tracks: [{ track: { languageCode: 'en', kind: 'manual', name: 'English' }, segments: syntheticLecture() }],
    })
    const video = (await t.app.inject({ method: 'POST', url: '/v1/videos', headers: clientHeaders, payload: { url: 'https://youtu.be/LECTURE0001' } })).json()
    await t.app.lens.ingestion.idle()
    const session = (await t.app.inject({ method: 'POST', url: '/v1/sessions', headers: clientHeaders, payload: { videoId: video.id } })).json()

    const res = await transcribe({ sessionId: session.id, positionMs: '150000' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ text: 'o que ele quis dizer com isso?' })

    const request = t.voice.transcriptions[0]
    expect(request?.mimeType).toBe('audio/webm')
    expect(request?.filename).toBe('recording.webm')
    expect(request?.keywords).toEqual(expect.arrayContaining(['RBAC', 'Kerberos', 'pgvector', 'Active', 'Directory']))
    expect(request?.prompt).toContain('Kerberos and RBAC in Active Directory')
    expect(request?.prompt).toContain('Authorization decides access')
    expect(request?.languages).toEqual(['pt', 'en'])

    const { rows } = await t.db.query<{ name: string }>("SELECT name FROM telemetry_events WHERE name = 'voice.transcript_final'")
    expect(rows).toHaveLength(1)
  })

  it('works without a session (no context hints) and never persists audio', async () => {
    const res = await transcribe({})
    expect(res.statusCode).toBe(200)
    const tables = await t.db.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename ILIKE '%audio%'")
    expect(tables.rows).toHaveLength(0)
  })

  it('rejects empty recordings and unsupported formats with clear 400s', async () => {
    expect((await transcribe({}, null)).statusCode).toBe(400)
    expect((await transcribe({}, { ...audio, data: Buffer.alloc(10) })).json().error.message).toMatch(/vazia/)
    expect((await transcribe({}, { ...audio, type: 'application/pdf' })).json().error.message).toMatch(/não suportado/)
  })

  it('reports an empty transcription instead of sending an empty message', async () => {
    t.voice.nextText = ''
    const res = await transcribe({})
    expect(res.statusCode).toBe(400)
    t.voice.nextText = 'o que ele quis dizer com isso?'
  })
})

describe('spoken reply (spec §6.1 step 9)', () => {
  it('streams MP3 using the voice settings', async () => {
    await t.app.inject({ method: 'PATCH', url: '/v1/settings', headers: clientHeaders, payload: { voice: { companionVoice: 'cedar', voiceSpeed: 1.2 } } })
    const res = await t.app.inject({ method: 'POST', url: '/v1/voice/speech', headers: clientHeaders, payload: { text: 'Nesse trecho ele define RBAC.' } })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('audio/mpeg')
    expect(res.rawPayload).toEqual(Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x01]))
    expect(t.voice.speeches[0]).toEqual({ text: 'Nesse trecho ele define RBAC.', voice: 'cedar', speed: 1.2 })
  })
})

describe('transcription hints', () => {
  it('extracts terminology, not ordinary words', () => {
    expect(extractTerms('Then the KDC issues a TGT. The OAuth2 flow uses JWTs, says Kasparov and pgVector.')).toEqual([
      'KDC',
      'TGT',
      'OAuth2',
      'JWTs',
      'Kasparov',
      'pgVector',
    ])
  })

  it('dedupes case-insensitively and caps the list', () => {
    const keywords = buildKeywords(['rbac RBAC Kerberos', Array.from({ length: 200 }, (_, i) => `Term${i}`).join(' ')])
    expect(keywords.filter((k) => k.toLowerCase() === 'rbac')).toHaveLength(1)
    expect(keywords.length).toBeLessThanOrEqual(60)
  })
})
