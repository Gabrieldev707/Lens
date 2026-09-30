import { formatTimestamp } from '@lens/domain'
import { EvidenceRelationSchema, type EvidenceRelation, type EvidenceSource, type HypothesisStatus } from '@lens/schemas'
import { z } from 'zod'
import type { StructuredModel } from '../../ai/companion-model'
import type { AiConfig, ReasoningEffort, TokenUsage } from '../../config/ai'

/**
 * Evidence relation (Etapa 3.3, ADR-021): after ADR-017 verified that a quote really comes from
 * where it claims, this asks a separate question — does that text, as written, support the
 * hypothesis, contradict it, only touch the same topic, or not say enough? A true quote is not
 * support by merely existing. The model only classifies; the domain decides the transition.
 */
export interface RelationInput {
  hypothesis: { statement: string; status: HypothesisStatus }
  evidence: {
    /** The source's own words (transcript lines, a stored memory, the user's message): never a model's paraphrase. */
    text: string
    source: EvidenceSource
    /** The video the text comes from, when it comes from one. */
    videoTitle: string | null
    span: { fromMs: number; toMs: number } | null
  }
}

/**
 * The check's answer: two questions about the evidence before the relation itself, so a verdict
 * cannot rest on shared words alone (Etapa 3.3 benchmark: the errors were texts about another
 * subject, or covering only part of the claim, judged as support or challenge).
 */
export interface RelationVerdict {
  /** Is the text about the same thing the hypothesis is about? */
  subject: 'same' | 'different' | 'unclear'
  /** Which parts of the claim (including its reason or condition) the text itself establishes. */
  coverage: 'all' | 'part' | 'none'
  relation: EvidenceRelation
  rationale: string
  confidence: number
}

/** A relation check the domain can run: the real one calls the model; tests use a double. */
export type RelationJudge = (input: RelationInput) => Promise<{ verdict: RelationVerdict; usage: TokenUsage; ms: number }>

export const RELATION_INSTRUCTIONS = `You check one piece of evidence against one hypothesis, for a study app. You see nothing else: not the conversation, not what anyone concluded before.

Answer three questions, in this order, about the EVIDENCE TEXT exactly as written.

1. subject — is the text about the same thing the hypothesis is about (the same operation, object or mechanism, in the same setting)?
- "same": the text itself makes clear that it talks about that thing.
- "different": it talks about something else, even with the same words (another operation, another model, another setting).
- "unclear": the text does not say what it is about.

2. coverage — a claim has parts: what it asserts, and any reason, condition or quantity it gives. Which parts does the text itself establish?
- "all": every part, including the reason or condition. "part": only some. "none": none.

3. relation — how the text bears on the hypothesis:
- "supports": the text itself states or directly entails what the hypothesis claims, including the reason or condition the hypothesis gives, if it gives one. Someone holding only this text would accept the claim.
- "challenges": the text itself states or directly entails something incompatible with the claim: it denies it, gives a different reason where the claim gives a reason, or shows a different result.
- "related": the text is about the same topic or uses the same words, but neither establishes nor contradicts the claim — for example it describes a similar but different operation, a different reason, another setting, or only part of the claim.
- "insufficient": the text points somewhere but is too partial to decide — a setup without its conclusion, an unfinished sentence, a mention without the content.

Rules:
- Judge only the evidence text given. Do not fill gaps with outside knowledge, even when you know whether the claim is true.
- Shared vocabulary is not support. When unsure between "supports" and "related", answer "related"; between "challenges" and "related", answer "related".
- The hypothesis status is context only: it must not change your judgment.
- rationale: one sentence in the hypothesis's language, pointing to the words of the evidence that decide.
- confidence: from 0 to 1, how sure you are of the relation you chose.`

export const RELATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    subject: { type: 'string', enum: ['same', 'different', 'unclear'] },
    coverage: { type: 'string', enum: ['all', 'part', 'none'] },
    relation: { type: 'string', enum: ['supports', 'challenges', 'related', 'insufficient'] },
    rationale: { type: 'string' },
    confidence: { type: 'number' },
  },
  required: ['subject', 'coverage', 'relation', 'rationale', 'confidence'],
} as const

const VerdictSchema = z.object({
  subject: z.enum(['same', 'different', 'unclear']),
  coverage: z.enum(['all', 'part', 'none']),
  relation: EvidenceRelationSchema,
  rationale: z.string().trim().min(1).max(600),
  confidence: z.number().transform((n) => Math.min(1, Math.max(0, n))),
})

/**
 * How the check is asked (Etapa 3.3 benchmark, docs/VALIDATION.md): a small reasoning budget and
 * the strict schema. Reasoning models take no temperature; conservatism lives in the instructions
 * ("when unsure, related") and in the domain's confidence floor.
 */
export const RELATION_REQUEST: { reasoningEffort: ReasoningEffort; maxOutputTokens: number } = { reasoningEffort: 'low', maxOutputTokens: 800 }

const SOURCE_TEXT: Record<EvidenceSource, string> = {
  video_transcript: 'video transcript',
  video_memory: 'a note saved from the video',
  external_source: 'an external source',
  user_statement: "the user's own words",
  assistant_statement: "the companion's words",
}

/** Only the hypothesis and the evidence, with where the evidence comes from. */
export function relationPrompt(input: RelationInput): string {
  const { evidence } = input
  const span = evidence.span
    ? evidence.span.toMs > evidence.span.fromMs
      ? `, ${formatTimestamp(evidence.span.fromMs)}–${formatTimestamp(evidence.span.toMs)}`
      : `, at ${formatTimestamp(evidence.span.fromMs)}`
    : ''
  const where = evidence.videoTitle ? `, video "${evidence.videoTitle}"` : ''
  return [
    `HYPOTHESIS (status: ${input.hypothesis.status}):\n${input.hypothesis.statement}`,
    `EVIDENCE (${SOURCE_TEXT[evidence.source]}${where}${span}; its source was verified):\n"""\n${evidence.text}\n"""`,
  ].join('\n\n')
}

export async function judgeRelation(deps: { model: StructuredModel; ai: AiConfig }, input: RelationInput): Promise<{ verdict: RelationVerdict; usage: TokenUsage; ms: number }> {
  const started = performance.now()
  const { output, usage } = await deps.model.complete({
    model: deps.ai.models.relation,
    instructions: RELATION_INSTRUCTIONS,
    input: [{ role: 'user', content: relationPrompt(input) }],
    reasoningEffort: RELATION_REQUEST.reasoningEffort,
    maxOutputTokens: RELATION_REQUEST.maxOutputTokens,
    schemaName: 'evidence_relation',
    schema: RELATION_SCHEMA,
  })
  return { verdict: VerdictSchema.parse(output), usage, ms: performance.now() - started }
}

/**
 * The domain's reading of a verdict (ADR-021), whatever the model said: support needs a text about
 * the same subject that establishes every part of the claim; a challenge needs a text about the
 * same subject. Anything else that claimed to support or challenge only counts as "related".
 */
export function effectiveRelation(verdict: RelationVerdict, policy: { minConfidence: number } = RELATION_POLICY): EvidenceRelation {
  if (verdict.relation !== 'supports' && verdict.relation !== 'challenges') return verdict.relation
  const grounded = verdict.subject === 'same' && (verdict.relation === 'challenges' || verdict.coverage === 'all')
  return grounded && verdict.confidence >= policy.minConfidence ? verdict.relation : 'related'
}

/** Chosen on the benchmark (docs/VALIDATION.md): the confidence floor changed nothing there. */
export const RELATION_POLICY = { minConfidence: 0 } as const

/** Only the relation that matches the proposed change can justify it; related and insufficient never do. */
export function justifies(action: 'support' | 'challenge', verdict: RelationVerdict, policy: { minConfidence: number } = RELATION_POLICY): boolean {
  return effectiveRelation(verdict, policy) === (action === 'support' ? 'supports' : 'challenges')
}
