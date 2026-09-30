import { z } from 'zod'
import { ErrorCodeSchema, IdSchema, TimestampMsSchema } from './common'
import { HypothesisSchema, OpenQuestionSchema } from './memory'
import { CompanionModeSchema, InputModeSchema, MessageActionSchema, MessageSchema, StudyConnectionSchema, ThreadSchema } from './sessions'
import { MemorySchema } from './study'

export const TurnRequestSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  image: MessageSchema.shape.metadata.shape.image,
  inputMode: InputModeSchema.default('text'),
  /** Frozen video position when the user asked (spec §6.3). */
  positionMs: TimestampMsSchema,
  /** Explicit mode from the UI (action bar); otherwise detected from the text. */
  mode: CompanionModeSchema.optional(),
  /** Retry a failed answer without duplicating the user message (spec §65). */
  retryOfMessageId: IdSchema.optional(),
})
export type TurnRequest = z.input<typeof TurnRequestSchema>

/**
 * Server-sent events of one companion turn (ADR-004). The answer streams first; slower
 * work (reflection: thread, hypotheses, memory) arrives afterwards (ADR-005).
 */
export const TurnEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('turn.started'),
    userMessage: MessageSchema,
    mode: CompanionModeSchema,
    deictic: z.boolean(),
  }),
  z.object({
    type: z.literal('context.ready'),
    retrievalMs: z.number(),
    window: z.object({ fromMs: TimestampMsSchema, toMs: TimestampMsSchema }),
    related: z.array(z.object({ startMs: TimestampMsSchema, endMs: TimestampMsSchema, watched: z.boolean() })),
    chapter: z.string().nullable(),
  }),
  z.object({ type: z.literal('answer.delta'), messageId: IdSchema, delta: z.string() }),
  z.object({ type: z.literal('action'), messageId: IdSchema, action: MessageActionSchema }),
  z.object({ type: z.literal('answer.done'), message: MessageSchema }),
  z.object({ type: z.literal('thread.updated'), thread: ThreadSchema }),
  /** The post-turn reflection failed: the thread summary lags until the next one (Etapa 2). */
  z.object({ type: z.literal('thread.stale') }),
  // Spec §59 events, emitted by the post-turn reflection (only when something changed).
  z.object({
    type: z.literal('hypothesis.saved'),
    hypothesis: HypothesisSchema,
    change: z.enum(['created', 'supported', 'challenged', 'revised', 'retired']),
  }),
  z.object({ type: z.literal('question.saved'), question: OpenQuestionSchema, change: z.enum(['opened', 'reopened', 'resolved']) }),
  z.object({ type: z.literal('memory.saved'), memory: MemorySchema, merged: z.boolean() }),
  /** The reflection used a connection to another study (Etapa 3.3): the answer's list, updated. */
  z.object({ type: z.literal('connections.updated'), messageId: IdSchema, connections: z.array(StudyConnectionSchema) }),
  z.object({
    type: z.literal('turn.completed'),
    messageId: IdSchema,
    latency: z.object({ retrievalMs: z.number(), ttftMs: z.number().nullable(), totalMs: z.number() }),
  }),
  z.object({
    type: z.literal('error'),
    code: z.union([ErrorCodeSchema, z.literal('cancelled')]),
    message: z.string(),
    retryable: z.boolean(),
    userMessageId: IdSchema.nullable(),
  }),
])
export type TurnEvent = z.infer<typeof TurnEventSchema>
