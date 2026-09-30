import { z } from 'zod'
import { IdSchema, IsoDateSchema, TimestampMsSchema } from './common'
import { HypothesisSchema } from './memory'
import { MarkerTypeSchema, MessageSchema, StudySessionSchema, ThreadSchema } from './sessions'
import { TranscriptSegmentSchema, VideoSchema } from './videos'

/** Spec §30 TimelineMarker. */
export const TimelineMarkerSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema,
  videoId: IdSchema,
  timestampMs: TimestampMsSchema,
  type: MarkerTypeSchema,
  title: z.string(),
  content: z.string().nullable(),
  createdBy: z.enum(['user', 'assistant']),
  createdAt: IsoDateSchema,
})
export type TimelineMarker = z.infer<typeof TimelineMarkerSchema>

export const CreateMarkerRequestSchema = z.object({
  timestampMs: TimestampMsSchema,
  type: MarkerTypeSchema,
  /** Omitted → derived from what was said at that moment (or the last exchange for insights). */
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().trim().max(4000).optional(),
})
export type CreateMarkerRequest = z.infer<typeof CreateMarkerRequestSchema>

export const UpdateMarkerRequestSchema = z.object({
  type: MarkerTypeSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().trim().max(4000).nullable().optional(),
})
export type UpdateMarkerRequest = z.infer<typeof UpdateMarkerRequestSchema>

/**
 * Everything needed to reconstruct the mental state on return (spec §12.2, §28) in a
 * single request: position, thread, last question, the transcript around the position.
 */
export const ResumeBundleSchema = z.object({
  session: StudySessionSchema,
  video: VideoSchema,
  thread: ThreadSchema.nullable(),
  lastUserMessage: MessageSchema.nullable(),
  /** Latest hypothesis the user was working on in this session (spec §28). */
  hypothesis: HypothesisSchema.nullable(),
  localTranscript: z.array(TranscriptSegmentSchema),
  markerCount: z.number().int(),
  /** Where "Start from earlier" goes: chapter start when close, otherwise two minutes back. */
  earlierStartMs: TimestampMsSchema,
})
export type ResumeBundle = z.infer<typeof ResumeBundleSchema>

/** A concept the video itself establishes, with the moment whose words were checked. */
export const SessionSummaryFactSchema = z.object({
  text: z.string(),
  sourceMs: TimestampMsSchema.nullable(),
})
export type SessionSummaryFact = z.infer<typeof SessionSummaryFactSchema>

/**
 * Spec §24 smart session ending, in separate sections (Etapa 3.1): what the video says, the
 * user's own ideas, and the user's hypotheses by their recorded status. Video facts are
 * checked against the transcript; hypotheses come from the database, never from the model.
 */
export const SessionSummaryContentSchema = z.object({
  videoFacts: z.array(SessionSummaryFactSchema),
  insights: z.array(z.string()),
  uncertainPoints: z.array(z.string()),
  openQuestions: z.array(z.string()),
  hypotheses: z.object({
    open: z.array(z.string()),
    supported: z.array(z.string()),
    challenged: z.array(z.string()),
    revised: z.array(z.string()),
  }),
  reviewNext: z.array(z.string()),
  nextStep: z.string(),
})
export type SessionSummaryContent = z.infer<typeof SessionSummaryContentSchema>

export const SessionSummarySchema = z.object({
  id: IdSchema,
  sessionId: IdSchema,
  content: SessionSummaryContentSchema,
  createdAt: IsoDateSchema,
})
export type SessionSummary = z.infer<typeof SessionSummarySchema>

export const MemoryScopeSchema = z.enum(['session', 'video', 'global'])
export type MemoryScope = z.infer<typeof MemoryScopeSchema>

export const MemorySchema = z.object({
  id: IdSchema,
  scope: MemoryScopeSchema,
  scopeId: IdSchema.nullable(),
  memoryType: z.string(),
  content: z.string(),
  importance: z.number(),
  sourceVideoId: IdSchema.nullable(),
  /** The study session it came from, when known (provenance, Etapa 3.2). */
  sourceSessionId: IdSchema.nullable().optional(),
  sourceTimestampMs: TimestampMsSchema.nullable(),
  /** Where the content came from (ADR-017); only video-derived memories are evidence. */
  origin: z.enum(['video_transcript', 'video_memory', 'external_source', 'user_statement', 'assistant_statement']).default('assistant_statement'),
  createdAt: IsoDateSchema,
})
export type Memory = z.infer<typeof MemorySchema>
