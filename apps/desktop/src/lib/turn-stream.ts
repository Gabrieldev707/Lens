import { TurnEventSchema, type TurnEvent, type TurnRequest } from '@lens/schemas'
import { apiFetch } from './api'

/**
 * Parses one `text/event-stream` chunk sequence into events. Exported for tests: SSE
 * frames can be split across network chunks at any byte.
 */
export class SseParser {
  private buffer = ''

  push(chunk: string): TurnEvent[] {
    this.buffer += chunk.replace(/\r\n/g, '\n')
    const events: TurnEvent[] = []
    let boundary = this.buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const block = this.buffer.slice(0, boundary)
      this.buffer = this.buffer.slice(boundary + 2)
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
      if (data) {
        const parsed = TurnEventSchema.safeParse(JSON.parse(data))
        if (parsed.success) events.push(parsed.data)
        else console.warn('ignoring unexpected turn event', parsed.error.issues)
      }
      boundary = this.buffer.indexOf('\n\n')
    }
    return events
  }
}

/** Sends a companion turn and delivers its events as they stream (ADR-004). */
export async function streamTurn(
  sessionId: string,
  request: TurnRequest,
  onEvent: (event: TurnEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await apiFetch(`/v1/sessions/${sessionId}/turns`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(request),
    signal,
  })
  if (!response.body) throw new Error('streaming not supported by this webview')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const parser = new SseParser()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    for (const event of parser.push(value)) onEvent(event)
  }
}
