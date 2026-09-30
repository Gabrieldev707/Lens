import { formatTimestamp } from '@lens/domain'
import { SessionSummaryContentSchema, type SessionSummary, type SessionSummaryContent, type StudySession, type TranscriptSegment } from '@lens/schemas'
import { z } from 'zod'
import type { StructuredModel } from '../../ai/companion-model'
import type { AiConfig } from '../../config/ai'
import { toIso, withTransaction, type Db } from '../../db/pool'
import { AppError } from '../../lib/errors'
import { listVideoMarkers } from '../markers/repository'
import { citedSpan, coverage, isRestatement, transcriptLookup, verifyEvidence } from '../memory/evidence'
import { sessionHypotheses } from '../memory/hypotheses'
import { listOpenQuestions } from '../memory/open-questions'
import type { MemoryStore } from '../memory/store'
import { listSegments } from '../transcripts/repository'
import { getVideo } from '../videos/repository'
import { listMessages } from './repository'
import { stripInternalLabels } from '../companion/labels'

const SUMMARY_INSTRUCTIONS = `You write the end-of-session summary of a LENS study session (a user studying a video with an AI companion). It becomes the user's persistent memory of this session.

Fill each field from the conversation, threads, markers and transcript lines given. Never invent: use an empty list when nothing fits.
- videoFacts: concepts the VIDEO itself establishes that came up in the session. Each needs the transcript line that says it: ref = its timestamp exactly as shown ([m:ss], or [h:mm:ss] past the first hour), quote = its exact words, in the transcript's language. The server checks every quote and drops what the transcript does not say. Never put the user's hypotheses here, whatever their status, nor anything only the companion or the user said.
- insights: ideas the USER developed or connections they made, in their own reasoning. Not their hypotheses: those are reported separately, from their recorded status.
- uncertainPoints: points that still seem uncertain or confused.
- openQuestions: questions left unresolved.
- reviewNext: parts of the video or points worth reviewing, with their timestamp when known ([m:ss], or [h:mm:ss] past the first hour).
- nextStep: one concrete next study action based on the gaps above (never based on popularity).
Each item is one short sentence in the user's language (default Brazilian Portuguese); quotes stay in the transcript's language.`

const strings = { type: 'array', items: { type: 'string' } } as const

export const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    videoFacts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' }, ref: { type: 'string' }, quote: { type: 'string' } },
        required: ['text', 'ref', 'quote'],
      },
    },
    insights: strings,
    uncertainPoints: strings,
    openQuestions: strings,
    reviewNext: strings,
    nextStep: { type: 'string' },
  },
  required: ['videoFacts', 'insights', 'uncertainPoints', 'openQuestions', 'reviewNext', 'nextStep'],
} as const

const SummaryOutputSchema = z.object({
  videoFacts: z.array(z.object({ text: z.string(), ref: z.string(), quote: z.string() })),
  insights: z.array(z.string()),
  uncertainPoints: z.array(z.string()),
  openQuestions: z.array(z.string()),
  reviewNext: z.array(z.string()),
  nextStep: z.string(),
})

/** How much transcript around each moment the user asked about the summary may quote. */
const MOMENT_BEFORE_MS = 40_000
const MOMENT_AFTER_MS = 15_000
const MAX_MOMENT_LINES = 80

/** Plain-text form stored as video memory, readable by future retrieval. */
export function renderSummary(videoTitle: string, content: SessionSummaryContent): string {
  const section = (label: string, items: string[]) => (items.length > 0 ? `${label}: ${items.join(' ')}` : null)
  return [
    `Sessão de estudo de "${videoTitle}".`,
    section(
      'Fatos do vídeo',
      content.videoFacts.map((fact) => (fact.sourceMs === null ? fact.text : `${fact.text} [${formatTimestamp(fact.sourceMs)}]`)),
    ),
    section('Ideias suas', content.insights),
    section('Hipóteses em aberto', content.hypotheses.open),
    section('Hipóteses apoiadas pelo vídeo', content.hypotheses.supported),
    section('Hipóteses contestadas', content.hypotheses.challenged),
    section('Hipóteses revistas', content.hypotheses.revised),
    section('Ainda incerto', content.uncertainPoints),
    section('Perguntas abertas', content.openQuestions),
    section('Para rever', content.reviewNext),
    content.nextStep ? `Próximo passo: ${content.nextStep}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n')
}

/** Transcript lines around the moments the user asked about, for the facts to quote. */
async function momentLines(db: Db, videoId: string, moments: readonly number[]): Promise<TranscriptSegment[]> {
  const ranges: { fromMs: number; toMs: number }[] = []
  for (const ms of [...new Set(moments)].sort((a, b) => a - b)) {
    const range = { fromMs: Math.max(0, ms - MOMENT_BEFORE_MS), toMs: ms + MOMENT_AFTER_MS }
    const last = ranges.at(-1)
    if (last && range.fromMs <= last.toMs) last.toMs = Math.max(last.toMs, range.toMs)
    else ranges.push(range)
  }
  const lines = (await Promise.all(ranges.map((range) => listSegments(db, videoId, range)))).flat()
  return lines.slice(-MAX_MOMENT_LINES)
}

/** Spec §24: generate, persist (replacing any previous one) and save as video memory. */
export async function summarizeSession(
  deps: { db: Db; model: StructuredModel; memory: MemoryStore; ai: AiConfig },
  session: StudySession,
): Promise<SessionSummary> {
  const [video, messages, markers, threads, hypotheses, questions] = await Promise.all([
    getVideo(deps.db, session.videoId),
    listMessages(deps.db, session.id, { limit: 60, onlyComplete: true }),
    listVideoMarkers(deps.db, session.userId, session.videoId),
    deps.db.query<{ title: string; summary: string; status: string }>(
      'SELECT title, summary, status FROM threads WHERE session_id = $1 ORDER BY created_at',
      [session.id],
    ),
    sessionHypotheses(deps.db, session.userId, session.id, session.videoId),
    listOpenQuestions(deps.db, session.userId, { videoId: session.videoId, statuses: ['open'] }),
  ])
  if (!video) throw new AppError('not_found', 'Video not found')
  if (messages.length === 0) {
    throw new AppError('conflict', 'Ainda não há conversa nesta sessão para resumir.')
  }

  const conversation = messages
    .map((m) => `${m.role === 'user' ? 'User' : 'Companion'}${m.videoTimestampMs !== null ? ` [${formatTimestamp(m.videoTimestampMs)}]` : ''}: ${m.text.slice(0, 700)}`)
    .join('\n')
  const threadLines = threads.rows.map((t) => `- ${t.title} (${t.status}): ${t.summary}`).join('\n') || '(none)'
  const markerLines =
    markers
      .filter((m) => m.sessionId === session.id)
      .map((m) => `- ${m.type} at ${formatTimestamp(m.timestampMs)}: ${m.title}`)
      .join('\n') || '(none)'

  const lines = await momentLines(
    deps.db,
    session.videoId,
    messages.filter((m) => m.role === 'user' && m.videoTimestampMs !== null).map((m) => m.videoTimestampMs ?? 0),
  )
  const hypothesisLines = hypotheses.map((h) => `- (${h.status}) ${h.statement}`).join('\n') || '(none)'

  const { output } = await deps.model.complete({
    model: deps.ai.models.reflection,
    instructions: SUMMARY_INSTRUCTIONS,
    input: [
      {
        role: 'user',
        content: [
          `Video: "${video.title}". Stopped at ${formatTimestamp(session.currentPositionMs)}.`,
          `Threads:\n${threadLines}`,
          `Markers:\n${markerLines}`,
          `The user's hypotheses, with their recorded status (authoritative and reported separately; never state an open or challenged one as established):\n${hypothesisLines}`,
          `Transcript lines around the moments discussed (quote these exactly for videoFacts):\n${lines.map((l) => `[${formatTimestamp(l.startMs)}] ${l.text}`).join('\n') || '(none)'}`,
          `Conversation:\n${conversation}`,
        ].join('\n\n'),
      },
    ],
    reasoningEffort: 'medium',
    // Reasoning tokens count against this budget: a real summary used 1,559 of 1,600 (Etapa 3.1).
    maxOutputTokens: 2_400,
    schemaName: 'session_summary',
    schema: SUMMARY_SCHEMA,
  })
  const draft = SummaryOutputSchema.parse(output)

  // A fact of the video counts only when the transcript says it at the cited moment (ADR-017's
  // measure); the rest is dropped, whatever it sounds like.
  const checked = await verifyEvidence(
    draft.videoFacts.map((fact) => ({ source: 'video_transcript' as const, ref: fact.ref, quote: fact.quote })),
    { transcriptBetween: transcriptLookup(deps.db, session.videoId), memories: [], userTexts: [] },
  )
  const videoFacts = draft.videoFacts
    .filter((_, i) => checked[i]?.independent)
    .map((fact) => ({ text: fact.text, sourceMs: citedSpan(fact.ref)?.fromMs ?? null }))
  // Hypotheses are reported from their recorded status, never from the model's reading of them.
  const statements = hypotheses.map((h) => h.statement)
  const byStatus = (status: string) => hypotheses.filter((h) => h.status === status).map((h) => h.statement)
  const persistedQuestions = questions.map((q) => q.question)
  const content = cleanSummary({
    videoFacts,
    insights: draft.insights.filter((idea) => !statements.some((statement) => isRestatement(idea, statement))),
    uncertainPoints: draft.uncertainPoints,
    openQuestions: [
      ...persistedQuestions,
      ...draft.openQuestions.filter((q) => !persistedQuestions.some((known) => coverage(q, known) >= 0.6 || coverage(known, q) >= 0.6)),
    ],
    hypotheses: { open: byStatus('open'), supported: byStatus('supported'), challenged: byStatus('challenged'), revised: byStatus('revised') },
    reviewNext: draft.reviewNext,
    nextStep: draft.nextStep,
  })

  const memory = await deps.memory.saveMemory({
    userId: session.userId,
    scope: 'video',
    scopeId: session.videoId,
    memoryType: 'session_summary',
    content: renderSummary(video.title, content),
    importance: 0.7,
    sourceSessionId: session.id,
    sourceVideoId: session.videoId,
    sourceTimestampMs: session.currentPositionMs,
  })

  return withTransaction(deps.db, async (tx) => {
    const previous = await tx.query<{ memory_id: string | null }>(
      'SELECT memory_id FROM session_summaries WHERE session_id = $1',
      [session.id],
    )
    const previousMemory = previous.rows[0]?.memory_id
    const { rows } = await tx.query<{ id: string; created_at: Date }>(
      `INSERT INTO session_summaries (session_id, user_id, video_id, content, memory_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (session_id) DO UPDATE SET content = EXCLUDED.content, memory_id = EXCLUDED.memory_id, created_at = now()
       RETURNING id, created_at`,
      [session.id, session.userId, session.videoId, JSON.stringify(content), memory.id],
    )
    // A regenerated summary replaces the old memory instead of polluting it (§40).
    if (previousMemory) await tx.query('DELETE FROM memories WHERE id = $1', [previousMemory])
    const row = rows[0]
    if (!row) throw new Error('summary upsert returned no row')
    return { id: row.id, sessionId: session.id, content, createdAt: toIso(row.created_at) }
  })
}

/** User-facing text never carries internal labels (H1, Q1…), whatever the model wrote. */
function cleanSummary(content: SessionSummaryContent): SessionSummaryContent {
  const clean = (items: string[]) => items.map(stripInternalLabels).filter((item) => item.length > 0)
  return SessionSummaryContentSchema.parse({
    ...content,
    videoFacts: content.videoFacts.map((fact) => ({ ...fact, text: stripInternalLabels(fact.text) })).filter((fact) => fact.text.length > 0),
    insights: clean(content.insights),
    uncertainPoints: clean(content.uncertainPoints),
    openQuestions: clean(content.openQuestions),
    reviewNext: clean(content.reviewNext),
    nextStep: stripInternalLabels(content.nextStep),
  })
}
