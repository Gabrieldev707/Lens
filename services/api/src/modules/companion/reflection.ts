import { formatTimestamp } from '@lens/domain'
import { EvidenceSourceSchema, type Hypothesis, type Memory, type Message, type OpenQuestion, type StudySession, type Thread, type TranscriptSegment, type VideoChapter } from '@lens/schemas'
import { z } from 'zod'
import type { StructuredModel } from '../../ai/companion-model'
import type { AiConfig, TokenUsage } from '../../config/ai'
import { withTransaction, type Db } from '../../db/pool'
import { mapThread } from '../sessions/repository'
import { stripInternalLabels } from './labels'

/**
 * Post-turn reflection (ADR-005). Runs after the answer has streamed, off the critical
 * path. It keeps the reasoning thread (spec §14) current for resumption (§12.2, §28) and
 * maintains long-term memory selectively (§15, §16, §40): most turns change nothing.
 */
const REFLECTION_INSTRUCTIONS = `You maintain the study state of a LENS session: a user studying a video with an AI companion.

1) Reasoning thread — one evolving line of thought.
- thread_action: "continue" (default), "new" (the user started a clearly different line of thought) or "resolve" (the doubt was settled, nothing open).
- thread_title: at most 8 words, in the user's language, naming the line of thought (not the video).
- thread_summary: 1–3 sentences in the user's language, written so tomorrow the companion can say "A gente estava discutindo…": what is discussed, the user's current position, what remains open.

2) Long-term memory — be SELECTIVE. Most turns produce nothing: return empty lists unless a rule clearly applies. Never store ordinary Q&A, summaries of the video, or the companion's own explanations.

hypotheses (max 2):
- "create" only when the USER states their own conjecture or position ("acho que…", "minha hipótese é…", "talvez X seja mais Y do que Z"). Not questions, not facts the video states, not the companion's claims. statement = the user's claim in one faithful sentence. ref = null.
- "support" / "challenge": real evidence for / against a listed hypothesis (ref = its label, e.g. "H1"); note = the evidence in one sentence; statement = its current wording.
- "revise": the user changed a listed hypothesis; statement = the new wording.
- "retire": the user abandoned a listed hypothesis.
- confidence (0–1) only if the user expressed how sure they are, else null.
- evidence: every support/challenge/revise/retire lists where its evidence comes from. Each item: source, ref, quote.
  - "video_transcript": ref = the timestamp of a transcript line shown below, written exactly as shown (m:ss, or h:mm:ss past the first hour); quote = its exact words, in the transcript's language.
  - "video_memory": ref = a memory label (M1…); quote = its content.
  - "user_statement": quote = the user's exact words from the exchanges.
  - "assistant_statement": the companion's own words.
  - "external_source": only a source that was actually consulted.
  The companion's statements are NEVER evidence for or against the user's hypothesis: when the only basis is what the companion said, or the user repeating the hypothesis, do not change it. The server verifies every quote and ignores unverifiable evidence.

open_questions (max 2):
- "open": a question the user cares about that stayed unanswered (the video does not cover it yet, or the answer was uncertain), or the user parks it ("fica pra depois", "anota essa dúvida"). question = one sentence. ref = null.
- "resolve": this exchange answers a listed open question (ref = e.g. "Q1"); resolution = one sentence.

memories (max 2), only when one applies:
- user_request: the user explicitly asks to remember something (importance 0.9).
- explanation_preference: a durable preference about how they learn ("prefiro exemplos de cyber").
- concept_connection: a meaningful connection the user made between concepts.
- repeated_confusion: a confusion that shows up again.
- durable_insight: an insight the user reached that is worth keeping.
- debate_summary: where a debate ended (positions and what changed).
scope: "global" for things about the user or across subjects; "video" for things tied to this video. importance 0–1.
origin: where the memory's content comes from — source "user_statement" (quote = the user's words), "video_transcript" (ref = timestamp, quote = the transcript's words) or "assistant_statement" (the companion's explanation).

Never write the labels H1, Q1, S1 or M1 in thread titles, summaries, notes, questions or memories: name the idea itself.
Write everything in the user's language.`

const EVIDENCE_ITEM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    source: { type: 'string', enum: ['video_transcript', 'video_memory', 'external_source', 'user_statement', 'assistant_statement'] },
    ref: { type: ['string', 'null'] },
    quote: { type: 'string' },
  },
  required: ['source', 'ref', 'quote'],
} as const

export const REFLECTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    thread_action: { type: 'string', enum: ['continue', 'new', 'resolve'] },
    thread_title: { type: 'string' },
    thread_summary: { type: 'string' },
    hypotheses: {
      type: 'array',
      maxItems: 2,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['create', 'support', 'challenge', 'revise', 'retire'] },
          ref: { type: ['string', 'null'] },
          statement: { type: 'string' },
          confidence: { type: ['number', 'null'] },
          note: { type: 'string' },
          evidence: { type: 'array', maxItems: 3, items: EVIDENCE_ITEM },
        },
        required: ['action', 'ref', 'statement', 'confidence', 'note', 'evidence'],
      },
    },
    open_questions: {
      type: 'array',
      maxItems: 2,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['open', 'resolve'] },
          ref: { type: ['string', 'null'] },
          question: { type: 'string' },
          resolution: { type: ['string', 'null'] },
        },
        required: ['action', 'ref', 'question', 'resolution'],
      },
    },
    memories: {
      type: 'array',
      maxItems: 2,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: {
            type: 'string',
            enum: ['user_request', 'explanation_preference', 'concept_connection', 'repeated_confusion', 'durable_insight', 'debate_summary'],
          },
          scope: { type: 'string', enum: ['video', 'global'] },
          content: { type: 'string' },
          importance: { type: 'number' },
          origin: {
            type: 'object',
            additionalProperties: false,
            properties: {
              source: { type: 'string', enum: ['user_statement', 'video_transcript', 'assistant_statement'] },
              ref: { type: ['string', 'null'] },
              quote: { type: 'string' },
            },
            required: ['source', 'ref', 'quote'],
          },
        },
        required: ['kind', 'scope', 'content', 'importance', 'origin'],
      },
    },
  },
  required: ['thread_action', 'thread_title', 'thread_summary', 'hypotheses', 'open_questions', 'memories'],
} as const

const unit = z.number().transform((n) => Math.min(1, Math.max(0, n)))
const userText = z.string().trim().transform(stripInternalLabels)
const EvidenceClaimSchema = z.object({
  source: EvidenceSourceSchema,
  ref: z.string().nullable(),
  quote: z.string().trim(),
})

const ReflectionSchema = z.object({
  thread_action: z.enum(['continue', 'new', 'resolve']),
  thread_title: userText.pipe(z.string().min(1).max(160)),
  thread_summary: userText.pipe(z.string().min(1).max(1_500)),
  hypotheses: z
    .array(
      z.object({
        action: z.enum(['create', 'support', 'challenge', 'revise', 'retire']),
        ref: z.string().nullable(),
        statement: userText,
        confidence: unit.nullable(),
        note: userText,
        evidence: z.array(EvidenceClaimSchema).max(3).default([]),
      }),
    )
    .max(2)
    .default([]),
  open_questions: z
    .array(
      z.object({
        action: z.enum(['open', 'resolve']),
        ref: z.string().nullable(),
        question: userText,
        resolution: userText.nullable(),
      }),
    )
    .max(2)
    .default([]),
  memories: z
    .array(
      z.object({
        kind: z.enum(['user_request', 'explanation_preference', 'concept_connection', 'repeated_confusion', 'durable_insight', 'debate_summary']),
        scope: z.enum(['video', 'global']),
        content: userText,
        importance: unit,
        origin: EvidenceClaimSchema.default({ source: 'assistant_statement', ref: null, quote: '' }),
      }),
    )
    .max(2)
    .default([]),
})
export type Reflection = z.infer<typeof ReflectionSchema>

export interface ReflectInput {
  session: StudySession
  videoTitle: string
  chapter: VideoChapter | null
  thread: Thread | null
  /** Recent exchanges including the latest one, oldest first. */
  recent: Message[]
  /** Labeled H1… / Q1… exactly as in the companion context. */
  hypotheses: Hypothesis[]
  openQuestions: OpenQuestion[]
  /** Transcript lines around the moment, so evidence can be quoted (and then verified). */
  transcript?: readonly TranscriptSegment[]
  /** Memories in play, labeled M1… with where each came from (ADR-017). */
  memories?: readonly Memory[]
  /**
   * Other parts of the video found by meaning (Etapa 3.1), line by line with their own
   * timestamps, so a quote from them is verified like any transcript line. Similarity only
   * says a passage may be related; it is never evidence.
   */
  retrieved?: readonly RetrievedPassage[]
  /**
   * Parts of other videos the user already studied, chosen by the cross-video policy (Etapa
   * 3.2), labeled X1… with their video. A quote from them is verified against that video.
   */
  otherVideos?: readonly RetrievedPassage[]
}

export interface RetrievedPassage {
  sourceType: 'video_transcript'
  videoId: string
  /** Set for parts of other videos. */
  videoTitle?: string | null
  startMs: number
  endMs: number
  similarity: number
  lines: readonly TranscriptSegment[]
}

const ORIGIN_LABEL: Record<Memory['origin'], string> = {
  video_transcript: 'from the video',
  video_memory: 'from the video',
  external_source: 'from an external source',
  user_statement: 'from the user',
  assistant_statement: 'from the companion',
}

export async function reflectOnTurn(
  deps: { model: StructuredModel; ai: AiConfig },
  input: ReflectInput,
): Promise<{ reflection: Reflection; usage: TokenUsage }> {
  const transcript = input.recent
    .map(
      (m) =>
        `${m.role === 'user' ? 'User' : 'Companion'}${m.videoTimestampMs !== null && m.role === 'user' ? ` (at ${formatTimestamp(m.videoTimestampMs)})` : ''}: ${m.text.slice(0, 1_200)}`,
    )
    .join('\n')
  const current = input.thread
    ? `Current thread: "${input.thread.title}" (${input.thread.status})\nSummary: ${input.thread.summary || '(empty)'}`
    : 'Current thread: none yet.'
  const hypotheses = input.hypotheses.length
    ? input.hypotheses.map((h, i) => `- H${i + 1} (${h.status}): ${h.statement}`).join('\n')
    : '(none)'
  const questions = input.openQuestions.length
    ? input.openQuestions.map((q, i) => `- Q${i + 1}: ${q.question}`).join('\n')
    : '(none)'
  const where = input.chapter ? `, chapter "${input.chapter.title}"` : ''
  const lines = input.transcript?.length
    ? input.transcript.map((segment) => `[${formatTimestamp(segment.startMs)}] ${segment.text}`).join('\n')
    : '(none)'
  const memories = input.memories?.length
    ? input.memories.map((m, i) => `- M${i + 1} (${ORIGIN_LABEL[m.origin]}): ${m.content}`).join('\n')
    : '(none)'
  const retrieved = input.retrieved?.length
    ? input.retrieved
        .map(
          (passage, i) =>
            `R${i + 1} [${formatTimestamp(passage.startMs)}–${formatTimestamp(passage.endMs)}] (this video, similarity ${passage.similarity.toFixed(2)}):\n` +
            passage.lines.map((line) => `[${formatTimestamp(line.startMs)}] ${line.text}`).join('\n'),
        )
        .join('\n')
    : '(none)'
  const others = input.otherVideos?.length
    ? input.otherVideos
        .map(
          (passage, i) =>
            `X${i + 1} "${passage.videoTitle ?? 'another video'}" [${formatTimestamp(passage.startMs)}–${formatTimestamp(passage.endMs)}] (another video, similarity ${passage.similarity.toFixed(2)}):\n` +
            passage.lines.map((line) => `[${formatTimestamp(line.startMs)}] ${line.text}`).join('\n'),
        )
        .join('\n')
    : null
  const { output, usage } = await deps.model.complete({
    model: deps.ai.models.reflection,
    instructions: REFLECTION_INSTRUCTIONS,
    input: [
      {
        role: 'user',
        content: [
          `Video: "${input.videoTitle}"${where}.`,
          current,
          `User's hypotheses in play:\n${hypotheses}`,
          `User's open questions in play:\n${questions}`,
          `Memories in play:\n${memories}`,
          `Transcript around the moment (quote these lines exactly as evidence):\n${lines}`,
          `Other parts of this video found by meaning. Similarity only means they may be related; it is not evidence. Their lines are transcript lines like the ones above:\n${retrieved}`,
          ...(others
            ? [
                `Parts of OTHER videos the user studied earlier, found by meaning. Similarity only means they may be related; it is not evidence, and a different video may use the same words for a different idea. Their times belong to that video: to quote one of their lines, write the ref as its label and time ("X1 12:34"):\n${others}`,
              ]
            : []),
          `Recent exchanges:\n${transcript}`,
        ].join('\n\n'),
      },
    ],
    reasoningEffort: 'low',
    maxOutputTokens: 900,
    schemaName: 'thread_reflection',
    schema: REFLECTION_SCHEMA,
  })
  return { reflection: ReflectionSchema.parse(output), usage }
}

/**
 * Applies the thread part of a reflection: continue/rename the active thread, open a new
 * one (pausing the previous), or resolve it. Links the turn's messages to the thread.
 */
export async function applyReflection(
  db: Db,
  session: StudySession,
  current: Thread | null,
  reflection: Pick<Reflection, 'thread_action' | 'thread_title' | 'thread_summary'>,
  messageIds: readonly string[],
): Promise<Thread> {
  return withTransaction(db, async (tx) => {
    let threadId: string
    if (!current || reflection.thread_action === 'new') {
      if (current && current.status === 'active') {
        await tx.query("UPDATE threads SET status = 'paused' WHERE id = $1", [current.id])
      }
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO threads (session_id, user_id, video_id, title, summary)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [session.id, session.userId, session.videoId, reflection.thread_title, reflection.thread_summary],
      )
      threadId = rows[0]?.id ?? ''
    } else {
      threadId = current.id
      await tx.query(
        `UPDATE threads SET title = $2, summary = $3, status = $4, last_message_at = now(), embedding = NULL WHERE id = $1`,
        [threadId, reflection.thread_title, reflection.thread_summary, reflection.thread_action === 'resolve' ? 'resolved' : 'active'],
      )
    }
    await tx.query('UPDATE study_sessions SET active_thread_id = $2 WHERE id = $1', [session.id, threadId])
    await tx.query('UPDATE messages SET thread_id = $2, reflected_at = now() WHERE id = ANY($1)', [messageIds, threadId])
    const { rows } = await tx.query<Parameters<typeof mapThread>[0]>('SELECT * FROM threads WHERE id = $1', [threadId])
    const row = rows[0]
    if (!row) throw new Error('thread vanished')
    return mapThread(row)
  })
}
