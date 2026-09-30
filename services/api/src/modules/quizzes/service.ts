import { formatTimestamp, parseTimestamp } from '@lens/domain'
import type { QuizFeedback, QuizVerdict, QuizWeakness, StudySession, Video } from '@lens/schemas'
import { z } from 'zod'
import type { StructuredModel } from '../../ai/companion-model'
import type { AiConfig } from '../../config/ai'
import type { Queryable } from '../../db/pool'
import { AppError } from '../../lib/errors'
import type { MemoryStore } from '../memory/store'
import { listSegments } from '../transcripts/repository'
import { listChapters } from '../videos/repository'
import type { NewQuestion, QuestionRow } from './repository'

// ------------------------------------------------------------------ generation

const QUIZ_INSTRUCTIONS = `You write a short quiz for someone studying a video in LENS. Questions must test more than recall.

Rules:
- Use only the provided excerpt: what the user has already watched. Never ask about anything outside it.
- Levels: recall ("what was said?"), understanding ("why does it work?"), application ("can you use it?"). Follow the requested levels. In technical subjects make application questions concrete (a scenario, or a short claim with a mistake to diagnose).
- Formats: multiple_choice (3 or 4 plausible options, exactly one correct, correct_choice is its 0-based index), open, explain (explain in your own words), scenario, compare (two concepts), diagnose (find the mistake).
- For formats other than multiple_choice: choices is [] and correct_choice is null.
- answer_key: the key points a good answer contains (1–3 sentences). explanation: why, in 1–2 sentences.
- source_time: the m:ss or h:mm:ss from the excerpt where this is explained, or null.
- If the session shows gaps (listed under "Gaps"), target at least one of them.
- Write in the user's language (Brazilian Portuguese by default). Short, unambiguous questions; no trick questions.`

export const QUIZ_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['questions'],
  properties: {
    questions: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['level', 'format', 'prompt', 'choices', 'correct_choice', 'answer_key', 'explanation', 'source_time'],
        properties: {
          level: { type: 'string', enum: ['recall', 'understanding', 'application'] },
          format: { type: 'string', enum: ['multiple_choice', 'open', 'explain', 'scenario', 'compare', 'diagnose'] },
          prompt: { type: 'string' },
          choices: { type: 'array', maxItems: 4, items: { type: 'string' } },
          correct_choice: { type: ['integer', 'null'] },
          answer_key: { type: 'string' },
          explanation: { type: 'string' },
          source_time: { type: ['string', 'null'] },
        },
      },
    },
  },
} as const

const GeneratedSchema = z.object({
  questions: z
    .array(
      z.object({
        level: z.enum(['recall', 'understanding', 'application']),
        format: z.enum(['multiple_choice', 'open', 'explain', 'scenario', 'compare', 'diagnose']),
        prompt: z.string().trim().min(1),
        choices: z.array(z.string().trim().min(1)),
        correct_choice: z.number().int().nullable(),
        answer_key: z.string().trim().min(1),
        explanation: z.string().trim().min(1),
        source_time: z.string().nullable(),
      }),
    )
    .min(1),
})

const RECENT_WINDOW_MS = 10 * 60_000
const MAX_EXCERPT_CHARS = 14_000

export interface QuizContext {
  excerpt: string
  gaps: string[]
}

/** What the quiz may ask about: only what was watched (recent minutes, or the video so far). */
export async function buildQuizContext(
  db: Queryable,
  video: Video,
  scope: 'recent' | 'video',
  positionMs: number,
  gaps: string[],
): Promise<QuizContext> {
  const segments = await listSegments(db, video.id, {
    fromMs: scope === 'recent' ? Math.max(0, positionMs - RECENT_WINDOW_MS) : 0,
    toMs: positionMs,
  })
  if (segments.length === 0) {
    throw new AppError('conflict', 'Ainda não há transcrição do trecho assistido para montar perguntas.')
  }
  // Group lines into ~30 s paragraphs with one timestamp each; sample evenly when long.
  const paragraphs: string[] = []
  let current: string[] = []
  let startMs = segments[0]?.startMs ?? 0
  for (const segment of segments) {
    if (segment.startMs - startMs > 30_000 && current.length > 0) {
      paragraphs.push(`[${formatTimestamp(startMs)}] ${current.join(' ')}`)
      current = []
      startMs = segment.startMs
    }
    current.push(segment.text)
  }
  if (current.length > 0) paragraphs.push(`[${formatTimestamp(startMs)}] ${current.join(' ')}`)
  const total = paragraphs.join('\n').length
  const step = total > MAX_EXCERPT_CHARS ? Math.ceil(total / MAX_EXCERPT_CHARS) : 1
  const sampled = paragraphs.filter((_, i) => i % step === 0)

  const chapters = scope === 'video' ? await listChapters(db, video.id) : []
  const chapterLines = chapters.filter((c) => c.startMs <= positionMs).map((c) => `- ${formatTimestamp(c.startMs)} ${c.title}`)
  const excerpt = [chapterLines.length ? `Chapters watched:\n${chapterLines.join('\n')}\n` : '', sampled.join('\n')].join('')
  return { excerpt, gaps }
}

export async function generateQuestions(
  deps: { model: StructuredModel; ai: AiConfig },
  video: Video,
  scope: 'recent' | 'video',
  positionMs: number,
  context: QuizContext,
): Promise<NewQuestion[]> {
  const levels = scope === 'video' ? 'recall, understanding, application, application (4 questions)' : 'recall, understanding, application (3 questions)'
  const { output } = await deps.model.complete({
    model: deps.ai.models.reflection,
    instructions: QUIZ_INSTRUCTIONS,
    input: [
      {
        role: 'user',
        content: [
          `Video: "${video.title}". The user is at ${formatTimestamp(positionMs)}.`,
          `Levels: ${levels}.`,
          context.gaps.length ? `Gaps:\n${context.gaps.map((g) => `- ${g}`).join('\n')}` : 'Gaps: none recorded.',
          `Excerpt (already watched):\n${context.excerpt}`,
        ].join('\n\n'),
      },
    ],
    reasoningEffort: 'low',
    maxOutputTokens: 2_500,
    schemaName: 'quiz',
    schema: QUIZ_SCHEMA,
  })
  const generated = GeneratedSchema.parse(output)
  const questions = generated.questions.flatMap((q): NewQuestion[] => {
    const isChoice = q.format === 'multiple_choice'
    if (isChoice && (q.choices.length < 2 || q.correct_choice === null || q.correct_choice >= q.choices.length || q.correct_choice < 0)) {
      return [] // unusable multiple choice: drop rather than show a broken question
    }
    const source = q.source_time ? parseTimestamp(q.source_time) : null
    return [
      {
        level: q.level,
        format: q.format,
        prompt: q.prompt,
        choices: isChoice ? q.choices : [],
        correctChoice: isChoice ? q.correct_choice : null,
        answerKey: q.answer_key,
        explanation: q.explanation,
        // Only moments already watched can be revisited.
        sourceStartMs: source !== null && source <= positionMs ? source : null,
      },
    ]
  })
  if (questions.length === 0) throw new AppError('ai_request_failed', 'Não consegui montar perguntas válidas. Tente de novo.')
  return questions
}

// ------------------------------------------------------------------ evaluation

const EVALUATION_INSTRUCTIONS = `You evaluate one answer to a study quiz question in LENS.

Judge substance, not wording or spelling: answers may come from speech transcription.
- verdict: "correct" (key points present, no misconception), "partial" (some key points, or right but missing an important qualifier), "incorrect".
- what_was_correct: concretely what the user got right ("" if nothing).
- what_was_missing: concretely what was missing or wrong ("" if nothing).
- confusion: a conceptual confusion the answer reveals, or null.
- needs_example: true if a concrete example would likely help.
- summary: 1–2 direct sentences to the user, in their language. No praise inflation, not just right/wrong.`

export const EVALUATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'what_was_correct', 'what_was_missing', 'confusion', 'needs_example', 'summary'],
  properties: {
    verdict: { type: 'string', enum: ['correct', 'partial', 'incorrect'] },
    what_was_correct: { type: 'string' },
    what_was_missing: { type: 'string' },
    confusion: { type: ['string', 'null'] },
    needs_example: { type: 'boolean' },
    summary: { type: 'string' },
  },
} as const

const EvaluationSchema = z.object({
  verdict: z.enum(['correct', 'partial', 'incorrect']),
  what_was_correct: z.string(),
  what_was_missing: z.string(),
  confusion: z.string().nullable(),
  needs_example: z.boolean(),
  summary: z.string().min(1),
})

export interface Evaluation {
  verdict: QuizVerdict
  feedback: QuizFeedback
}

/**
 * Spec §44.3 / §23: what was correct, what was missing, where to revisit, not just
 * right/wrong. Multiple choice is scored deterministically (no model call).
 */
export async function evaluateAnswer(
  deps: { model: StructuredModel; ai: AiConfig },
  question: QuestionRow,
  answer: { text: string; choiceIndex?: number | undefined },
): Promise<Evaluation> {
  if (question.format === 'multiple_choice' && question.correct_choice !== null) {
    const chosen = answer.choiceIndex ?? question.choices.findIndex((c) => c.trim().toLowerCase() === answer.text.trim().toLowerCase())
    const correct = chosen === question.correct_choice
    const right = question.choices[question.correct_choice] ?? question.answer_key
    return {
      verdict: correct ? 'correct' : 'incorrect',
      feedback: {
        summary: correct ? `Isso. ${question.explanation}` : `Não é essa. A resposta é "${right}". ${question.explanation}`,
        whatWasCorrect: correct ? right : '',
        whatWasMissing: correct ? '' : question.answer_key,
        confusion: null,
        needsExample: false,
        revisitMs: correct ? null : question.source_start_ms,
      },
    }
  }

  const { output } = await deps.model.complete({
    model: deps.ai.models.reflection,
    instructions: EVALUATION_INSTRUCTIONS,
    input: [
      {
        role: 'user',
        content: [
          `Question (${question.level}, ${question.format}): ${question.prompt}`,
          `Answer key: ${question.answer_key}`,
          `Explanation: ${question.explanation}`,
          `User's answer: ${answer.text}`,
        ].join('\n'),
      },
    ],
    reasoningEffort: 'low',
    maxOutputTokens: 600,
    schemaName: 'quiz_evaluation',
    schema: EVALUATION_SCHEMA,
  })
  const result = EvaluationSchema.parse(output)
  return {
    verdict: result.verdict,
    feedback: {
      summary: result.summary,
      whatWasCorrect: result.what_was_correct,
      whatWasMissing: result.what_was_missing,
      confusion: result.confusion,
      needsExample: result.needs_example,
      revisitMs: result.verdict === 'correct' ? null : question.source_start_ms,
    },
  }
}

// ------------------------------------------------------------------ weakness

const WEAKNESS_INSTRUCTIONS = `Given a finished study quiz (questions, answer keys, the user's answers and verdicts), identify at most ONE real weakness: a concept or reasoning step the user got wrong or only partly right in a way that matters.

- has_real_gap: false if the misses look like slips, ambiguity or wording, or if there is no meaningful gap.
- weakness: one sentence naming the gap (the concept, not the question).
- evidence: which answer(s) show it, briefly.
- suggestion: one concrete action (revisit a moment, try an example, compare two concepts).
- revisit_time: a question time from the list, or null.
Write in the user's language.`

export const WEAKNESS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['has_real_gap', 'weakness', 'evidence', 'suggestion', 'revisit_time'],
  properties: {
    has_real_gap: { type: 'boolean' },
    weakness: { type: 'string' },
    evidence: { type: 'string' },
    suggestion: { type: 'string' },
    revisit_time: { type: ['string', 'null'] },
  },
} as const

const WeaknessResultSchema = z.object({
  has_real_gap: z.boolean(),
  weakness: z.string(),
  evidence: z.string(),
  suggestion: z.string(),
  revisit_time: z.string().nullable(),
})

export interface AttemptSummary {
  question: QuestionRow
  answer: string
  verdict: QuizVerdict
  missing: string
}

/** Spec §52 step 24: one weakness, only when the attempts show a real gap. */
export async function identifyWeakness(
  deps: { model: StructuredModel; ai: AiConfig },
  attempts: readonly AttemptSummary[],
): Promise<QuizWeakness | null> {
  if (attempts.every((a) => a.verdict === 'correct')) return null
  const lines = attempts.map((a, i) =>
    [
      `${i + 1}. [${a.question.level}${a.question.source_start_ms !== null ? `, ${formatTimestamp(a.question.source_start_ms)}` : ''}] ${a.question.prompt}`,
      `   key: ${a.question.answer_key}`,
      `   answer: ${a.answer}`,
      `   verdict: ${a.verdict}${a.missing ? ` (missing: ${a.missing})` : ''}`,
    ].join('\n'),
  )
  const { output } = await deps.model.complete({
    model: deps.ai.models.reflection,
    instructions: WEAKNESS_INSTRUCTIONS,
    input: [{ role: 'user', content: lines.join('\n') }],
    reasoningEffort: 'low',
    maxOutputTokens: 500,
    schemaName: 'quiz_weakness',
    schema: WEAKNESS_SCHEMA,
  })
  const result = WeaknessResultSchema.parse(output)
  if (!result.has_real_gap || result.weakness.trim() === '') return null
  return {
    weakness: result.weakness.trim(),
    evidence: result.evidence.trim(),
    suggestion: result.suggestion.trim(),
    revisitMs: result.revisit_time ? parseTimestamp(result.revisit_time) : null,
  }
}

/** Selective memory (§40 "repeated confusion"): merge with a near-identical weakness. */
export async function rememberWeakness(
  deps: { memory: MemoryStore; embed: ((text: string) => Promise<number[] | null>) | null },
  session: StudySession,
  weakness: QuizWeakness,
): Promise<'created' | 'merged'> {
  // The memory holds the gap itself; the suggestion varies between quizzes and would make
  // the same gap look like a different memory. It stays on the quiz record.
  const content = `Ponto fraco: ${weakness.weakness}`
  const vector = deps.embed ? await deps.embed(content) : null
  if (vector) {
    const [similar] = await deps.memory.semanticSearch({
      userId: session.userId,
      embedding: vector,
      scopes: [{ scope: 'video', scopeId: session.videoId }],
      memoryTypes: ['weakness'],
      k: 1,
      // Paraphrases of one gap: tune with real embeddings (spec §68).
      minSimilarity: 0.85,
    })
    if (similar) {
      // Seen again: the same gap recurring is more important, not a second memory.
      await deps.memory.updateMemory({
        id: similar.id,
        userId: session.userId,
        content,
        importance: Math.min(1, similar.importance + 0.1),
      })
      return 'merged'
    }
  }
  await deps.memory.saveMemory({
    userId: session.userId,
    scope: 'video',
    scopeId: session.videoId,
    memoryType: 'weakness',
    content,
    importance: 0.75,
    sourceSessionId: session.id,
    sourceVideoId: session.videoId,
    sourceTimestampMs: weakness.revisitMs,
  })
  return 'created'
}
