import { z } from 'zod'
import { IdSchema } from './common'

/**
 * Event names follow the spec §59 dotted style, e.g. `companion.first_token`,
 * `voice.transcript_final`, `session.resumed`.
 */
export const TelemetryEventNameSchema = z.string().regex(/^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/)

export const TelemetryEventSchema = z.object({
  name: TelemetryEventNameSchema,
  sessionId: IdSchema.optional(),
  videoId: IdSchema.optional(),
  /** Latency or duration being measured, when the event is a timing. */
  durationMs: z.number().nonnegative().max(3_600_000).optional(),
  props: z.record(z.string(), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).optional(),
})
export type TelemetryEvent = z.infer<typeof TelemetryEventSchema>

export const TelemetryBatchSchema = z.object({
  events: z.array(TelemetryEventSchema).min(1).max(100),
})
export type TelemetryBatch = z.infer<typeof TelemetryBatchSchema>

export const MetricSummarySchema = z.object({
  name: z.string(),
  count: z.number().int(),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
})
export type MetricSummary = z.infer<typeof MetricSummarySchema>

export const EventCountSchema = z.object({
  name: z.string(),
  /** The event's `choice` or `kind` prop, when it has one. */
  variant: z.string().nullable(),
  count: z.number().int(),
})
export type EventCount = z.infer<typeof EventCountSchema>

export const TelemetrySummarySchema = z.object({
  sinceDays: z.number().int(),
  metrics: z.array(MetricSummarySchema),
  counts: z.array(EventCountSchema),
})
export type TelemetrySummary = z.infer<typeof TelemetrySummarySchema>
