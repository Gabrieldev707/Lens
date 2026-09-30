import { z } from 'zod'
import { IdSchema, IsoDateSchema, TimestampMsSchema } from './common'
import { DiagramSpecSchema } from './diagrams'

/** Companion response modes (spec §17.2) plus the drift recap (§27) and explain-back (§23). */
export const COMPANION_MODES = [
  'direct',
  'simple',
  'example',
  'analogy',
  'technical',
  'visual',
  'compare',
  'challenge',
  'debate',
  'quiz',
  'next_step',
  'recap',
  'explain_back',
] as const
export const CompanionModeSchema = z.enum(COMPANION_MODES)
export type CompanionMode = z.infer<typeof CompanionModeSchema>

/** Timeline marker types (spec §30). */
export const MARKER_TYPES = ['question', 'note', 'concept', 'important', 'insight'] as const
export const MarkerTypeSchema = z.enum(MARKER_TYPES)
export type MarkerType = z.infer<typeof MarkerTypeSchema>

/** Spec §12.1 StudySessionState (thread/message/hypothesis ids are resolved via their tables). */
export const StudySessionSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  videoId: IdSchema,
  currentPositionMs: TimestampMsSchema,
  activeThreadId: IdSchema.nullable(),
  currentMode: CompanionModeSchema,
  studyModeEnabled: z.boolean(),
  learningGoal: z.string().nullable(),
  startedAt: IsoDateSchema,
  lastActiveAt: IsoDateSchema,
  completedAt: IsoDateSchema.nullable(),
})
export type StudySession = z.infer<typeof StudySessionSchema>

export const OpenSessionRequestSchema = z.object({
  videoId: IdSchema,
})
export type OpenSessionRequest = z.infer<typeof OpenSessionRequestSchema>

export const UpdatePositionRequestSchema = z.object({
  positionMs: TimestampMsSchema,
  /** Client-side time of the observation; older writes never overwrite newer ones (§64 sync). */
  observedAt: IsoDateSchema.optional(),
})
export type UpdatePositionRequest = z.infer<typeof UpdatePositionRequestSchema>

export const ThreadStatusSchema = z.enum(['active', 'paused', 'resolved'])
export const ThreadSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema,
  title: z.string(),
  summary: z.string(),
  status: ThreadStatusSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
})
export type Thread = z.infer<typeof ThreadSchema>

export const InputModeSchema = z.enum(['text', 'voice'])
export type InputMode = z.infer<typeof InputModeSchema>

export const MessageStatusSchema = z.enum(['complete', 'streaming', 'error', 'cancelled'])
export type MessageStatus = z.infer<typeof MessageStatusSchema>

export const MessageReferenceSchema = z.object({
  type: z.literal('video_timestamp'),
  startMs: TimestampMsSchema,
  /** End of a range reference ("[43:14–43:23]"); absent for a single moment. */
  endMs: TimestampMsSchema.optional(),
})
export type MessageReference = z.infer<typeof MessageReferenceSchema>

/** Structured side effects of a companion answer (spec §39 "actions", §60 narrow tools). */
export const MessageActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('seek'),
    ms: TimestampMsSchema,
    reason: z.string(),
    /** True when the user explicitly asked to go there; otherwise it is a suggestion. */
    auto: z.boolean(),
  }),
  z.object({
    type: z.literal('marker'),
    markerId: IdSchema,
    markerType: MarkerTypeSchema,
    title: z.string(),
    ms: TimestampMsSchema,
  }),
  z.object({
    type: z.literal('diagram'),
    diagram: DiagramSpecSchema,
  }),
  /** Spec §42 step 7: offer to reopen a video studied before, at the right moment. */
  z.object({
    type: z.literal('open_video'),
    videoId: IdSchema,
    sourceId: z.string(),
    title: z.string(),
    ms: TimestampMsSchema.nullable(),
    reason: z.string(),
  }),
])
export type MessageAction = z.infer<typeof MessageActionSchema>

export const SourceScopeSchema = z.enum(['video', 'video_ahead', 'prior_study', 'general_knowledge'])

/**
 * Something from another video's study that the turn's context selection chose (Etapa 3.2).
 * Two different uses (Etapa 3.3): `used` — the answer drew on it (connection_used_in_answer);
 * `usedInReflection` — the post-turn reflection changed it with this study (an open question of
 * another video resolved here, or its hypothesis supported or challenged). Either is shown.
 */
export const StudyConnectionSchema = z.object({
  kind: z.enum(['passage', 'memory', 'hypothesis', 'open_question', 'thread']),
  /** The item itself: chunk, memory, hypothesis, question or thread id. */
  itemId: IdSchema.optional(),
  videoId: IdSchema,
  sourceId: z.string(),
  title: z.string(),
  startMs: TimestampMsSchema.nullable(),
  endMs: TimestampMsSchema.nullable(),
  /** "transcript", the memory type, "hypothesis", "open_question" or "conversation". */
  label: z.string(),
  used: z.boolean(),
  usedInReflection: z.boolean().optional(),
  outcome: z.enum(['question_resolved', 'hypothesis_supported', 'hypothesis_challenged']).optional(),
  /** The open question or hypothesis as written, for the user to recognize it. */
  text: z.string().optional(),
  /** How the question was resolved, in the reflection's words. */
  resolution: z.string().nullable().optional(),
})
export type StudyConnection = z.infer<typeof StudyConnectionSchema>

export const MessageMetadataSchema = z
  .object({
    /** One user-attached image, bounded before it enters the local database or model request. */
    image: z.string().regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/).max(3_000_000).optional(),
    references: z.array(MessageReferenceSchema).optional(),
    actions: z.array(MessageActionSchema).optional(),
    model: z.string().optional(),
    usage: z
      .object({ inputTokens: z.number(), cachedInputTokens: z.number(), outputTokens: z.number(), reasoningTokens: z.number().optional() })
      .optional(),
    costUsd: z.number().nullable().optional(),
    latency: z.object({ retrievalMs: z.number(), ttftMs: z.number().nullable(), totalMs: z.number() }).optional(),
    error: z.object({ code: z.string(), message: z.string() }).optional(),
    connections: z.array(StudyConnectionSchema).optional(),
  })
  .loose()
export type MessageMetadata = z.infer<typeof MessageMetadataSchema>

export const MessageSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema,
  threadId: IdSchema.nullable(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  videoTimestampMs: TimestampMsSchema.nullable(),
  inputMode: InputModeSchema,
  mode: CompanionModeSchema.nullable(),
  status: MessageStatusSchema,
  replyToId: IdSchema.nullable(),
  metadata: MessageMetadataSchema,
  createdAt: IsoDateSchema,
})
export type Message = z.infer<typeof MessageSchema>
