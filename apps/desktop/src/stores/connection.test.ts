import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { useConnectionStore } from './connection'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('local service reachability (spec §64, §65)', () => {
  it('goes offline on a network failure and back online when /health answers', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(api('GET', '/v1/settings')).rejects.toMatchObject({ code: 'network' })
    expect(useConnectionStore.getState().online).toBe(false)

    // Still down at the first poll…
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/\/health$/), expect.anything())
    expect(useConnectionStore.getState().online).toBe(false)

    // …then the service comes back.
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(useConnectionStore.getState().online).toBe(true)

    // Once online it stops polling.
    const calls = fetchMock.mock.calls.length
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetchMock.mock.calls.length).toBe(calls)
  })

  it('treats an HTTP error as reachable (the service answered)', async () => {
    useConnectionStore.setState({ online: false })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 500 })))
    await expect(api('GET', '/v1/settings')).rejects.toBeTruthy()
    expect(useConnectionStore.getState().online).toBe(true)
  })
})
