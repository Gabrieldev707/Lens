import { z } from 'zod'

export const IdSchema = z.uuid()
export type Id = z.infer<typeof IdSchema>

/** Milliseconds from the start of a video. */
export const TimestampMsSchema = z.number().int().nonnegative()

export const IsoDateSchema = z.iso.datetime({ offset: true })

export const ErrorCodeSchema = z.enum([
  'bad_request',
  'not_found',
  'conflict',
  'unauthorized',
  'forbidden',
  'unsupported_source',
  'transcript_unavailable',
  'upstream_unavailable',
  'ai_not_configured',
  'ai_request_failed',
  'rate_limited',
  'internal',
])
export type ErrorCode = z.infer<typeof ErrorCodeSchema>

export const ApiErrorSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    retryable: z.boolean(),
    details: z.unknown().optional(),
  }),
})
export type ApiError = z.infer<typeof ApiErrorSchema>

export const HealthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  db: z.boolean(),
  pgvector: z.boolean(),
  embeddingDimensions: z.number().int().nullable(),
  ai: z.object({
    configured: z.boolean(),
    companionModel: z.string(),
  }),
  version: z.string(),
})
export type Health = z.infer<typeof HealthSchema>
