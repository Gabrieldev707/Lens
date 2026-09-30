import type { FastifyReply } from 'fastify'

export interface SseStream {
  send<T extends { type: string }>(event: T): void
  close(): void
  readonly closed: boolean
}

/**
 * Takes over the response as `text/event-stream` (ADR-004). Headers already set on the
 * reply (CORS) are preserved. Writes after the client left are ignored.
 */
export function openSse(reply: FastifyReply): SseStream {
  reply.hijack()
  const raw = reply.raw
  const headers: Record<string, string | number | string[]> = {}
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (value !== undefined) headers[name] = value
  }
  raw.writeHead(200, {
    ...headers,
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  let closed = false
  raw.on('close', () => {
    closed = true
  })
  return {
    send<T extends { type: string }>(event: T) {
      if (closed || raw.writableEnded) return
      raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    },
    close() {
      if (!raw.writableEnded) raw.end()
      closed = true
    },
    get closed() {
      return closed
    },
  }
}
