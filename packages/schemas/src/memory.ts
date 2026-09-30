import { z } from 'zod'
import { IdSchema, IsoDateSchema, TimestampMsSchema } from './common'

/** Spec §15: user hypotheses, distinct from notes, evolving across sessions. */
export const HypothesisStatusSchema = z.enum(['open', 'supported', 'challenged', 'revised', 'retired'])
export type HypothesisStatus = z.infer<typeof HypothesisStatusSchema>

export const HypothesisSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema.nullable(),
  videoId: IdSchema.nullable(),
  videoTitle: z.string().nullable(),
  timestampMs: TimestampMsSchema.nullable(),
  statement: z.string(),
  status: HypothesisStatusSchema,
  confidence: z.number().min(0).max(1).nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
})
export type Hypothesis = z.infer<typeof HypothesisSchema>

export const HypothesisEventKindSchema = z.enum(['created', 'supported', 'challenged', 'revised', 'retired', 'reopened'])
export type HypothesisEventKind = z.infer<typeof HypothesisEventKindSchema>

/**
 * Where a piece of evidence comes from (ADR-017). A hypothesis only changes status on
 * evidence from outside the companion's own reasoning; assistant statements never count.
 */
export const EvidenceSourceSchema = z.enum(['video_transcript', 'video_memory', 'external_source', 'user_statement', 'assistant_statement'])
export type EvidenceSource = z.infer<typeof EvidenceSourceSchema>

/**
 * How a piece of evidence bears on a hypothesis (Etapa 3.3, ADR-021), judged only after its
 * provenance was verified (ADR-017). Only "supports" can justify support and only "challenges" can
 * justify a challenge; "related" and "insufficient" never change a hypothesis.
 */
export const EvidenceRelationSchema = z.enum(['supports', 'challenges', 'related', 'insufficient'])
export type EvidenceRelation = z.infer<typeof EvidenceRelationSchema>

export const EvidenceSchema = z.object({
  source: EvidenceSourceSchema,
  /** Transcript timestamp (m:ss) or memory label, when the source has one. */
  ref: z.string().nullable(),
  quote: z.string(),
  /** Checked by the server against the transcript, memories or the user's own words. */
  independent: z.boolean(),
  /**
   * The video whose transcript verified a `video_transcript` quote (Etapa 3.2): a part of
   * another video studied earlier keeps pointing at that video. Absent on older evidence,
   * which always came from the video of its event.
   */
  videoId: IdSchema.optional(),
  /** The logical relation that justified the change (Etapa 3.3); absent on older evidence. */
  relation: EvidenceRelationSchema.optional(),
  relationRationale: z.string().optional(),
})
export type Evidence = z.infer<typeof EvidenceSchema>

export const HypothesisEventSchema = z.object({
  id: IdSchema,
  kind: HypothesisEventKindSchema,
  previousStatement: z.string().nullable(),
  newStatement: z.string().nullable(),
  note: z.string().nullable(),
  videoTitle: z.string().nullable(),
  timestampMs: TimestampMsSchema.nullable(),
  source: z.enum(['reflection', 'user']),
  /** What justified the change (empty for user edits and for creation). */
  evidence: z.array(EvidenceSchema).default([]),
  createdAt: IsoDateSchema,
})
export type HypothesisEvent = z.infer<typeof HypothesisEventSchema>

export const UpdateHypothesisRequestSchema = z.object({
  status: HypothesisStatusSchema.optional(),
  statement: z.string().trim().min(3).max(600).optional(),
  confidence: z.number().min(0).max(1).nullable().optional(),
  note: z.string().trim().max(600).optional(),
})
export type UpdateHypothesisRequest = z.infer<typeof UpdateHypothesisRequestSchema>

/** Spec §16: questions left unresolved, surfaced later only on strong relevance. */
export const OpenQuestionStatusSchema = z.enum(['open', 'resolved', 'dismissed'])
export type OpenQuestionStatus = z.infer<typeof OpenQuestionStatusSchema>

export const OpenQuestionSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema.nullable(),
  videoId: IdSchema.nullable(),
  videoTitle: z.string().nullable(),
  timestampMs: TimestampMsSchema.nullable(),
  question: z.string(),
  status: OpenQuestionStatusSchema,
  resolution: z.string().nullable(),
  createdAt: IsoDateSchema,
  resolvedAt: IsoDateSchema.nullable(),
  /** The settled question the user deliberately brought back (pre-dogfood); that one keeps its resolution. */
  reopensId: IdSchema.nullable(),
})
export type OpenQuestion = z.infer<typeof OpenQuestionSchema>

export const UpdateOpenQuestionRequestSchema = z.object({
  status: OpenQuestionStatusSchema,
  resolution: z.string().trim().max(1_000).nullable().optional(),
})
export type UpdateOpenQuestionRequest = z.infer<typeof UpdateOpenQuestionRequestSchema>

/** An open question the current part of the video seems to touch (spec §16). */
export const RelevantOpenQuestionSchema = z.object({
  question: OpenQuestionSchema.nullable(),
  similarity: z.number().nullable(),
})
export type RelevantOpenQuestion = z.infer<typeof RelevantOpenQuestionSchema>
