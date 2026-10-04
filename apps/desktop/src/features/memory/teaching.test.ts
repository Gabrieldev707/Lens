import type { Hypothesis, OpenQuestion, Quiz } from '@lens/schemas'
import { describe, expect, it } from 'vitest'
import { teachingPrompt, teachingTopics } from './teaching'

describe('LENS teaches from existing study evidence', () => {
  it('does not infer mastery or gaps in an empty study', () => {
    expect(teachingTopics('video', 'session', [], [], [], null)).toEqual({ supported: [], gaps: [] })
  })
  it('prioritizes quiz feedback and preserves the review timestamp', () => {
    const quiz = { sessionId: 'session', questions: [{ id: 'q', prompt: 'Como funciona o batch?', sourceStartMs: 10, attempt: { verdict: 'partial', feedback: { whatWasMissing: 'Distinguir média de soma', revisitMs: 20 } } }], weakness: null } as Quiz
    const question = { id: 'open', videoId: 'video', status: 'open', question: 'O que é loss?', timestampMs: 30 } as OpenQuestion
    const result = teachingTopics('video', 'session', [], [question], [], quiz)
    expect(result.gaps.map((topic) => topic.id)).toEqual(['q', 'open'])
    expect(result.gaps[0]).toMatchObject({ reason: 'Distinguir média de soma', timestampMs: 20 })
  })
  it('does not use another video or session as current learning evidence', () => {
    const hypothesis = { id: 'h', videoId: 'other', status: 'supported', statement: 'Outra ideia' } as Hypothesis
    const quiz = { sessionId: 'other', questions: [{ attempt: { verdict: 'incorrect' } }] } as Quiz
    expect(teachingTopics('video', 'session', [hypothesis], [], [], quiz)).toEqual({ supported: [], gaps: [] })
  })
  it('labels support honestly and asks for grounding rather than treating a belief as fact', () => {
    const hypothesis = { id: 'h', videoId: 'video', status: 'supported', statement: 'Uma hipótese', timestampMs: 5 } as Hypothesis
    const result = teachingTopics('video', 'session', [hypothesis], [], [], null)
    expect(result.supported[0]?.reason).toBe('Hipótese com apoio registrado')
    const topic = result.supported[0]
    if (!topic) throw new Error('expected supported topic')
    expect(teachingPrompt(topic, 'diagram')).toContain('Não trate a hipótese como verdade')
  })
})
