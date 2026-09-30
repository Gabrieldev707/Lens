import { ApiErrorSchema, type ErrorCode } from '@lens/schemas'
import type { z } from 'zod'

export const API_BASE_URL: string = import.meta.env.VITE_LENS_API_URL ?? 'http://127.0.0.1:4010'

/** Required by the API on every /v1 call (ADR-007). Not a secret. */
const CLIENT_HEADERS = { 'x-lens-client': 'desktop' } as const

export type ClientErrorCode = ErrorCode | 'network' | 'invalid_response'

export class ApiRequestError extends Error {
  readonly code: ClientErrorCode
  readonly status: number
  readonly retryable: boolean
  readonly details: unknown

  constructor(code: ClientErrorCode, message: string, status: number, retryable: boolean, details?: unknown) {
    super(message)
    this.name = 'ApiRequestError'
    this.code = code
    this.status = status
    this.retryable = retryable
    this.details = details
  }
}

interface RequestOptions<S extends z.ZodType | undefined> {
  body?: unknown
  schema?: S
  signal?: AbortSignal
  headers?: Record<string, string>
}

type Result<S> = S extends z.ZodType ? z.infer<S> : unknown

/** Whether the local API answered the last request (feeds the offline banner, §64/§65). */
const reachability = new Set<(reachable: boolean) => void>()
export function onReachability(listener: (reachable: boolean) => void): () => void {
  reachability.add(listener)
  return () => reachability.delete(listener)
}
function report(reachable: boolean) {
  for (const listener of reachability) listener(reachable)
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: { ...CLIENT_HEADERS, ...(init.headers as Record<string, string> | undefined) },
    })
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    report(false)
    throw new ApiRequestError('network', 'Não foi possível falar com o serviço local do LENS.', 0, true)
  }
  report(true)
  if (!response.ok) throw await toApiError(response)
  return response
}

export async function api<S extends z.ZodType | undefined = undefined>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  options: RequestOptions<S> = {},
): Promise<Result<S>> {
  const response = await apiFetch(path, {
    method,
    signal: options.signal,
    headers: {
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  })
  if (response.status === 204) return undefined as Result<S>
  const json: unknown = await response.json()
  if (!options.schema) return json as Result<S>
  const parsed = options.schema.safeParse(json)
  if (!parsed.success) {
    throw new ApiRequestError('invalid_response', `Resposta inesperada de ${path}`, response.status, false, parsed.error.issues)
  }
  return parsed.data as Result<S>
}

async function toApiError(response: Response): Promise<ApiRequestError> {
  const body: unknown = await response.json().catch(() => null)
  const parsed = ApiErrorSchema.safeParse(body)
  if (parsed.success) {
    const { code, message, retryable, details } = parsed.data.error
    return new ApiRequestError(code, message, response.status, retryable, details)
  }
  return new ApiRequestError('internal', `HTTP ${response.status}`, response.status, response.status >= 500)
}
