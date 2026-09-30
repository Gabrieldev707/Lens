import { formatTimestamp, reopensQuestion } from '@lens/domain'
import type { Evidence, Hypothesis, Memory, OpenQuestion, OpenQuestionStatus, StudySession } from '@lens/schemas'
import type { EmbeddingProvider } from '../../ai/embeddings'
import { MEMORY_THRESHOLDS, type TokenUsage } from '../../config/ai'
import type { Queryable } from '../../db/pool'
import { toVectorLiteral } from '../../db/vector'
import type { Reflection } from '../companion/reflection'
import { listSegments } from '../transcripts/repository'
import {
  citedSpan,
  coverage,
  MAX_CITED_SPAN_MS,
  newQualifyingEvidence,
  QUOTE_MATCH,
  quotedLines,
  TRANSCRIPT_WINDOW_MS,
  transcriptLookup,
  verifyEvidence,
  type EvidenceContext,
} from './evidence'
import { earlierCheck, recordCheck, type EvidenceCheck } from './evidence-checks'
import { changeHypothesis, createHypothesis, relevantHypotheses, usedEvidence } from './hypotheses'
import { createOpenQuestion, questionNovelty, setOpenQuestionStatus, similarQuestions } from './open-questions'
import { effectiveRelation, justifies, type RelationInput, type RelationJudge } from './relation'
import type { MemoryStore } from './store'

export type HypothesisChange = 'created' | 'supported' | 'challenged' | 'revised' | 'retired'

export interface MemoryChanges {
  hypotheses: { hypothesis: Hypothesis; change: HypothesisChange }[]
  questions: { question: OpenQuestion; change: 'opened' | 'reopened' | 'resolved' }[]
  /** What became of every question the reflection wanted to open: new, the same as one the user has, or a settled one brought back. */
  questionDecisions: {
    question: string
    decision: 'new' | 'duplicate' | 'reopened'
    earlierId: string | null
    earlierStatus: OpenQuestionStatus | null
    earlierVideoId: string | null
    similarity: number | null
  }[]
  memories: { memory: Memory; merged: boolean }[]
  /** Every evidence relation check of this reflection, including those that changed nothing (Etapa 3.3). */
  checks: (EvidenceCheck & { usage?: TokenUsage; ms?: number })[]
}

const KIND_BY_ACTION = {
  support: 'supported',
  challenge: 'challenged',
  revise: 'revised',
  retire: 'retired',
} as const

const MIN_TEXT = 8
const MIN_IMPORTANCE = 0.5

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const labelIndex = (ref: string | null, prefix: 'H' | 'Q') => {
  const match = ref ? new RegExp(`^${prefix}(\\d+)$`, 'i').exec(ref.trim()) : null
  return match ? Number(match[1]) - 1 : -1
}

/**
 * Applies the memory part of a reflection (spec §15, §16, §40). Everything is filtered
 * again here, independent of the model: references must point at items that were in
 * play, near-duplicates are merged or skipped, and weak candidates are dropped.
 *
 * Integrity (ADR-017): a hypothesis changes status only on verified evidence from outside
 * the companion's own reasoning that was not already used for it. The companion agreeing,
 * or saying the same thing again, changes nothing.
 *
 * Relation (ADR-021, Etapa 3.3): evidence that passed ADR-017 is then checked for what it says.
 * Support needs evidence that supports; a challenge needs evidence that challenges. Related or
 * insufficient evidence, or a check that could not run, changes nothing.
 */
export async function applyMemoryReflection(
  deps: {
    db: Queryable
    embeddings: EmbeddingProvider | null
    memory: MemoryStore
    /** Audit trail for refused hypothesis changes (local log only). */
    log?: { info: (details: object, message: string) => void; warn?: (details: object, message: string) => void }
    /** The evidence relation check (Etapa 3.3); without it, no support or challenge can happen. */
    relation?: { judge: RelationJudge; model: string } | null
  },
  /** userText: the user's message of this turn, where a doubt can be deliberately brought back. */
  context: { session: StudySession; positionMs: number; threadId: string | null; userText?: string },
  reflection: Pick<Reflection, 'hypotheses' | 'open_questions' | 'memories'>,
  inPlay: {
    hypotheses: readonly Hypothesis[]
    openQuestions: readonly OpenQuestion[]
    /** Memories the reflection saw, in the order it labeled them (M1…). */
    memories?: readonly Memory[]
    /** The user's own words in the exchanges under reflection. */
    userTexts?: readonly string[]
    /** Parts of other videos the reflection saw, in the order it labeled them (X1…, Etapa 3.2). */
    otherVideos?: readonly { videoId: string; startMs: number; endMs: number }[]
  },
): Promise<MemoryChanges> {
  const changes: MemoryChanges = { hypotheses: [], questions: [], questionDecisions: [], memories: [], checks: [] }
  const { session } = context
  const evidenceContext: EvidenceContext = {
    videoId: session.videoId,
    transcriptBetween: transcriptLookup(deps.db, session.videoId),
    otherVideos: (inPlay.otherVideos ?? []).map((passage, i) => ({
      label: `X${i + 1}`,
      videoId: passage.videoId,
      startMs: passage.startMs,
      endMs: passage.endMs,
      transcriptBetween: transcriptLookup(deps.db, passage.videoId),
    })),
    memories: (inPlay.memories ?? []).map((memory, i) => ({ label: `M${i + 1}`, memory })),
    userTexts: inPlay.userTexts ?? [],
  }
  const embed = async (text: string) => (deps.embeddings ? ((await deps.embeddings.embed([text]))[0] ?? null) : null)
  const origin = { sessionId: session.id, videoId: session.videoId, timestampMs: context.positionMs }

  for (const item of reflection.hypotheses) {
    if (item.action === 'create') {
      if (item.statement.length < MIN_TEXT || inPlay.hypotheses.some((h) => same(h.statement, item.statement))) continue
      const vector = await embed(item.statement)
      if (vector) {
        const [duplicate] = await relevantHypotheses(deps.db, session.userId, vector, { k: 1, minSimilarity: MEMORY_THRESHOLDS.duplicate })
        if (duplicate) continue
      }
      const hypothesis = await createHypothesis(
        deps.db,
        { ...origin, userId: session.userId, threadId: context.threadId },
        { statement: item.statement, confidence: item.confidence, embedding: vector, note: item.note || null, source: 'reflection' },
      )
      changes.hypotheses.push({ hypothesis, change: 'created' })
      continue
    }
    const target = inPlay.hypotheses[labelIndex(item.ref, 'H')]
    if (!target) continue
    const verified = await verifyEvidence(item.evidence, evidenceContext)
    const qualifying = newQualifyingEvidence(item.action, verified, target.statement, await usedEvidence(deps.db, target.id))
    if (qualifying.length === 0) {
      deps.log?.info({ hypothesisId: target.id, action: item.action, evidence: verified }, 'hypothesis change refused: no new independent evidence')
      continue
    }
    const kind = KIND_BY_ACTION[item.action]
    // The same verdict on the same hypothesis in the same session adds nothing.
    const repeated = await deps.db.query(
      `SELECT 1 FROM hypothesis_events WHERE hypothesis_id = $1 AND session_id = $2 AND kind = $3 LIMIT 1`,
      [target.id, session.id, kind],
    )
    if (kind !== 'revised' && (repeated.rowCount ?? 0) > 0) continue
    const revised = item.action === 'revise' && item.statement.length >= MIN_TEXT ? item.statement : null
    // A revision must actually change the wording.
    if (item.action === 'revise' && (!revised || same(revised, target.statement))) continue
    // Relation (Etapa 3.3): evidence with valid provenance must also say what the change claims.
    let justification: Evidence[] = verified
    if (item.action === 'support' || item.action === 'challenge') {
      const checks: MemoryChanges['checks'] = []
      justification = []
      // Lines of the same video cited next to each other are one passage: judged together.
      for (const group of passages(qualifying)) {
        const check = await checkRelation(deps, { session, hypothesis: target, action: item.action, evidence: group.evidence, evidenceContext })
        if (!check) continue
        checks.push(check)
        if (check.justified) justification.push(...group.parts.map((e) => ({ ...e, relation: effectiveRelation(check), relationRationale: check.rationale })))
      }
      changes.checks.push(...checks)
      if (justification.length === 0) {
        deps.log?.info(
          { hypothesisId: target.id, action: item.action, relations: checks.map((c) => ({ quote: c.evidence.quote, relation: c.relation, confidence: c.confidence })) },
          'hypothesis change refused: the verified evidence does not say what the change claims',
        )
        continue
      }
    }
    const updated = await changeHypothesis(
      deps.db,
      session.userId,
      target.id,
      {
        kind,
        statement: revised,
        ...(item.confidence !== null ? { confidence: item.confidence } : {}),
        note: item.note || null,
        source: 'reflection',
        embedding: revised ? await embed(revised) : null,
        evidence: justification,
      },
      origin,
    )
    if (updated) changes.hypotheses.push({ hypothesis: updated, change: kind })
  }

  for (const item of reflection.open_questions) {
    if (item.action === 'open') {
      if (item.question.length < MIN_TEXT) continue
      const inPlayed = inPlay.openQuestions.find((q) => same(q.question, item.question))
      if (inPlayed) {
        changes.questionDecisions.push({ question: item.question, decision: 'duplicate', earlierId: inPlayed.id, earlierStatus: inPlayed.status, earlierVideoId: inPlayed.videoId, similarity: 1 })
        continue
      }
      const vector = await embed(item.question)
      // Open, resolved or dismissed, in any video: a question the user already has is not asked
      // again, unless they deliberately bring a settled doubt back (pre-dogfood).
      const similar = await similarQuestions(deps.db, session.userId, { text: item.question, embedding: vector }, MEMORY_THRESHOLDS.duplicate)
      const novelty = questionNovelty(similar, reopensQuestion(context.userText ?? ''))
      const earlier = novelty.decision === 'new' ? null : novelty.of
      changes.questionDecisions.push({
        question: item.question,
        decision: novelty.decision,
        earlierId: earlier?.id ?? null,
        earlierStatus: earlier?.status ?? null,
        earlierVideoId: earlier?.videoId ?? null,
        similarity: earlier ? Math.round(earlier.similarity * 1000) / 1000 : null,
      })
      if (novelty.decision === 'duplicate') {
        deps.log?.info({ question: item.question, earlier: earlier?.id, status: earlier?.status }, 'open question not created: the user already has it')
        continue
      }
      const question = await createOpenQuestion(deps.db, {
        userId: session.userId,
        sessionId: session.id,
        videoId: session.videoId,
        threadId: context.threadId,
        timestampMs: context.positionMs,
        question: item.question,
        embedding: vector,
        reopensId: earlier?.id ?? null,
      })
      changes.questions.push({ question, change: novelty.decision === 'reopened' ? 'reopened' : 'opened' })
      continue
    }
    const target = inPlay.openQuestions[labelIndex(item.ref, 'Q')]
    if (!target) continue
    const resolved = await setOpenQuestionStatus(deps.db, session.userId, target.id, 'resolved', item.resolution)
    if (resolved) changes.questions.push({ question: resolved, change: 'resolved' })
  }

  for (const item of reflection.memories) {
    if (item.content.length < 12) continue
    if (item.kind !== 'user_request' && item.importance < MIN_IMPORTANCE) continue
    const importance = item.kind === 'user_request' ? Math.max(item.importance, 0.9) : item.importance
    const scope = item.scope === 'global' ? { scope: 'global' as const } : { scope: 'video' as const, scopeId: session.videoId }
    const vector = await embed(item.content)
    if (vector) {
      const [duplicate] = await deps.memory.semanticSearch({
        userId: session.userId,
        embedding: vector,
        scopes: [scope],
        k: 1,
        minSimilarity: MEMORY_THRESHOLDS.duplicate,
      })
      if (duplicate) {
        await deps.memory.updateMemory({ id: duplicate.id, userId: session.userId, importance: Math.max(duplicate.importance, importance) })
        changes.memories.push({ memory: { ...duplicate, importance: Math.max(duplicate.importance, importance) }, merged: true })
        continue
      }
    }
    // Only a verified quote makes a memory "from the video" or "from the user" (ADR-017). The
    // memory belongs to this video, so only this video's transcript can make it "from the video".
    const [originCheck] = await verifyEvidence([item.origin], { ...evidenceContext, otherVideos: [] })
    const memoryOrigin =
      originCheck?.independent && (originCheck.source === 'video_transcript' || originCheck.source === 'user_statement')
        ? originCheck.source
        : 'assistant_statement'
    const memory = await deps.memory.saveMemory({
      userId: session.userId,
      origin: memoryOrigin,
      scope: scope.scope,
      scopeId: scope.scope === 'video' ? session.videoId : null,
      memoryType: item.kind,
      content: item.content,
      importance,
      sourceSessionId: session.id,
      sourceVideoId: session.videoId,
      sourceTimestampMs: context.positionMs,
    })
    changes.memories.push({ memory, merged: false })
  }
  return changes
}

/**
 * Evidence as the relation check reads it (Etapa 3.3 validation: the reflection quoted one sentence
 * as two lines, and each line alone said too little). Transcript quotes of the same video within
 * one citable span become one passage, the video's own continuous words; everything else is
 * checked on its own. Nothing but the cited lines is added.
 */
export function passages(evidence: readonly Evidence[]): { evidence: Evidence; parts: Evidence[] }[] {
  const groups: { evidence: Evidence; parts: Evidence[]; span: { fromMs: number; toMs: number } | null }[] = []
  for (const e of evidence) {
    const span = e.source === 'video_transcript' && e.ref ? citedSpan(e.ref) : null
    const group = span
      ? groups.find(
          (g) =>
            g.span &&
            g.evidence.videoId === e.videoId &&
            Math.max(g.span.toMs, span.toMs) - Math.min(g.span.fromMs, span.fromMs) <= MAX_CITED_SPAN_MS,
        )
      : undefined
    if (!group || !group.span || !span) {
      groups.push({ evidence: e, parts: [e], span })
      continue
    }
    group.parts.push(e)
    group.span = { fromMs: Math.min(group.span.fromMs, span.fromMs), toMs: Math.max(group.span.toMs, span.toMs) }
    group.evidence = {
      ...group.evidence,
      ref: `${formatTimestamp(group.span.fromMs)}–${formatTimestamp(group.span.toMs)}`,
      quote: [...group.parts].sort((a, b) => (citedSpan(a.ref ?? '')?.fromMs ?? 0) - (citedSpan(b.ref ?? '')?.fromMs ?? 0)).map((p) => p.quote).join(' '),
    }
  }
  return groups.map(({ evidence: combined, parts }) => ({ evidence: combined, parts }))
}

/**
 * One relation check (Etapa 3.3): an earlier verdict on the same evidence and wording is reused
 * (the same evidence is judged once); otherwise the source's own words go to the judge, and the
 * verdict is recorded. Anything that cannot be checked fails closed: no check, no change.
 */
async function checkRelation(
  deps: {
    db: Queryable
    log?: { warn?: (details: object, message: string) => void }
    relation?: { judge: RelationJudge; model: string } | null
  },
  args: { session: StudySession; hypothesis: Hypothesis; action: 'support' | 'challenge'; evidence: Evidence; evidenceContext: EvidenceContext },
): Promise<MemoryChanges['checks'][number] | null> {
  const { hypothesis, action, evidence } = args
  const base = { hypothesisId: hypothesis.id, statement: hypothesis.statement, action, evidence }
  const earlier = await earlierCheck(deps.db, hypothesis.id, hypothesis.statement, evidence)
  if (earlier) return { ...base, ...earlier, justified: justifies(action, earlier), cached: true }
  if (!deps.relation) return null
  const source = await evidenceSource(deps.db, evidence, args.evidenceContext)
  if (!source) return null
  const input: RelationInput = {
    hypothesis: { statement: hypothesis.statement, status: hypothesis.status },
    evidence: { text: source.text, source: evidence.source, videoTitle: source.videoTitle, span: source.span },
  }
  try {
    const { verdict, usage, ms } = await deps.relation.judge(input)
    const check = { ...base, ...verdict, evidenceText: source.text, model: deps.relation.model, justified: justifies(action, verdict), cached: false }
    await recordCheck(deps.db, check, args.session.id)
    return { ...check, usage, ms }
  } catch (error) {
    deps.log?.warn?.({ err: error, hypothesisId: hypothesis.id }, 'evidence relation check failed; no change')
    return null
  }
}

/** The source's own words for a verified piece of evidence: transcript lines, the memory, the user's message. */
async function evidenceSource(
  db: Queryable,
  evidence: Evidence,
  context: EvidenceContext,
): Promise<{ text: string; videoTitle: string | null; span: { fromMs: number; toMs: number } | null } | null> {
  switch (evidence.source) {
    case 'video_transcript': {
      const span = evidence.ref ? citedSpan(evidence.ref) : null
      const videoId = evidence.videoId ?? context.videoId
      if (!span || !videoId) return null
      const around = await listSegments(db, videoId, { fromMs: Math.max(0, span.fromMs - TRANSCRIPT_WINDOW_MS), toMs: span.toMs + TRANSCRIPT_WINDOW_MS })
      // Several lines cited together (a range): exactly those lines, first to last, when they hold
      // the quote; otherwise, as for a single citation, the shortest run of lines that does.
      const cited = span.toMs > span.fromMs ? around.filter((line) => line.startMs >= span.fromMs - 1_000 && line.startMs <= span.toMs + 1_000) : []
      const holds = cited.length > 0 && coverage(evidence.quote, cited.map((line) => line.text).join(' ')) >= QUOTE_MATCH
      const lines = holds ? cited : quotedLines(evidence.quote, around, span.fromMs)
      const first = lines[0]
      const last = lines.at(-1)
      if (!first || !last) return null
      const { rows } = await db.query<{ title: string }>('SELECT title FROM videos WHERE id = $1', [videoId])
      return {
        text: lines.map((line) => `[${formatTimestamp(line.startMs)}] ${line.text}`).join('\n'),
        videoTitle: rows[0]?.title ?? null,
        span: { fromMs: first.startMs, toMs: last.startMs },
      }
    }
    case 'video_memory': {
      const entry = context.memories.find((m) => m.label.toUpperCase() === evidence.ref?.trim().toUpperCase())
      return entry ? { text: entry.memory.content, videoTitle: null, span: null } : null
    }
    case 'user_statement': {
      const said = context.userTexts.find((text) => coverage(evidence.quote, text) >= QUOTE_MATCH)
      return said ? { text: said, videoTitle: null, span: null } : null
    }
    case 'external_source':
    case 'assistant_statement':
      return null
  }
}

/** Makes a reasoning thread recallable by meaning (spec §42 "earlier conversations"). */
export async function embedThread(
  deps: { db: Queryable; embeddings: EmbeddingProvider | null },
  thread: { id: string; title: string; summary: string },
): Promise<void> {
  if (!deps.embeddings) return
  const [vector] = await deps.embeddings.embed([`${thread.title}: ${thread.summary}`])
  if (vector) await deps.db.query('UPDATE threads SET embedding = $2::vector WHERE id = $1', [thread.id, toVectorLiteral(vector)])
}

/** Fills embeddings missing because no key was configured when the rows were written. */
export async function backfillLongMemory(deps: { db: Queryable; embeddings: EmbeddingProvider | null }): Promise<number> {
  if (!deps.embeddings) return 0
  let total = 0
  const tables = [
    { table: 'hypotheses', text: 'statement' },
    { table: 'open_questions', text: 'question' },
    { table: 'threads', text: "title || ': ' || summary" },
  ] as const
  for (const { table, text } of tables) {
    for (;;) {
      const { rows } = await deps.db.query<{ id: string; text: string }>(
        `SELECT id, ${text} AS text FROM ${table} WHERE embedding IS NULL AND length(${text}) > 0 LIMIT 64`,
      )
      if (rows.length === 0) break
      const vectors = await deps.embeddings.embed(rows.map((row) => row.text))
      await deps.db.query(
        `UPDATE ${table} AS t SET embedding = u.embedding::vector FROM unnest($1::uuid[], $2::text[]) AS u(id, embedding) WHERE t.id = u.id`,
        [rows.map((row) => row.id), vectors.map((vector) => toVectorLiteral(vector))],
      )
      total += rows.length
    }
  }
  return total
}
