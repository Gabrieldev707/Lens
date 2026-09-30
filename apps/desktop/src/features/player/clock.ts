import { useSyncExternalStore } from 'react'

/**
 * The playback position changes ~4×/s. It deliberately lives outside React state
 * (spec §38: no unnecessary high-frequency re-renders). Components either subscribe
 * at second granularity or update the DOM directly via `subscribe`.
 */
let positionMs = 0
const listeners = new Set<(ms: number) => void>()

export const playerClock = {
  get: (): number => positionMs,
  set(ms: number): void {
    if (ms === positionMs) return
    positionMs = ms
    for (const listener of listeners) listener(ms)
  },
  subscribe(listener: (ms: number) => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

const secondSnapshot = () => Math.floor(positionMs / 1000)

/** Re-renders at most once per displayed second. */
export function usePositionSeconds(): number {
  return useSyncExternalStore(playerClock.subscribe, secondSnapshot)
}
