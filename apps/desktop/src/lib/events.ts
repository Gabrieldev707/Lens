/**
 * Client-side event model (spec §59). Features publish what happened; session sync,
 * telemetry and the companion subscribe. Keeps modules decoupled without a framework.
 */
export type LensEvent =
  | { type: 'video.loaded'; sourceId: string; durationMs: number }
  | { type: 'video.played'; positionMs: number }
  | { type: 'video.paused'; positionMs: number }
  | { type: 'video.seeked'; fromMs: number; toMs: number }
  | { type: 'video.completed'; positionMs: number }
  | { type: 'video.rate_changed'; rate: number }
  | { type: 'video.error'; message: string }

type Handler<T extends LensEvent['type']> = (event: Extract<LensEvent, { type: T }>) => void

const handlers = new Map<LensEvent['type'], Set<(event: LensEvent) => void>>()

export function emit(event: LensEvent): void {
  for (const handler of handlers.get(event.type) ?? []) {
    try {
      handler(event)
    } catch (error) {
      console.error(`handler for ${event.type} failed`, error)
    }
  }
}

export function on<T extends LensEvent['type']>(type: T, handler: Handler<T>): () => void {
  const set = handlers.get(type) ?? new Set()
  const wrapped = handler as (event: LensEvent) => void
  set.add(wrapped)
  handlers.set(type, set)
  return () => set.delete(wrapped)
}
