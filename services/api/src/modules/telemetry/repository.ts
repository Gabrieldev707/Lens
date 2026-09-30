import type { EventCount, MetricSummary, TelemetryEvent } from '@lens/schemas'
import type { Queryable } from '../../db/pool'

export async function recordEvents(db: Queryable, userId: string, events: readonly TelemetryEvent[]): Promise<void> {
  if (events.length === 0) return
  await db.query(
    `INSERT INTO telemetry_events (user_id, name, session_id, video_id, duration_ms, props)
     SELECT $1, e.name, e.session_id, e.video_id, e.duration_ms, coalesce(e.props, '{}'::jsonb)
     FROM jsonb_to_recordset($2::jsonb) AS e(name text, session_id uuid, video_id uuid, duration_ms double precision, props jsonb)`,
    [
      userId,
      JSON.stringify(
        events.map((event) => ({
          name: event.name,
          session_id: event.sessionId ?? null,
          video_id: event.videoId ?? null,
          duration_ms: event.durationMs ?? null,
          props: event.props ?? {},
        })),
      ),
    ],
  )
}

/** p50/p95 per timing metric (spec §55: vector query p50/p95, TTFT, full turn latency...). */
export async function summarizeTimings(db: Queryable, userId: string, sinceDays: number): Promise<MetricSummary[]> {
  const { rows } = await db.query<{ name: string; count: number; p50: number | null; p95: number | null }>(
    `SELECT name,
            count(*)::int AS count,
            percentile_cont(0.5)  WITHIN GROUP (ORDER BY duration_ms) AS p50,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95
     FROM telemetry_events
     WHERE user_id = $1 AND duration_ms IS NOT NULL AND created_at > now() - make_interval(days => $2)
     GROUP BY name
     ORDER BY name`,
    [userId, sinceDays],
  )
  return rows
}

/**
 * Counts of events that are not timings (spec §55: transcription failure rate, resume
 * success, app crash rate), split by a `choice`/`kind` prop when there is one.
 */
export async function countEvents(db: Queryable, userId: string, sinceDays: number): Promise<EventCount[]> {
  const { rows } = await db.query<EventCount>(
    `SELECT name, coalesce(props->>'choice', props->>'kind') AS variant, count(*)::int AS count
     FROM telemetry_events
     WHERE user_id = $1 AND duration_ms IS NULL AND created_at > now() - make_interval(days => $2)
     GROUP BY name, variant
     ORDER BY name, variant NULLS FIRST`,
    [userId, sinceDays],
  )
  return rows
}
