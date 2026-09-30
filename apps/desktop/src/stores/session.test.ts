import type { StudySession } from '@lens/schemas'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sessionsApi = vi.hoisted(() => ({ open: vi.fn(), updatePosition: vi.fn() }))
vi.mock('../lib/sessions-api', () => ({ sessionsApi }))
vi.mock('../lib/study-api', () => ({ resumeApi: { threads: vi.fn(async () => []) } }))

const { useSessionStore } = await import('./session')
const { emit } = await import('../lib/events')

const session = (id: string, videoId: string): StudySession => ({
  id,
  userId: '00000000-0000-4000-8000-000000000001',
  videoId,
  currentPositionMs: 0,
  activeThreadId: null,
  currentMode: 'direct',
  studyModeEnabled: false,
  learningGoal: null,
  startedAt: '2026-09-29T00:00:00.000Z',
  lastActiveAt: '2026-09-29T00:00:00.000Z',
  completedAt: null,
})

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

beforeEach(() => {
  sessionsApi.open.mockReset()
  sessionsApi.updatePosition.mockReset()
  sessionsApi.updatePosition.mockImplementation(async (id: string) => session(id, 'v'))
  localStorage.clear()
  useSessionStore.getState().close()
})

describe('session position sync', () => {
  it('writes positions only to the session opened last, however the opens resolve', async () => {
    const first = deferred<StudySession>()
    const second = deferred<StudySession>()
    sessionsApi.open.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    // Switching videos quickly (or React's double effect in development): two opens in flight.
    const opening = useSessionStore.getState().open('video-a')
    useSessionStore.getState().close()
    const reopening = useSessionStore.getState().open('video-b')
    second.resolve(session('session-b', 'video-b'))
    await reopening
    first.resolve(session('session-a', 'video-a'))
    await opening

    expect(useSessionStore.getState().session?.id).toBe('session-b')
    emit({ type: 'video.seeked', fromMs: 0, toMs: 1_420_000 })
    expect(sessionsApi.updatePosition.mock.calls.map(([id, ms]) => [id, ms])).toEqual([['session-b', 1_420_000]])
  })
})
