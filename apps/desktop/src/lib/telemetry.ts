import type { TelemetryEvent } from '@lens/schemas'
import { api } from './api'

/**
 * Client-side latency and product metrics (spec §32.1, §55): voice start, final transcript,
 * time to first audio, resume success, app errors. Batched, fire-and-forget, local only.
 * Never carries transcripts, audio or message text.
 */
const queue: TelemetryEvent[] = []
let timer: ReturnType<typeof setTimeout> | null = null
const FLUSH_MS = 10_000
const MAX_BATCH = 50

export function track(name: string, fields: { durationMs?: number; sessionId?: string; videoId?: string; props?: TelemetryEvent['props'] } = {}): void {
  queue.push({
    name,
    ...(fields.durationMs !== undefined ? { durationMs: Math.max(0, Math.min(3_600_000, fields.durationMs)) } : {}),
    ...(fields.sessionId ? { sessionId: fields.sessionId } : {}),
    ...(fields.videoId ? { videoId: fields.videoId } : {}),
    ...(fields.props ? { props: fields.props } : {}),
  })
  if (queue.length >= MAX_BATCH) void flush()
  else timer ??= setTimeout(() => void flush(), FLUSH_MS)
}

export async function flush(): Promise<void> {
  if (timer) clearTimeout(timer)
  timer = null
  const events = queue.splice(0, MAX_BATCH)
  if (events.length === 0) return
  await api('POST', '/v1/telemetry/events', { body: { events } }).catch(() => undefined)
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => void flush())
  // Spec §55 "app crash rate": uncaught errors are counted, never their content.
  window.addEventListener('error', () => track('app.error', { props: { kind: 'error' } }))
  window.addEventListener('unhandledrejection', () => track('app.error', { props: { kind: 'unhandled_rejection' } }))
}
