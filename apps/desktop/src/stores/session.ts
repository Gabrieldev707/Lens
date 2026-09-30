import type { StudySession, Thread } from '@lens/schemas'
import { create } from 'zustand'
import { on } from '../lib/events'
import { sessionsApi } from '../lib/sessions-api'
import { resumeApi } from '../lib/study-api'
import { playerClock } from '../features/player/clock'

/**
 * Session state (spec §37.2, §12). The playback position is persisted to the API and
 * cached locally, so closing the app mid-video never loses the timestamp (§64).
 */
interface SessionState {
  session: StudySession | null
  /** Active reasoning thread (spec §14), kept current by post-turn reflection. */
  thread: Thread | null
  /** The last reflection failed: the summary does not include the latest exchanges yet. */
  threadStale: boolean
  error: string | null
  setThread: (thread: Thread) => void
  markThreadStale: () => void
  open: (videoId: string) => Promise<StudySession | null>
  close: () => void
}

const SYNC_EVERY_MS = 5_000
const cacheKey = (sessionId: string) => `lens:position:${sessionId}`

interface CachedPosition {
  positionMs: number
  observedAt: string
}

export function readCachedPosition(sessionId: string): CachedPosition | null {
  try {
    const raw = localStorage.getItem(cacheKey(sessionId))
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<CachedPosition>
    return typeof value.positionMs === 'number' && typeof value.observedAt === 'string'
      ? { positionMs: value.positionMs, observedAt: value.observedAt }
      : null
  } catch {
    return null
  }
}

function writeCachedPosition(sessionId: string, positionMs: number): CachedPosition {
  const entry = { positionMs, observedAt: new Date().toISOString() }
  try {
    localStorage.setItem(cacheKey(sessionId), JSON.stringify(entry))
  } catch {
    // Storage can be unavailable; the server copy still exists.
  }
  return entry
}

let stopSync: (() => void) | null = null
/**
 * Bumped by every open and close. An open that resolves after a newer open or a close (a quick
 * switch to another video, React's double effect in development) is stale: it must not start
 * syncing, or it would keep writing the new player's position into the old session.
 */
let generation = 0

/** Wires player events to position persistence for one session. */
function startPositionSync(sessionId: string): () => void {
  let lastSentMs = -1
  const push = (positionMs: number) => {
    const entry = writeCachedPosition(sessionId, positionMs)
    if (Math.abs(positionMs - lastSentMs) < 500) return
    lastSentMs = positionMs
    sessionsApi.updatePosition(sessionId, positionMs, entry.observedAt).catch(() => {
      // Offline: the local cache is reconciled next time the session opens.
    })
  }

  let timer: ReturnType<typeof setInterval> | null = null
  const stopTimer = () => {
    if (timer) clearInterval(timer)
    timer = null
  }
  const offs = [
    on('video.played', () => {
      stopTimer()
      timer = setInterval(() => push(playerClock.get()), SYNC_EVERY_MS)
    }),
    on('video.paused', (event) => {
      stopTimer()
      push(event.positionMs)
    }),
    on('video.seeked', (event) => push(event.toMs)),
    on('video.completed', (event) => {
      stopTimer()
      push(event.positionMs)
    }),
  ]
  // Closing or hiding the window: the synchronous local write is what survives.
  const onHide = () => {
    if (document.visibilityState === 'hidden') push(playerClock.get())
  }
  const onPageHide = () => writeCachedPosition(sessionId, playerClock.get())
  document.addEventListener('visibilitychange', onHide)
  window.addEventListener('pagehide', onPageHide)

  return () => {
    stopTimer()
    for (const off of offs) off()
    document.removeEventListener('visibilitychange', onHide)
    window.removeEventListener('pagehide', onPageHide)
    push(playerClock.get())
  }
}

export const useSessionStore = create<SessionState>((set) => ({
  session: null,
  thread: null,
  threadStale: false,
  error: null,
  setThread: (thread) =>
    set((state) => ({ thread, threadStale: false, session: state.session ? { ...state.session, activeThreadId: thread.id } : null })),
  markThreadStale: () => set({ threadStale: true }),
  open: async (videoId) => {
    const mine = ++generation
    stopSync?.()
    stopSync = null
    try {
      let session = await sessionsApi.open(videoId)
      // Reconcile a position that only reached the local cache (app closed or offline).
      const cached = readCachedPosition(session.id)
      if (cached && cached.positionMs !== session.currentPositionMs) {
        session = await sessionsApi.updatePosition(session.id, cached.positionMs, cached.observedAt).catch(() => session)
      }
      const threads = session.activeThreadId ? await resumeApi.threads(session.id).catch(() => []) : []
      if (mine !== generation) return session
      set({ session, thread: threads.find((t) => t.id === session.activeThreadId) ?? null, error: null })
      stopSync = startPositionSync(session.id)
      return session
    } catch {
      if (mine === generation) set({ session: null, error: 'Não foi possível abrir a sessão de estudo.' })
      return null
    }
  },
  close: () => {
    generation++
    stopSync?.()
    stopSync = null
    set({ session: null, thread: null, threadStale: false })
  },
}))
