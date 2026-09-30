import { create } from 'zustand'
import type { PlayerController, PlayerSnapshot, PlayerStatus } from '../features/player/controller'

/**
 * Player state (spec §37.2). Low-frequency only: status, duration, rate, errors.
 * The playback position lives in `playerClock`.
 */
interface PlayerState {
  controller: PlayerController | null
  sourceId: string | null
  status: PlayerStatus | 'idle'
  durationMs: number
  playbackRate: number
  error: string | null
  attach: (controller: PlayerController) => void
  detach: (controller: PlayerController) => void
  applySnapshot: (snapshot: PlayerSnapshot) => void
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  controller: null,
  sourceId: null,
  status: 'idle',
  durationMs: 0,
  playbackRate: 1,
  error: null,
  attach: (controller) => set({ controller, sourceId: controller.sourceId, ...controller.getSnapshot() }),
  detach: (controller) => {
    if (get().controller === controller) {
      set({ controller: null, sourceId: null, status: 'idle', durationMs: 0, error: null })
    }
  },
  applySnapshot: (snapshot) => set(snapshot),
}))

/** Imperative access for features that command the player (voice, markers, companion actions). */
export function player(): PlayerController | null {
  return usePlayerStore.getState().controller
}
