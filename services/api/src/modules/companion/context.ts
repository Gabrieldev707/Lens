import { formatTimestamp, isShortFollowUp, normalizeUtterance, semanticQuery, topicalWords } from '@lens/domain'
import type { Hypothesis, Message, OpenQuestion, Thread, TranscriptSegment, VideoChapter } from '@lens/schemas'
import type { ModelMessage } from '../../ai/companion-model'
import type { EmbeddingProvider } from '../../ai/embeddings'
import { MEMORY_THRESHOLDS, RETRIEVAL_POLICY } from '../../config/ai'
import type { Queryable } from '../../db/pool'
import { conversationHypotheses, listHypotheses, relevantHypotheses } from '../memory/hypotheses'
import { conversationQuestions, listOpenQuestions, relevantOpenQuestions } from '../memory/open-questions'
import { globalAsPriorStudy, isFromOtherVideo, priorMemories, priorPassages, priorThreads, type PriorStudyItem } from '../memory/prior-study'
import type { MemoryHit, MemoryStore } from '../memory/store'
import { chapterAt, semanticTranscriptSearch, temporalWindow, type ChunkHit, type TemporalWindow } from '../retrieval/transcript'
import { getThread, listMessages } from '../sessions/repository'
import { listSegments } from '../transcripts/repository'
import type { RetrievedPassage } from './reflection'
import { selectContext, tokenEstimate, type RetrievalTrace, type SelectionInput } from './selection'

export interface GatherInput {
  userId: string
  sessionId: string
  videoId: string
  activeThreadId: string | null
  positionMs: number
  text: string
  deictic: boolean
  /** The user refers to earlier study ("lembra daquela aula…", §42): search wider. */
  recall?: boolean
  /** The user message of this turn, excluded from history. */
  currentMessageId: string
  /** How far back the local transcript goes (drift recap looks further back, §27). */
  windowBeforeMs?: number
  /** The previous turn's reflection is still running (dogfood RC): the database lags the conversation. */
  reflectionPending?: boolean
}

export interface GatheredContext {
  window: TemporalWindow
  chapter: VideoChapter | null
  related: ChunkHit[]
  /** Video and global memories relevant to the question (spec §11, §13.1 items 7–8). */
  memories: MemoryHit[]
  /** The user's hypotheses and open questions that bear on this question (§13.1 items 9–10). */
  hypotheses: Hypothesis[]
  openQuestions: OpenQuestion[]
  /**
   * Earlier study (§42, Etapa 3.2): parts, memories and conversations of other videos, and
   * conversations of earlier sessions of this one, with provenance. Empty unless the selection
   * found them relevant, or the user asked.
   */
  priorStudy: PriorStudyItem[]
  /** Whether an explicit recall search ran (so "nothing found" can be said honestly, §65). */
  recallSearched: boolean
  thread: Thread | null
  history: Message[]
  /** A short follow-up continuing the last exchanges (pre-dogfood, dogfood RC); null otherwise. */
  continuity: Continuity | null
  /** What retrieval found and what the selection kept or dropped, and why (Etapa 3.1). */
  trace: RetrievalTrace
  timings: {
    localMs: number
    embeddingMs: number | null
    /** All vector searches, run in parallel (the slower layer sets it). */
    vectorMs: number | null
    /** This video: transcript, memories, hypotheses, questions. */
    currentVideoMs: number | null
    /** Other videos and earlier conversations (Etapa 3.2). */
    crossVideoMs: number | null
    selectionMs: number | null
    totalMs: number
  }
}

const HISTORY_TURNS = 8
/** How much of "what was just said" stands for the referent of a pure pointer ("isso"). */
export const DEICTIC_QUERY_TAIL_MS = 45_000

export function tailText(segments: readonly TranscriptSegment[], positionMs: number, spanMs: number): string {
  return segments
    .filter((s) => s.startMs <= positionMs && s.endMs >= positionMs - spanMs)
    .map((s) => s.text)
    .join(' ')
}

/**
 * Retrieval pipeline of a turn (spec §13.2–§13.5, §32.3). Local lookups run in parallel;
 * one query vector then serves transcript, memories, hypotheses, open questions and
 * prior study, also in parallel.
 */
export async function gatherContext(
  deps: { db: Queryable; embeddings: EmbeddingProvider | null; memory: MemoryStore },
  input: GatherInput,
): Promise<GatheredContext> {
  const started = performance.now()
  // The question keeps its intent (Etapa 3.1): searched as asked unless it is nothing but a
  // pointer ("o que ele quis dizer com isso?"), whose meaning is what was just said. A question
  // known upfront is embedded while the local lookups run.
  const pointerOnly = input.deictic && topicalWords(input.text).length < 2
  const substantive = normalizeUtterance(input.text).split(' ').length > 3
  const asked = !pointerOnly && (substantive || input.deictic || input.recall) ? input.text : null
  const early = deps.embeddings && asked ? settle(timed(deps.embeddings.embed([asked]))) : null

  const windowAround = (positionMs: number) => temporalWindow(deps.db, input.videoId, positionMs, { beforeMs: input.windowBeforeMs ?? 120_000, afterMs: 10_000 })
  const [current, chapter, thread, history] = await Promise.all([
    windowAround(input.positionMs),
    chapterAt(deps.db, input.videoId, input.positionMs),
    input.activeThreadId ? getThread(deps.db, input.activeThreadId) : Promise.resolve(null),
    listMessages(deps.db, input.sessionId, { limit: HISTORY_TURNS + 1, onlyComplete: true }),
  ])
  // A short follow-up ("por quê?") continues the conversation (pre-dogfood, dogfood RC): what it is
  // about is the last exchanges, even while their reflection has not reached the database yet.
  const earlier = history.filter((message) => message.id !== input.currentMessageId).slice(-HISTORY_TURNS)
  const continuity = await conversationContinuity(deps.db, {
    userId: input.userId,
    sessionId: input.sessionId,
    text: input.text,
    history: earlier,
    pending: input.reflectionPending ?? false,
  })
  // What was just discussed happened at the anchor's moment: when the video has moved away from
  // it, that moment is the temporal context (the transcript of "that turn").
  const anchorAt = continuity?.anchorPositionMs ?? null
  const anchorAway = anchorAt !== null && (anchorAt < current.fromMs || anchorAt > current.toMs)
  const window = anchorAway && anchorAt !== null ? await windowAround(anchorAt) : current
  const localMs = performance.now() - started

  let related: ChunkHit[] = []
  let memories: MemoryHit[] = []
  let hypotheses: Hypothesis[] = []
  let openQuestions: OpenQuestion[] = []
  let priorStudy: PriorStudyItem[] = []
  let recallSearched = false
  let embeddingMs: number | null = null
  let vectorMs: number | null = null
  let currentVideoMs: number | null = null
  let crossVideoMs: number | null = null
  let selectionMs: number | null = null
  let trace: RetrievalTrace = { query: 'none', retrieved: 0, selected: [], discarded: [] }

  let embedded: { vector: number[] | undefined; ms: number } | null = null
  let source: RetrievalTrace['query'] = 'none'
  if (early) {
    embedded = await unwrap(early)
    source = 'question'
  } else if (deps.embeddings && pointerOnly) {
    const referent = tailText(window.segments, anchorAway && anchorAt !== null ? anchorAt : input.positionMs, DEICTIC_QUERY_TAIL_MS)
    const query = semanticQuery(input.text, referent)
    if (query.text.trim() !== '') {
      embedded = await timed(deps.embeddings.embed([query.text]))
      source = query.source
    }
  }

  if (embedded) {
    embeddingMs = embedded.ms
    const vector = embedded.vector
    if (vector) {
      const t1 = performance.now()
      // Layers 2–5 (Etapa 3.2): this video and the rest of the user's study are searched
      // separately, in parallel, each with its own candidates; the selection then applies each
      // layer's policy. Nothing is ranked in one global top-k.
      const [here, elsewhere] = await Promise.all([timedLayer(searchHere(deps, input, vector)), timedLayer(searchElsewhere(deps.db, input, vector))])
      vectorMs = performance.now() - t1
      currentVideoMs = here.ms
      crossVideoMs = elsewhere.ms
      const t2 = performance.now()
      const selection = selectContext(await layeredCandidates(deps.db, input, window, here.value, elsewhere.value))
      selectionMs = performance.now() - t2
      related = selection.transcript
      memories = selection.memories
      hypotheses = selection.hypotheses
      openQuestions = selection.openQuestions
      priorStudy = selection.priorStudy
      recallSearched = input.recall ?? false
      trace = { query: source, ...selection.trace }
    }
  } else {
    // Without embeddings, memory still works for this video (less precisely).
    const [hyps, questions] = await Promise.all([
      listHypotheses(deps.db, input.userId, { videoId: input.videoId, statuses: ['open', 'challenged', 'revised'] }),
      listOpenQuestions(deps.db, input.userId, { videoId: input.videoId, statuses: ['open'] }),
    ])
    hypotheses = hyps.slice(0, 3)
    openQuestions = questions.slice(0, 2)
  }

  // Explicit continuity before similarity: the conversation's own hypotheses and questions first,
  // then whatever the searches found (never dropped for them).
  if (continuity) {
    const pinned = new Set([...continuity.hypotheses, ...continuity.openQuestions].map((item) => item.id))
    hypotheses = [...continuity.hypotheses, ...hypotheses.filter((h) => !pinned.has(h.id))]
    openQuestions = [...continuity.openQuestions, ...openQuestions.filter((q) => !pinned.has(q.id))]
    const traced = new Set(trace.selected.map((item) => item.ref))
    const added = [
      ...continuity.hypotheses.map((h) => ({ kind: 'hypothesis' as const, ref: h.id, text: h.statement })),
      ...continuity.openQuestions.map((q) => ({ kind: 'open_question' as const, ref: q.id, text: q.question })),
    ].filter((item) => !traced.has(item.ref))
    trace = {
      ...trace,
      retrieved: trace.retrieved + added.length,
      selected: [...added.map(({ kind, ref, text }) => ({ kind, ref, score: 0, tokenEstimate: tokenEstimate(text), detail: 'conversation continuity' })), ...trace.selected],
      continuity: {
        anchorMessageId: continuity.anchorMessageId,
        hypotheses: continuity.hypotheses.map((h) => h.id),
        openQuestions: continuity.openQuestions.map((q) => q.id),
        pending: continuity.pending,
        window: anchorAway ? 'anchor' : 'current',
      },
    }
  }

  return {
    window,
    chapter,
    related,
    memories,
    hypotheses,
    openQuestions,
    priorStudy,
    recallSearched,
    thread,
    history: earlier,
    continuity,
    trace,
    timings: { localMs, embeddingMs, vectorMs, currentVideoMs, crossVideoMs, selectionMs, totalMs: performance.now() - started },
  }
}

/**
 * How long a conversation stays "the last exchanges": a follow-up after a longer pause is about
 * what is on screen now, not about a line of thought left behind (pre-dogfood).
 */
export const FOLLOW_UP_MAX_GAP_MS = 20 * 60_000
/** At most this many of the conversation's own hypotheses and questions come first. */
const CONTINUITY_LIMIT = 2

export interface Continuity {
  /** The last user message with a subject of its own: the conversation is on it since then. */
  anchorMessageId: string
  /** Where in the video that message was asked. */
  anchorPositionMs: number | null
  /** Persisted hypotheses and questions of the conversation since the anchor (maybe none yet). */
  hypotheses: Hypothesis[]
  openQuestions: OpenQuestion[]
  /**
   * The previous reflection was still running (dogfood RC): what it will create is not here yet,
   * and nothing is invented in its place. The exchanges themselves carry the continuity meanwhile.
   */
  pending: boolean
}

/**
 * Conversation continuity (pre-dogfood). A short follow-up ("por quê?", "como assim?", "e nesse
 * caso?") has no subject of its own and too few words for embeddings to find what it is about: its
 * subject is the last exchanges. Since the last user message that had a subject, the hypotheses and
 * open questions shown to the answers, or touched by their reflections, are what it is about. A
 * clear change of subject is such a message, so an older line of thought never leaks into it; a
 * conversation left long ago does not either.
 *
 * Right after an answer (dogfood RC), its reflection may still be running: the hypothesis it is
 * about to create is not in the database yet, and nothing stands in for it. The follow-up still
 * has the anchor, the exchanges since then (history), the moment they were about, and whatever
 * those answers were shown; when the reflection lands, the persisted state takes over.
 */
export async function conversationContinuity(
  db: Queryable,
  input: { userId: string; sessionId: string; text: string; history: readonly Message[]; pending?: boolean; now?: number },
): Promise<Continuity | null> {
  if (!isShortFollowUp(input.text)) return null
  const last = input.history.at(-1)
  if (!last || (input.now ?? Date.now()) - Date.parse(last.createdAt) > FOLLOW_UP_MAX_GAP_MS) return null
  const anchorIndex = input.history.findLastIndex((message) => message.role === 'user' && !isShortFollowUp(message.text))
  const anchor = input.history[anchorIndex]
  if (!anchor) return null
  const shown = { hypothesis: new Set<string>(), open_question: new Set<string>() }
  for (const message of input.history.slice(anchorIndex)) {
    const selected = (message.metadata as { retrieval?: { selected?: { kind?: string; ref?: string }[] } }).retrieval?.selected ?? []
    for (const item of selected) {
      if ((item.kind === 'hypothesis' || item.kind === 'open_question') && item.ref) shown[item.kind].add(item.ref)
    }
  }
  const since = { sessionId: input.sessionId, at: anchor.createdAt }
  const [hypotheses, openQuestions] = await Promise.all([
    conversationHypotheses(db, input.userId, { ...since, shownIds: [...shown.hypothesis] }, CONTINUITY_LIMIT),
    conversationQuestions(db, input.userId, { ...since, shownIds: [...shown.open_question] }, CONTINUITY_LIMIT),
  ])
  return { anchorMessageId: anchor.id, anchorPositionMs: anchor.videoTimestampMs, hypotheses, openQuestions, pending: input.pending ?? false }
}

type Here = Awaited<ReturnType<typeof searchHere>>
type Elsewhere = Awaited<ReturnType<typeof searchElsewhere>>

/** Candidates of this video (layers 2–4), fetched from floors below the policy's so the trace shows what it drops. */
export async function searchHere(deps: { db: Queryable; memory: MemoryStore }, input: Pick<GatherInput, 'userId' | 'sessionId' | 'videoId' | 'positionMs'>, vector: number[]) {
  const side = { videoId: input.videoId, sessionId: input.sessionId, side: 'here' as const }
  const [transcript, memories, hypotheses, openQuestions] = await Promise.all([
    semanticTranscriptSearch(deps.db, input.videoId, vector, { k: 8, minSimilarity: RETRIEVAL_POLICY.transcript.minSimilarity, positionMs: input.positionMs }),
    deps.memory.semanticSearch({
      userId: input.userId,
      embedding: vector,
      scopes: [{ scope: 'video', scopeId: input.videoId }, { scope: 'global' }],
      k: 6,
      minSimilarity: MEMORY_THRESHOLDS.contextRecall,
    }),
    relevantHypotheses(deps.db, input.userId, vector, { k: 3, minSimilarity: MEMORY_THRESHOLDS.contextRecall, side }),
    relevantOpenQuestions(deps.db, input.userId, vector, { k: 2, minSimilarity: MEMORY_THRESHOLDS.contextRecall, side }),
  ])
  return { transcript, memories, hypotheses, openQuestions }
}

/** How many candidates each search of other videos returns; the policy keeps at most a few. */
const ELSEWHERE_K = 6
/** Below this nothing is ever kept, not even on explicit recall: not worth carrying to the selection. */
const ELSEWHERE_FETCH_FLOOR = 0.2

/** Candidates of other videos (layer 5) and conversations of earlier sessions (layer 4). */
export async function searchElsewhere(db: Queryable, input: Pick<GatherInput, 'userId' | 'sessionId' | 'videoId'>, vector: number[]) {
  const side = { videoId: input.videoId, sessionId: input.sessionId, side: 'elsewhere' as const }
  const keep = <T extends { similarity: number }>(items: T[]) => items.filter((item) => item.similarity >= ELSEWHERE_FETCH_FLOOR)
  const [passages, memories, threads, hypotheses, openQuestions] = await Promise.all([
    priorPassages(db, input.userId, vector, { excludeVideoId: input.videoId, k: ELSEWHERE_K }),
    priorMemories(db, input.userId, vector, { excludeVideoId: input.videoId, k: ELSEWHERE_K }),
    priorThreads(db, input.userId, vector, { videoId: input.videoId, excludeSessionId: input.sessionId, k: ELSEWHERE_K }),
    relevantHypotheses(db, input.userId, vector, { k: 3, minSimilarity: ELSEWHERE_FETCH_FLOOR, side }),
    relevantOpenQuestions(db, input.userId, vector, { k: 2, minSimilarity: ELSEWHERE_FETCH_FLOOR, side }),
  ])
  return { passages: keep(passages), memories: keep(memories), threads: keep(threads), hypotheses, openQuestions }
}

/**
 * Puts each candidate in its layer: a global memory whose content came from another video is
 * prior study of that video; earlier conversations of this video are layer 4, of others layer 5.
 */
export async function layeredCandidates(
  db: Queryable,
  input: Pick<GatherInput, 'sessionId' | 'videoId' | 'recall'>,
  window: { fromMs: number; toMs: number },
  here: Here,
  elsewhere: Elsewhere,
): Promise<SelectionInput> {
  const fromOther = here.memories.filter((m) => isFromOtherVideo(m, input.videoId))
  return {
    window,
    here: { sessionId: input.sessionId, videoId: input.videoId },
    transcript: here.transcript,
    memories: here.memories.filter((m) => !fromOther.includes(m)),
    hypotheses: here.hypotheses,
    openQuestions: here.openQuestions,
    earlierThreads: elsewhere.threads.filter((t) => t.scope === 'video'),
    cross: {
      passages: elsewhere.passages,
      items: [...(await globalAsPriorStudy(db, fromOther)), ...elsewhere.memories, ...elsewhere.threads.filter((t) => t.scope === 'cross_video')],
      hypotheses: elsewhere.hypotheses,
      openQuestions: elsewhere.openQuestions,
    },
    recall: input.recall ?? false,
  }
}

async function timedLayer<T>(work: Promise<T>): Promise<{ value: T; ms: number }> {
  const t0 = performance.now()
  const value = await work
  return { value, ms: performance.now() - t0 }
}

/** The chosen parts of the video, line by line, for the reflection to quote (Etapa 3.1). */
export async function retrievedPassages(db: Queryable, videoId: string, hits: readonly ChunkHit[]): Promise<RetrievedPassage[]> {
  return Promise.all(
    hits.map(async (hit) => ({
      sourceType: 'video_transcript' as const,
      videoId,
      startMs: hit.startMs,
      endMs: hit.endMs,
      similarity: hit.similarity,
      lines: await listSegments(db, videoId, { fromMs: hit.startMs, toMs: hit.endMs }),
    })),
  )
}

/** Parts of other videos the selection chose, line by line, for the reflection to quote (Etapa 3.2). */
export async function otherVideoPassages(db: Queryable, prior: readonly PriorStudyItem[]): Promise<RetrievedPassage[]> {
  const passages = prior.filter((p) => p.kind === 'passage' && p.scope === 'cross_video' && p.videoId !== null && p.startMs !== null && p.endMs !== null)
  return Promise.all(
    passages.map(async (p) => ({
      sourceType: 'video_transcript' as const,
      videoId: p.videoId ?? '',
      videoTitle: p.videoTitle,
      startMs: p.startMs ?? 0,
      endMs: p.endMs ?? 0,
      similarity: p.similarity,
      lines: await listSegments(db, p.videoId ?? '', { fromMs: p.startMs ?? 0, toMs: p.endMs ?? 0 }),
    })),
  )
}

async function timed<T>(work: Promise<T[]>): Promise<{ vector: T | undefined; ms: number }> {
  const t0 = performance.now()
  const [vector] = await work
  return { vector, ms: performance.now() - t0 }
}

/** Holds a promise started early without an unhandled rejection; `unwrap` rethrows its error. */
function settle<T>(work: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return work.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
}

async function unwrap<T>(settled: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>): Promise<T> {
  const result = await settled
  if (!result.ok) throw result.error
  return result.value
}

const HISTORY_CHARS = 1_500

/** Recent turns as model messages; user turns carry the video time they were asked at. */
export function historyToModelMessages(history: readonly Message[]): ModelMessage[] {
  return history.map((message) => {
    const text = message.text.length > HISTORY_CHARS ? `${message.text.slice(0, HISTORY_CHARS)}…` : message.text
    if (message.role === 'assistant') return { role: 'assistant', content: text }
    const at = message.videoTimestampMs !== null ? `(at ${formatTimestamp(message.videoTimestampMs)}) ` : ''
    return { role: 'user', content: `${at}${text}` }
  })
}
