import { DEFAULT_SETTINGS, HealthSchema } from '@lens/schemas'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { EMBEDDING_DIMENSIONS } from '../src/config/ai'
import { clientHeaders, createTestContext, type TestContext } from './helpers'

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

describe('health', () => {
  it('reports db and pgvector, and flags AI as not configured without a key', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    const body = HealthSchema.parse(res.json())
    expect(body.db).toBe(true)
    expect(body.pgvector).toBe(true)
    expect(body.ai.configured).toBe(false)
    expect(body.status).toBe('degraded')
  })
})

describe('embedding storage (ADR-010, ADR-018)', () => {
  it('stores every embedding as vector(1536) behind a cosine HNSW index, matching the config', async () => {
    const { rows: columns } = await t.db.query<{ table: string; dims: number }>(
      `SELECT c.relname AS table, a.atttypmod AS dims
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_type ty ON ty.oid = a.atttypid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE ty.typname = 'vector' AND n.nspname = 'public' AND c.relkind = 'r' AND NOT a.attisdropped
        ORDER BY 1`,
    )
    expect(columns).toEqual(
      ['hypotheses', 'memories', 'open_questions', 'threads', 'transcript_chunks'].map((table) => ({ table, dims: EMBEDDING_DIMENSIONS })),
    )
    const { rows: indexes } = await t.db.query<{ def: string }>(
      "SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '%USING hnsw%'",
    )
    for (const { table } of columns) {
      expect(indexes.some(({ def }) => def.includes(` ON public.${table} USING hnsw (embedding vector_cosine_ops)`))).toBe(true)
    }
    expect(t.app.lens.embeddings?.dimensions).toBe(EMBEDDING_DIMENSIONS)
  })
})

describe('request guard (ADR-007)', () => {
  it('rejects /v1 calls without the client header', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/v1/settings' })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ error: { code: 'forbidden', retryable: false } })
  })

  it('answers CORS preflight for the desktop origin only', async () => {
    const preflight = (origin: string) =>
      t.app.inject({
        method: 'OPTIONS',
        url: '/v1/settings',
        headers: {
          origin,
          'access-control-request-method': 'PATCH',
          'access-control-request-headers': 'content-type,x-lens-client',
        },
      })
    const allowed = await preflight('http://localhost:1420')
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:1420')
    const denied = await preflight('https://evil.example')
    expect(denied.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('returns a typed 404 for unknown routes', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/v1/nope', headers: clientHeaders })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toMatchObject({ error: { code: 'not_found' } })
  })
})

describe('settings', () => {
  it('returns complete defaults for a new user', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/v1/settings', headers: clientHeaders })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual(DEFAULT_SETTINGS)
    expect(DEFAULT_SETTINGS.voice.videoWhileRecording).toBe('pause')
    expect(DEFAULT_SETTINGS.voice.resumeAfterAnswer).toBe('offer')
  })

  it('persists section patches and merges them over defaults', async () => {
    const patch = await t.app.inject({
      method: 'PATCH',
      url: '/v1/settings',
      headers: clientHeaders,
      payload: { voice: { replyWithVoice: true }, ai: { debateStrictness: 'strict' } },
    })
    expect(patch.statusCode).toBe(200)
    await t.app.inject({ method: 'PATCH', url: '/v1/settings', headers: clientHeaders, payload: { voice: { voiceSpeed: 1.2 } } })

    const res = await t.app.inject({ method: 'GET', url: '/v1/settings', headers: clientHeaders })
    const settings = res.json()
    expect(settings.voice.replyWithVoice).toBe(true)
    expect(settings.voice.voiceSpeed).toBe(1.2)
    expect(settings.ai.debateStrictness).toBe('strict')
    expect(settings.general).toEqual(DEFAULT_SETTINGS.general)
  })

  it('rejects invalid values with a typed 400', async () => {
    const res = await t.app.inject({
      method: 'PATCH',
      url: '/v1/settings',
      headers: clientHeaders,
      payload: { voice: { voiceSpeed: 9 } },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({ error: { code: 'bad_request' } })
  })
})

describe('telemetry', () => {
  it('records timing events and summarizes p50/p95', async () => {
    const events = [120, 80, 100, 400, 90].map((durationMs) => ({ name: 'companion.first_token', durationMs }))
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/telemetry/events',
      headers: clientHeaders,
      payload: { events: [...events, { name: 'session.resumed', props: { success: true } }] },
    })
    expect(res.statusCode).toBe(204)

    const summary = await t.app.inject({ method: 'GET', url: '/v1/telemetry/summary', headers: clientHeaders })
    const ttft = summary.json().metrics.find((m: { name: string }) => m.name === 'companion.first_token')
    expect(ttft).toMatchObject({ count: 5, p50: 100 })
    expect(ttft.p95).toBeGreaterThan(300)
  })

  it('counts non-timing events by choice or kind (§55 resume success, crash rate)', async () => {
    const choice = (value: string) => ({ name: 'session.resume_choice', props: { choice: value } })
    await t.app.inject({
      method: 'POST',
      url: '/v1/telemetry/events',
      headers: clientHeaders,
      payload: { events: [choice('continue'), choice('continue'), choice('later'), { name: 'app.error', props: { kind: 'error' } }, { name: 'session.resume_offered' }] },
    })
    const { counts } = (await t.app.inject({ method: 'GET', url: '/v1/telemetry/summary', headers: clientHeaders })).json()
    expect(counts).toEqual([
      { name: 'app.error', variant: 'error', count: 1 },
      { name: 'session.resume_choice', variant: 'continue', count: 2 },
      { name: 'session.resume_choice', variant: 'later', count: 1 },
      { name: 'session.resume_offered', variant: null, count: 1 },
    ])
  })

  it('rejects malformed event names', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/telemetry/events',
      headers: clientHeaders,
      payload: { events: [{ name: 'Not A Name' }] },
    })
    expect(res.statusCode).toBe(400)
  })
})
