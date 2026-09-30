import { z } from 'zod'
import { IdSchema, IsoDateSchema, TimestampMsSchema } from './common'
import { InputModeSchema } from './sessions'

/** Spec §22: questions test recall, understanding and application. */
export const QuizLevelSchema = z.enum(['recall', 'understanding', 'application'])
export type QuizLevel = z.infer<typeof QuizLevelSchema>

/** Spec §44.2 question types. */
export const QuizFormatSchema = z.enum(['multiple_choice', 'open', 'explain', 'scenario', 'compare', 'diagnose'])
export type QuizFormat = z.infer<typeof QuizFormatSchema>

export const QuizVerdictSchema = z.enum(['correct', 'partial', 'incorrect'])
export type QuizVerdict = z.infer<typeof QuizVerdictSchema>

/** Spec §44.3: what was correct, what was missing, where in the video to revisit. */
export const QuizFeedbackSchema = z.object({
  summary: z.string(),
  whatWasCorrect: z.string(),
  whatWasMissing: z.string(),
  /** Conceptual confusion, when there is one (spec §23). */
  confusion: z.string().nullable(),
  needsExample: z.boolean(),
  revisitMs: TimestampMsSchema.nullable(),
})
export type QuizFeedback = z.infer<typeof QuizFeedbackSchema>

export const QuizAttemptSchema = z.object({
  id: IdSchema,
  questionId: IdSchema,
  answer: z.string(),
  inputMode: InputModeSchema,
  verdict: QuizVerdictSchema,
  feedback: QuizFeedbackSchema,
  createdAt: IsoDateSchema,
})
export type QuizAttempt = z.infer<typeof QuizAttemptSchema>

export const QuizQuestionSchema = z.object({
  id: IdSchema,
  seq: z.number().int(),
  level: QuizLevelSchema,
  format: QuizFormatSchema,
  prompt: z.string(),
  choices: z.array(z.string()),
  sourceStartMs: TimestampMsSchema.nullable(),
  attempt: QuizAttemptSchema.nullable(),
  /** Only present once the question was attempted: the quiz stays honest. */
  reveal: z.object({ answerKey: z.string(), explanation: z.string(), correctChoice: z.number().int().nullable() }).nullable(),
})
export type QuizQuestion = z.infer<typeof QuizQuestionSchema>

/** One real gap found across the attempts (spec §52 step 24). */
export const QuizWeaknessSchema = z.object({
  weakness: z.string(),
  evidence: z.string(),
  suggestion: z.string(),
  revisitMs: TimestampMsSchema.nullable(),
})
export type QuizWeakness = z.infer<typeof QuizWeaknessSchema>

export const QuizSchema = z.object({
  id: IdSchema,
  sessionId: IdSchema,
  scope: z.enum(['recent', 'video']),
  status: z.enum(['active', 'completed', 'abandoned']),
  positionMs: TimestampMsSchema,
  questions: z.array(QuizQuestionSchema),
  weakness: QuizWeaknessSchema.nullable(),
  createdAt: IsoDateSchema,
  completedAt: IsoDateSchema.nullable(),
})
export type Quiz = z.infer<typeof QuizSchema>

export const CreateQuizRequestSchema = z.object({
  /** recent: the last minutes watched; video: everything watched so far (post-video). */
  scope: z.enum(['recent', 'video']),
  positionMs: TimestampMsSchema,
})
export type CreateQuizRequest = z.infer<typeof CreateQuizRequestSchema>

export const QuizAnswerRequestSchema = z.object({
  answer: z.string().trim().min(1).max(4_000),
  /** Multiple choice: index of the chosen option. */
  choiceIndex: z.number().int().min(0).max(5).optional(),
  inputMode: InputModeSchema.default('text'),
})
export type QuizAnswerRequest = z.input<typeof QuizAnswerRequestSchema>

export const QuizAnswerResponseSchema = z.object({
  attempt: QuizAttemptSchema,
  question: QuizQuestionSchema,
})
export type QuizAnswerResponse = z.infer<typeof QuizAnswerResponseSchema>
