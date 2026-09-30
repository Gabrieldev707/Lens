import type { Memory } from '@lens/schemas'
import { describe, expect, it } from 'vitest'
import type { PriorStudyItem } from '../memory/prior-study'
import type { MemoryHit } from '../memory/store'
import type { ChunkHit } from '../retrieval/transcript'
import { evidenceMemories, selectContext, type CrossCandidates } from './selection'

const chunk = (startS: number, endS: number, similarity: number): ChunkHit => ({
  id: `c${startS}`,
  seq: startS,
  startMs: startS * 1000,
  endMs: endS * 1000,
  text: `chunk at ${startS}`,
  similarity,
  watched: true,
})
const memory = (id: string, content: string, similarity: number, origin: Memory['origin'] = 'assistant_statement'): MemoryHit => ({
  id,
  scope: 'video',
  scopeId: null,
  memoryType: 'insight',
  content,
  importance: 0.5,
  sourceVideoId: null,
  sourceTimestampMs: null,
  origin,
  createdAt: '2026-09-28T00:00:00.000Z',
  similarity,
})
const empty = { hypotheses: [], openQuestions: [] }
const window = { fromMs: 2_500_000, toMs: 2_630_000 }

describe('context selection (Etapa 3.1)', () => {
  it('keeps few strong parts of the video and says why it dropped the others', () => {
    const { transcript, trace } = selectContext({
      ...empty,
      window,
      memories: [],
      transcript: [
        chunk(2598, 2630, 0.62), // inside the window: already in context
        chunk(2398, 2436, 0.45),
        chunk(2140, 2182, 0.43),
        chunk(2400, 2440, 0.44), // overlaps the 39:58 part
        chunk(6011, 6053, 0.3), // far below the best
        chunk(900, 940, 0.42),
        chunk(1000, 1040, 0.41), // fourth strong one: over the budget
      ],
    })
    expect(transcript.map((hit) => hit.startMs / 1000)).toEqual([900, 2140, 2398])
    expect(trace.discarded.map((item) => [item.ref, item.reason])).toEqual([
      ['43:18–43:50', 'redundant'],
      ['40:00–40:40', 'redundant'],
      ['16:40–17:20', 'context_budget'],
      ['1:40:11–1:40:53', 'low_score'],
    ])
    expect(trace.retrieved).toBe(7)
  })

  it('prefers one strong memory to several near-identical ones', () => {
    const { memories, trace } = selectContext({
      ...empty,
      window,
      transcript: [],
      memories: [
        memory('m1', 'A máscara causal impede que cada token acesse informações futuras', 0.67),
        memory('m2', 'A máscara causal impede cada token de acessar informações futuras no treino', 0.62),
        memory('m3', 'A loss de um único batch é ruidosa', 0.61),
        memory('m4', 'Preferência por exemplos concretos', 0.52),
        memory('m5', 'Sessão de estudo sobre transformers', 0.38),
      ],
    })
    expect(memories.map((m) => m.id)).toEqual(['m1', 'm3'])
    expect(trace.discarded.map((item) => [item.ref, item.reason])).toEqual([
      ['m2', 'redundant'],
      ['m4', 'low_score'],
      ['m5', 'low_score'],
    ])
  })

  it('offers the reflection only memories that could ever be evidence (ADR-017)', () => {
    const { usable, discarded } = evidenceMemories([
      memory('video', 'information only flows from previous context', 0.7, 'video_transcript'),
      memory('companion', 'a máscara economiza memória', 0.9, 'assistant_statement'),
      memory('user', 'a loss é ruidosa', 0.6, 'user_statement'),
    ])
    expect(usable.map((m) => m.id)).toEqual(['video'])
    expect(discarded).toMatchObject([
      { ref: 'companion', reason: 'provenance_not_useful', origin: 'assistant_statement' },
      { ref: 'user', reason: 'provenance_not_useful', origin: 'user_statement' },
    ])
  })
})

const prior = (id: string, similarity: number, fields: Partial<PriorStudyItem> = {}): PriorStudyItem => ({
  kind: 'memory',
  id,
  scope: 'cross_video',
  label: 'insight',
  text: `memory ${id}`,
  videoId: 'video-a',
  videoTitle: 'Video A',
  sourceId: 'AAA',
  sessionId: 's-a',
  startMs: 60_000,
  endMs: null,
  origin: 'assistant_statement',
  similarity,
  createdAt: '2026-09-28T00:00:00.000Z',
  updatedAt: '2026-09-28T00:00:00.000Z',
  ...fields,
})
const passage = (id: string, similarity: number, startS: number) =>
  prior(id, similarity, { kind: 'passage', label: 'transcript', origin: 'video_transcript', startMs: startS * 1000, endMs: (startS + 40) * 1000, text: `part ${id}` })
const cross = (fields: Partial<CrossCandidates>): CrossCandidates => ({ passages: [], items: [], hypotheses: [], openQuestions: [], ...fields })
const here = { sessionId: 'now', videoId: 'video-b' }

describe('cross-video selection (Etapa 3.2)', () => {
  it('needs a higher bar than the current video and gives way to it when it answers as well', () => {
    const { priorStudy, trace } = selectContext({
      ...empty,
      window,
      here,
      memories: [],
      transcript: [chunk(100, 140, 0.47)],
      cross: cross({ passages: [passage('p1', 0.46, 600), passage('p2', 0.38, 900)], items: [prior('m1', 0.49)] }),
    })
    expect(priorStudy).toEqual([])
    expect(trace.discarded.filter((d) => d.scope === 'cross_video').map((d) => [d.kind, d.reason])).toEqual([
      ['memory', 'low_score'],
      ['transcript', 'current_video_preferred'],
      ['transcript', 'low_score'],
    ])
  })

  it('brings what only the other video has, with its provenance, within a budget of its own', () => {
    const { priorStudy, hypotheses, trace } = selectContext({
      ...empty,
      window,
      here,
      memories: [],
      transcript: [chunk(100, 140, 0.3)],
      cross: cross({
        passages: [passage('p1', 0.63, 600), passage('p2', 0.61, 2000)],
        items: [prior('m1', 0.66, { text: 'a média da loss reduz o ruído' }), prior('m2', 0.57, { text: 'o bigrama só olha o caractere anterior' })],
        hypotheses: [{ id: 'h1', sessionId: 's-a', videoId: 'video-a', videoTitle: 'Video A', timestampMs: 1000, statement: 'hipótese do vídeo A', status: 'open', confidence: null, createdAt: '2026-09-28T00:00:00.000Z', updatedAt: '2026-09-28T00:00:00.000Z', similarity: 0.6 }],
      }),
    })
    // Two items: the strongest memory and the strongest part; one part at most; the rest over budget.
    expect(priorStudy.map((p) => p.id)).toEqual(['m1', 'p1'])
    expect(priorStudy[1]).toMatchObject({ scope: 'cross_video', videoId: 'video-a', videoTitle: 'Video A', startMs: 600_000, endMs: 640_000, origin: 'video_transcript' })
    expect(hypotheses).toEqual([])
    const reasons = trace.discarded.filter((d) => d.scope === 'cross_video').map((d) => [d.kind, d.reason])
    expect(reasons).toEqual([
      ['transcript', 'cross_video_budget'],
      ['hypothesis', 'cross_video_budget'],
      ['memory', 'low_score'],
    ])
    expect(trace.selected.filter((s) => s.scope === 'cross_video').every((s) => (s.tokenEstimate ?? 0) > 0)).toBe(true)
  })

  it('merges near-duplicates from two videos into one item that keeps both sources', () => {
    const { priorStudy, trace } = selectContext({
      ...empty,
      window,
      here,
      memories: [],
      transcript: [],
      cross: cross({
        items: [
          prior('m1', 0.7, { text: 'A máscara causal impede que cada token veja o futuro' }),
          prior('m2', 0.68, { text: 'A máscara causal impede cada token de ver o futuro', videoId: 'video-c', videoTitle: 'Video C', startMs: 5_000 }),
          prior('m1', 0.7, { text: 'A máscara causal impede que cada token veja o futuro' }),
        ],
      }),
    })
    expect(priorStudy).toHaveLength(1)
    expect(priorStudy[0]?.alsoFrom).toEqual([{ videoId: 'video-c', videoTitle: 'Video C', startMs: 5_000 }])
    expect(trace.discarded).toMatchObject([{ ref: 'm2', reason: 'redundant', detail: 'says what m1 says; kept as a second source' }])
  })

  it('drops what repeats a memory of this video', () => {
    const { priorStudy, trace } = selectContext({
      ...empty,
      window,
      here,
      transcript: [],
      memories: [memory('here', 'A loss de um único batch é ruidosa', 0.5)],
      cross: cross({ items: [prior('there', 0.55, { text: 'A loss de um único batch é ruidosa' })] }),
    })
    expect(priorStudy).toEqual([])
    expect(trace.discarded).toMatchObject([{ ref: 'there', reason: 'redundant' }])
  })

  it('widens the net when the user asks about earlier study, still within a budget', () => {
    const input = { ...empty, window, here, memories: [], transcript: [chunk(100, 140, 0.6)], cross: cross({ items: [prior('m1', 0.34), prior('m2', 0.31, { text: 'outra coisa' })] }) }
    expect(selectContext(input).priorStudy).toEqual([])
    expect(selectContext({ ...input, recall: true }).priorStudy.map((p) => p.id)).toEqual(['m1', 'm2'])
  })

  it('keeps one earlier conversation of this video, and only a strong one', () => {
    const { priorStudy } = selectContext({
      ...empty,
      window,
      here,
      memories: [],
      transcript: [],
      earlierThreads: [prior('t1', 0.62, { kind: 'thread', scope: 'video' }), prior('t2', 0.55, { kind: 'thread', scope: 'video' }), prior('t3', 0.4, { kind: 'thread', scope: 'video' })],
    })
    expect(priorStudy.map((p) => p.id)).toEqual(['t1'])
  })
})
