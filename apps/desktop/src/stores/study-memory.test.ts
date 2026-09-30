import type { Hypothesis, TurnEvent } from '@lens/schemas'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const streamTurn = vi.hoisted(() => vi.fn())
vi.mock('../lib/turn-stream', () => ({ streamTurn }))

const { useCompanionStore } = await import('./companion')
const { useSessionStore } = await import('./session')
const { useStudyMemoryStore } = await import('./study-memory')

const now = new Date().toISOString()
const hypothesis: Hypothesis = {
  id: '00000000-0000-4000-8000-0000000000h1',
  sessionId: null,
  videoId: null,
  videoTitle: 'Auth lecture',
  timestampMs: 150_000,
  statement: 'Segurança de agentes é mais autorização que alinhamento.',
  status: 'open',
  confidence: null,
  createdAt: now,
  updatedAt: now,
}
const answer = {
  id: '00000000-0000-4000-8000-0000000000m2',
  sessionId: '00000000-0000-4000-8000-0000000000s1',
  threadId: null,
  role: 'assistant' as const,
  text: 'Faz sentido.',
  videoTimestampMs: 150_000,
  inputMode: 'text' as const,
  mode: 'direct' as const,
  status: 'complete' as const,
  replyToId: null,
  metadata: {},
  createdAt: now,
}

beforeEach(() => {
  useStudyMemoryStore.getState().clear()
  useCompanionStore.getState().reset()
  useSessionStore.setState({ session: { id: answer.sessionId, videoId: 'v', activeThreadId: null } as never })
})

describe('memory events from a turn (spec §15, §16, §40)', () => {
  it('updates the study lists and acknowledges quietly under the answer', async () => {
    const events: TurnEvent[] = [
      { type: 'answer.done', message: answer },
      { type: 'hypothesis.saved', hypothesis, change: 'created' },
      {
        type: 'question.saved',
        change: 'opened',
        question: { id: '00000000-0000-4000-8000-0000000000q1', sessionId: null, videoId: null, videoTitle: null, timestampMs: null, question: 'Onde aplicar a política?', status: 'open', resolution: null, createdAt: now, resolvedAt: null, reopensId: null },
      },
      {
        type: 'memory.saved',
        merged: true,
        memory: { id: '00000000-0000-4000-8000-0000000000e1', scope: 'global', scopeId: null, memoryType: 'explanation_preference', content: 'Prefere exemplos de cyber.', importance: 0.8, sourceVideoId: null, sourceTimestampMs: null, origin: 'user_statement', createdAt: now },
      },
    ]
    streamTurn.mockImplementation(async (_session: string, _body: unknown, onEvent: (event: TurnEvent) => void) => {
      onEvent({ type: 'turn.started', userMessage: { ...answer, id: '00000000-0000-4000-8000-0000000000m1', role: 'user', text: 'acho que é autorização' }, mode: 'direct', deictic: false })
      for (const event of events) onEvent(event)
    })
    await useCompanionStore.getState().send('acho que é autorização')

    const memory = useStudyMemoryStore.getState()
    expect(memory.hypotheses.map((h) => h.statement)).toEqual([hypothesis.statement])
    expect(memory.openQuestions).toHaveLength(1)
    expect(memory.memories).toHaveLength(1)
    // Merged memories are not announced again; new ones are, under the answer.
    expect(memory.notices.map((n) => [n.messageId, n.text])).toEqual([
      [answer.id, `Hipótese registrada: “${hypothesis.statement}”`],
      [answer.id, 'Pergunta aberta guardada: “Onde aplicar a política?”'],
    ])
  })

  it('removes resolved questions from the open list', () => {
    const store = useStudyMemoryStore.getState()
    const question = { id: 'q', sessionId: null, videoId: null, videoTitle: null, timestampMs: null, question: 'x?', status: 'open' as const, resolution: null, createdAt: now, resolvedAt: null, reopensId: null }
    store.upsertOpenQuestion(question)
    store.upsertOpenQuestion({ ...question, status: 'resolved' })
    expect(useStudyMemoryStore.getState().openQuestions).toEqual([])
  })
})
