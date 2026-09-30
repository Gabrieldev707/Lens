import { describe, expect, it } from 'vitest'
import { passages } from './apply-reflection'
import { quotedLines } from './evidence'
import { effectiveRelation, justifies, relationPrompt, RELATION_INSTRUCTIONS, RELATION_SCHEMA } from './relation'

const verdict = (
  relation: 'supports' | 'challenges' | 'related' | 'insufficient',
  confidence = 0.9,
  subject: 'same' | 'different' | 'unclear' = 'same',
  coverage: 'all' | 'part' | 'none' = 'all',
) => ({ subject, coverage, relation, rationale: 'r', confidence })

describe('the domain decides the transition (ADR-021)', () => {
  it('lets only the matching relation justify a change', () => {
    expect(justifies('support', verdict('supports'))).toBe(true)
    expect(justifies('challenge', verdict('challenges'))).toBe(true)
    for (const relation of ['related', 'insufficient'] as const) {
      expect(justifies('support', verdict(relation))).toBe(false)
      expect(justifies('challenge', verdict(relation))).toBe(false)
    }
    // A contradicting text never becomes support, nor the reverse.
    expect(justifies('support', verdict('challenges'))).toBe(false)
    expect(justifies('challenge', verdict('supports'))).toBe(false)
  })

  it('counts support only for a text about the same subject that establishes every part of the claim', () => {
    expect(effectiveRelation(verdict('supports', 0.9, 'different'))).toBe('related')
    expect(effectiveRelation(verdict('supports', 0.9, 'unclear'))).toBe('related')
    expect(effectiveRelation(verdict('supports', 0.9, 'same', 'part'))).toBe('related')
    expect(justifies('support', verdict('supports', 0.9, 'same', 'part'))).toBe(false)
    // A challenge needs the same subject; contradicting one part is enough.
    expect(effectiveRelation(verdict('challenges', 0.9, 'same', 'part'))).toBe('challenges')
    expect(effectiveRelation(verdict('challenges', 0.9, 'different'))).toBe('related')
    expect(effectiveRelation(verdict('insufficient', 0.9, 'different'))).toBe('insufficient')
  })

  it('keeps a verdict below the confidence floor from changing anything', () => {
    expect(justifies('support', verdict('supports', 0.6), { minConfidence: 0.7 })).toBe(false)
    expect(justifies('support', verdict('supports', 0.7), { minConfidence: 0.7 })).toBe(true)
  })
})

describe('what the relation check sees', () => {
  it('gets the hypothesis, its status and the evidence with its source, and nothing else', () => {
    const prompt = relationPrompt({
      hypothesis: { statement: 'A média da loss em vários batches reduz o ruído.', status: 'open' },
      evidence: { text: '[40:10] it averages up the loss over multiple batches', source: 'video_transcript', videoTitle: "Let's build GPT", span: { fromMs: 2_410_000, toMs: 2_422_000 } },
    })
    expect(prompt).toBe(
      'HYPOTHESIS (status: open):\nA média da loss em vários batches reduz o ruído.\n\n' +
        'EVIDENCE (video transcript, video "Let\'s build GPT", 40:10–40:22; its source was verified):\n"""\n[40:10] it averages up the loss over multiple batches\n"""',
    )
  })

  it('asks for a strict verdict and says shared words are not support', () => {
    expect(RELATION_SCHEMA.required).toEqual(['subject', 'coverage', 'relation', 'rationale', 'confidence'])
    expect(RELATION_SCHEMA.properties.relation.enum).toEqual(['supports', 'challenges', 'related', 'insufficient'])
    expect(RELATION_INSTRUCTIONS).toContain('Shared vocabulary is not support')
    expect(RELATION_INSTRUCTIONS).toContain('Judge only the evidence text given')
  })
})

describe('evidence as the check reads it', () => {
  const line = (ref: string, quote: string, videoId = 'v-mm') => ({ source: 'video_transcript' as const, ref, quote, independent: true, videoId })

  // Etapa 3.3 validation: the reflection quoted one sentence of the makemore lecture as two lines.
  it('reads lines of the same video cited next to each other as one passage', () => {
    const groups = passages([
      line('1:45:15', 'and here we are achieving the roughly the same result, but with gradient-based optimization.'),
      line('1:45:13', 'But before we achieved it by counting,'),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]?.evidence).toMatchObject({
      ref: '1:45:13–1:45:15',
      quote: 'But before we achieved it by counting, and here we are achieving the roughly the same result, but with gradient-based optimization.',
    })
    expect(groups[0]?.parts).toHaveLength(2)
  })

  it('keeps apart lines of different videos, lines far apart, and other sources', () => {
    const groups = passages([
      line('1:45:13', 'But before we achieved it by counting,'),
      line('1:45:15', 'roughly the same result', 'v-gpt'),
      line('1:47:00', 'none of this will fundamentally change'),
      { source: 'user_statement' as const, ref: null, quote: 'acho que não', independent: true },
    ])
    expect(groups.map((g) => g.parts.length)).toEqual([1, 1, 1, 1])
  })
})

describe('the lines a quote came from', () => {
  // Real lines of the Karpathy lecture around 40:10.
  const lines = [
    { startMs: 2_398_640, text: 'and so what I want to do usually' },
    { startMs: 2_401_839, text: 'uh I have an estimate loss function' },
    { startMs: 2_404_359, text: 'and the estimate loss basically then um goes up here' },
    { startMs: 2_410_359, text: 'it averages up the loss over multiple batches' },
    { startMs: 2_413_680, text: "so in particular we're going to iterate eval iter times" },
    { startMs: 2_421_000, text: 'and so this will be a lot less noisy' },
  ]

  it('takes the shortest run of lines that holds the quote, not the model paraphrase', () => {
    expect(quotedLines('it averages up the loss over multiple batches', lines, 2_410_000).map((l) => l.startMs)).toEqual([2_410_359])
    expect(quotedLines('averages up the loss over multiple batches so this will be a lot less noisy', lines, 2_410_000).map((l) => l.startMs)).toEqual([
      2_410_359, 2_413_680, 2_421_000,
    ])
    expect(quotedLines('attention weights are normalized by softmax', lines, 2_410_000)).toEqual([])
  })

  it('prefers the occurrence closest to the cited moment when the words repeat', () => {
    const repeated = [0, 4_000, 8_000, 12_000].map((startMs) => ({ startMs, text: 'Authorization decides access using roles and permissions' }))
    expect(quotedLines('Authorization decides access using roles and permissions', repeated, 8_500).map((l) => l.startMs)).toEqual([8_000])
  })
})
