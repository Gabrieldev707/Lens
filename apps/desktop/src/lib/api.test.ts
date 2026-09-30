import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiRequestError } from './api'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('api client', () => {
  it('sends the client header and validates the response', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(200, { ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await api('GET', '/v1/x', { schema: z.object({ ok: z.boolean() }) })
    expect(result.ok).toBe(true)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect((init.headers as Record<string, string>)['x-lens-client']).toBe('desktop')
  })

  it('maps typed API errors', async () => {
    vi.stubGlobal('fetch', async () =>
      json(422, { error: { code: 'transcript_unavailable', message: 'no captions', retryable: false } }),
    )
    const error = await api('GET', '/v1/x').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiRequestError)
    expect(error).toMatchObject({ code: 'transcript_unavailable', status: 422, retryable: false })
  })

  it('reports an unreachable local service as a retryable network error', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(api('GET', '/v1/x')).rejects.toMatchObject({ code: 'network', retryable: true })
  })

  it('rejects responses that do not match the contract', async () => {
    vi.stubGlobal('fetch', async () => json(200, { ok: 'yes' }))
    await expect(api('GET', '/v1/x', { schema: z.object({ ok: z.boolean() }) })).rejects.toMatchObject({
      code: 'invalid_response',
    })
  })
})
