import type { ErrorCode } from '@lens/schemas'
import type { z } from 'zod'

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  bad_request: 400,
  not_found: 404,
  conflict: 409,
  unauthorized: 401,
  forbidden: 403,
  unsupported_source: 422,
  transcript_unavailable: 422,
  upstream_unavailable: 502,
  ai_not_configured: 503,
  ai_request_failed: 502,
  rate_limited: 429,
  internal: 500,
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set(['upstream_unavailable', 'ai_request_failed', 'rate_limited', 'internal'])

/** The single error type the API throws on purpose. Serialized as `ApiError`. */
export class AppError extends Error {
  readonly code: ErrorCode
  readonly statusCode: number
  readonly retryable: boolean
  readonly details: unknown

  constructor(code: ErrorCode, message: string, options: { details?: unknown; retryable?: boolean; cause?: unknown } = {}) {
    super(message, { cause: options.cause })
    this.name = 'AppError'
    this.code = code
    this.statusCode = STATUS_BY_CODE[code]
    this.retryable = options.retryable ?? RETRYABLE.has(code)
    this.details = options.details
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    }
  }
}

export function notFound(what: string): AppError {
  return new AppError('not_found', `${what} not found`)
}

/** Validates untrusted input against a zod schema, throwing a 400 `AppError` on failure. */
export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new AppError('bad_request', 'Invalid request', {
      details: result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    })
  }
  return result.data
}
