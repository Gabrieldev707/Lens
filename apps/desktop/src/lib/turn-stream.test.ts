import { describe, expect, it } from 'vitest'
import { SseParser } from './turn-stream'

const delta = (text: string) =>
  `event: answer.delta\ndata: ${JSON.stringify({ type: 'answer.delta', messageId: '00000000-0000-4000-8000-000000000001', delta: text })}\n\n`

describe('SseParser', () => {
  it('handles events split across arbitrary chunk boundaries', () => {
    const stream = delta('Olá') + delta(', mundo')
    for (let cut = 1; cut < stream.length; cut += 7) {
      const parser = new SseParser()
      const events = [...parser.push(stream.slice(0, cut)), ...parser.push(stream.slice(cut))]
      expect(events.map((e) => (e.type === 'answer.delta' ? e.delta : ''))).toEqual(['Olá', ', mundo'])
    }
  })

  it('accepts CRLF framing and ignores events outside the contract', () => {
    const parser = new SseParser()
    const noise = 'event: x\r\ndata: {"type":"unknown.event"}\r\n\r\n'
    const events = parser.push(noise + delta('ok').replace(/\n/g, '\r\n'))
    expect(events).toHaveLength(1)
  })
})
