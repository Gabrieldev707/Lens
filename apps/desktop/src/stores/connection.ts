import { create } from 'zustand'
import { apiFetch, onReachability } from '../lib/api'

/**
 * Whether the local LENS service is reachable (spec §64 graceful degradation). Learned from
 * real requests; only while unreachable does it poll /health to notice the recovery.
 */
interface ConnectionState {
  online: boolean
  checking: boolean
  check: () => Promise<void>
}

const POLL_MS = 5_000
let timer: ReturnType<typeof setTimeout> | null = null

export const useConnectionStore = create<ConnectionState>((set, get) => ({
  online: true,
  checking: false,
  check: async () => {
    if (get().checking) return
    set({ checking: true })
    // apiFetch reports the outcome through onReachability.
    await apiFetch('/health').catch(() => undefined)
    set({ checking: false })
  },
}))

onReachability((reachable) => {
  if (useConnectionStore.getState().online !== reachable) useConnectionStore.setState({ online: reachable })
  if (reachable) {
    if (timer) clearTimeout(timer)
    timer = null
    return
  }
  timer ??= setTimeout(function poll() {
    timer = null
    void useConnectionStore
      .getState()
      .check()
      .then(() => {
        if (!useConnectionStore.getState().online) timer ??= setTimeout(poll, POLL_MS)
      })
  }, POLL_MS)
})
