import { formatTimestamp } from '@lens/domain'
import type { Hypothesis, Memory, OpenQuestion } from '@lens/schemas'
import { RETRIEVAL_POLICY, type RetrievalPolicy } from '../../config/ai'
import { coverage } from '../memory/evidence'
import type { ContextScope, PriorStudyItem } from '../memory/prior-study'
import type { MemoryHit } from '../memory/store'
import type { ChunkHit } from '../retrieval/transcript'

/**
 * Context selection (Etapa 3.1, 3.2): what retrieval found is not all sent to the model. A result
 * must be strong on its own and close to the best one; near-duplicates and what the temporal
 * window already carries are dropped; each kind has a small budget. Other videos pass a higher
 * bar, give way to the current video when it answers as well, and share their own small budget.
 * Every decision is traced.
 */
export type DiscardReason =
  | 'low_score'
  | 'redundant'
  | 'provenance_not_useful'
  | 'context_budget'
  | 'temporally_irrelevant'
  | 'current_video_preferred'
  | 'cross_video_budget'

export interface TraceItem {
  kind: 'transcript' | 'memory' | 'hypothesis' | 'open_question' | 'thread'
  /** "39:58–40:36" for a chunk, the id for anything else. */
  ref: string
  score: number
  scope?: ContextScope
  /** The video it comes from, when that is not the current one. */
  videoId?: string | null
  /** Memory provenance (ADR-017), so the trace shows why it can or cannot be evidence. */
  origin?: Memory['origin'] | null
  /** Rough size in the model input (characters / 4). */
  tokenEstimate?: number
  reason?: DiscardReason
  detail?: string
}

export interface RetrievalTrace {
  /** What was searched: the question as asked, its referent (a pure "isso"), or nothing. */
  query: 'question' | 'referent' | 'none'
  retrieved: number
  selected: TraceItem[]
  discarded: TraceItem[]
  /**
   * A short follow-up (pre-dogfood): the conversation's own hypotheses and questions, since its
   * last message with a subject, came first.
   */
  continuity?: {
    anchorMessageId: string
    hypotheses: string[]
    openQuestions: string[]
    /** The previous reflection was still running when this turn gathered its context (dogfood RC). */
    pending: boolean
    /** "anchor": the video had moved away, so the transcript is the one around the anchor's moment. */
    window: 'anchor' | 'current'
  }
}

type Scored<T> = T & { similarity: number }

/** What was found in other videos the user studied (Etapa 3.2 layer 5). */
export interface CrossCandidates {
  passages: readonly PriorStudyItem[]
  /** Memories and threads of other videos. */
  items: readonly PriorStudyItem[]
  hypotheses: readonly Scored<Hypothesis>[]
  openQuestions: readonly Scored<OpenQuestion>[]
}

export interface SelectionInput {
  window: { fromMs: number; toMs: number }
  /** This session and video, to say which layer each item belongs to. */
  here?: { sessionId: string; videoId: string }
  transcript: readonly ChunkHit[]
  memories: readonly MemoryHit[]
  hypotheses: readonly (Hypothesis & { similarity?: number })[]
  openQuestions: readonly (OpenQuestion & { similarity?: number })[]
  /** Threads of earlier sessions of this video (layer 4). */
  earlierThreads?: readonly PriorStudyItem[]
  cross?: CrossCandidates
  /** The user asked about earlier study ("lembra daquela aula…"): a wider net, still traced. */
  recall?: boolean
}

export interface Selection {
  transcript: ChunkHit[]
  memories: MemoryHit[]
  /** This video's, plus those of other videos that passed the cross-video policy. */
  hypotheses: (Hypothesis & { similarity?: number })[]
  openQuestions: (OpenQuestion & { similarity?: number })[]
  /** Passages, memories and threads of earlier study, with provenance. */
  priorStudy: PriorStudyItem[]
  trace: Omit<RetrievalTrace, 'query'>
}

const span = (hit: Pick<ChunkHit, 'startMs' | 'endMs'>) => `${formatTimestamp(hit.startMs)}–${formatTimestamp(hit.endMs)}`
const round = (score: number) => Math.round(score * 1000) / 1000
export const tokenEstimate = (text: string) => Math.ceil(text.length / 4)

function overlapShare(a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }): number {
  const overlap = Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs)
  return overlap <= 0 ? 0 : overlap / Math.max(1, Math.min(a.endMs - a.startMs, b.endMs - b.startMs))
}

const sameText = (a: string, b: string, share: number) => coverage(a, b) >= share || coverage(b, a) >= share
const passageSpan = (entry: { prior?: PriorStudyItem }) => ({ startMs: entry.prior?.startMs ?? 0, endMs: entry.prior?.endMs ?? 0 })

/** One cross-video candidate, whatever its kind, as the policy sees it. */
interface CrossEntry {
  modality: 'passage' | 'item'
  trace: TraceItem
  text: string
  similarity: number
  videoId: string | null
  prior?: PriorStudyItem
  hypothesis?: Scored<Hypothesis>
  question?: Scored<OpenQuestion>
}

/** Keeps few strong results: above the floor, near the best, not repeated, within budget. */
export function selectContext(input: SelectionInput, policy: RetrievalPolicy = RETRIEVAL_POLICY): Selection {
  const selected: TraceItem[] = []
  const discarded: TraceItem[] = []

  // Transcript: the temporal window is already in context, so overlapping chunks add nothing.
  const outside = input.transcript.filter((hit) => {
    if (hit.endMs < input.window.fromMs || hit.startMs > input.window.toMs) return true
    discarded.push({
      kind: 'transcript',
      ref: span(hit),
      score: round(hit.similarity),
      scope: 'video',
      tokenEstimate: tokenEstimate(hit.text),
      reason: 'redundant',
      detail: 'already in the temporal window',
    })
    return false
  })
  const bestChunk = Math.max(0, ...outside.map((hit) => hit.similarity))
  const transcript: ChunkHit[] = []
  for (const hit of [...outside].sort((a, b) => b.similarity - a.similarity)) {
    const item: TraceItem = { kind: 'transcript', ref: span(hit), score: round(hit.similarity), scope: 'video', tokenEstimate: tokenEstimate(hit.text) }
    if (hit.similarity < policy.transcript.minSimilarity) discarded.push({ ...item, reason: 'low_score', detail: 'below the floor' })
    else if (hit.similarity < bestChunk - policy.transcript.withinBest) discarded.push({ ...item, reason: 'low_score', detail: 'far below the best result' })
    else if (transcript.some((kept) => overlapShare(kept, hit) > policy.redundantOverlap)) discarded.push({ ...item, reason: 'redundant', detail: 'overlaps a chosen part' })
    else if (transcript.length >= policy.transcript.limit) discarded.push({ ...item, reason: 'context_budget' })
    else {
      transcript.push(hit)
      selected.push(item)
    }
  }

  const memoryScope = (memory: MemoryHit): ContextScope =>
    memory.scope === 'global' ? 'global' : input.here && memory.sourceSessionId === input.here.sessionId ? 'session' : 'video'
  const bestMemory = Math.max(0, ...input.memories.map((memory) => memory.similarity))
  const memories: MemoryHit[] = []
  for (const memory of [...input.memories].sort((a, b) => b.similarity - a.similarity)) {
    const item: TraceItem = {
      kind: 'memory',
      ref: memory.id,
      score: round(memory.similarity),
      scope: memoryScope(memory),
      origin: memory.origin,
      tokenEstimate: tokenEstimate(memory.content),
    }
    const repeats = memories.find((kept) => sameText(kept.content, memory.content, policy.redundantText))
    if (memory.similarity < policy.memories.minSimilarity) discarded.push({ ...item, reason: 'low_score', detail: 'below the floor' })
    else if (memory.similarity < bestMemory - policy.memories.withinBest) discarded.push({ ...item, reason: 'low_score', detail: 'far below the best memory' })
    else if (repeats) discarded.push({ ...item, reason: 'redundant', detail: `says what ${repeats.id} says` })
    else if (memories.length >= policy.memories.limit) discarded.push({ ...item, reason: 'context_budget' })
    else {
      memories.push(memory)
      selected.push(item)
    }
  }

  // Hypotheses and open questions of this video keep their own thresholds; traced for completeness.
  // An item of another video is "here" only because this session touched it.
  const hereScope = (item: { sessionId: string | null; videoId: string | null }): ContextScope =>
    input.here && (item.sessionId === input.here.sessionId || (item.videoId !== null && item.videoId !== input.here.videoId)) ? 'session' : 'video'
  for (const h of input.hypotheses) {
    selected.push({ kind: 'hypothesis', ref: h.id, score: round(h.similarity ?? 0), scope: hereScope(h), tokenEstimate: tokenEstimate(h.statement) })
  }
  for (const q of input.openQuestions) {
    selected.push({ kind: 'open_question', ref: q.id, score: round(q.similarity ?? 0), scope: hereScope(q), tokenEstimate: tokenEstimate(q.question) })
  }

  // Earlier conversations about this video (layer 4).
  const priorStudy: PriorStudyItem[] = []
  const threadRule = input.recall ? { minSimilarity: policy.crossVideo.recall.minSimilarity, limit: policy.earlierThreads.recallLimit } : policy.earlierThreads
  for (const thread of [...(input.earlierThreads ?? [])].sort((a, b) => b.similarity - a.similarity)) {
    const item: TraceItem = { kind: 'thread', ref: thread.id, score: round(thread.similarity), scope: 'video', tokenEstimate: tokenEstimate(thread.text) }
    if (thread.similarity < threadRule.minSimilarity) discarded.push({ ...item, reason: 'low_score', detail: 'below the floor' })
    else if (priorStudy.length >= threadRule.limit) discarded.push({ ...item, reason: 'context_budget' })
    else {
      priorStudy.push(thread)
      selected.push(item)
    }
  }

  const cross = selectCrossVideo(input, policy, {
    bestTranscript: Math.max(0, ...input.transcript.map((hit) => hit.similarity)),
    bestItem: Math.max(0, ...input.memories.map((m) => m.similarity), ...input.hypotheses.map((h) => h.similarity ?? 0), ...input.openQuestions.map((q) => q.similarity ?? 0)),
    memories,
  })
  selected.push(...cross.selected)
  discarded.push(...cross.discarded)

  return {
    transcript: transcript.sort((a, b) => a.startMs - b.startMs),
    memories,
    hypotheses: [...input.hypotheses, ...cross.hypotheses],
    openQuestions: [...input.openQuestions, ...cross.openQuestions],
    priorStudy: [...priorStudy, ...cross.priorStudy],
    trace: { retrieved: selected.length + discarded.length, selected, discarded },
  }
}

/**
 * Layer 5 (Etapa 3.2): other videos enter only above their own floor, close to the best of
 * them, when the current video does not already answer as well, not repeating what was chosen,
 * and within a small shared budget of items and tokens.
 */
function selectCrossVideo(
  input: SelectionInput,
  policy: RetrievalPolicy,
  current: { bestTranscript: number; bestItem: number; memories: readonly MemoryHit[] },
) {
  const rule = policy.crossVideo
  const recall = input.recall ?? false
  const entries: CrossEntry[] = []
  const seen = new Set<string>()
  const add = (entry: CrossEntry) => {
    // The same memory can come from two searches (a global memory of another video).
    if (seen.has(entry.trace.ref)) return
    seen.add(entry.trace.ref)
    entries.push(entry)
  }
  for (const p of input.cross?.passages ?? []) {
    add({
      modality: 'passage',
      text: p.text,
      similarity: p.similarity,
      videoId: p.videoId,
      prior: { ...p },
      trace: { kind: 'transcript', ref: `${p.videoId ?? '?'}@${span({ startMs: p.startMs ?? 0, endMs: p.endMs ?? 0 })}`, score: round(p.similarity), scope: 'cross_video', videoId: p.videoId, origin: 'video_transcript', tokenEstimate: tokenEstimate(p.text) },
    })
  }
  for (const p of input.cross?.items ?? []) {
    add({
      modality: 'item',
      text: p.text,
      similarity: p.similarity,
      videoId: p.videoId,
      prior: { ...p },
      trace: { kind: p.kind === 'thread' ? 'thread' : 'memory', ref: p.id, score: round(p.similarity), scope: 'cross_video', videoId: p.videoId, origin: p.origin, tokenEstimate: tokenEstimate(p.text) },
    })
  }
  for (const h of input.cross?.hypotheses ?? []) {
    add({
      modality: 'item',
      text: h.statement,
      similarity: h.similarity,
      videoId: h.videoId,
      hypothesis: h,
      trace: { kind: 'hypothesis', ref: h.id, score: round(h.similarity), scope: 'cross_video', videoId: h.videoId, tokenEstimate: tokenEstimate(h.statement) },
    })
  }
  for (const q of input.cross?.openQuestions ?? []) {
    add({
      modality: 'item',
      text: q.question,
      similarity: q.similarity,
      videoId: q.videoId,
      question: q,
      trace: { kind: 'open_question', ref: q.id, score: round(q.similarity), scope: 'cross_video', videoId: q.videoId, tokenEstimate: tokenEstimate(q.question) },
    })
  }

  const floor = (modality: CrossEntry['modality']) => (recall ? rule.recall.minSimilarity : modality === 'passage' ? rule.passage.minSimilarity : rule.item.minSimilarity)
  const best = { passage: 0, item: 0 }
  for (const entry of entries) best[entry.modality] = Math.max(best[entry.modality], entry.similarity)
  const budget = recall ? rule.recall : rule.budget

  const selected: TraceItem[] = []
  const discarded: TraceItem[] = []
  const chosen: CrossEntry[] = []
  let tokens = 0
  for (const entry of [...entries].sort((a, b) => b.similarity - a.similarity)) {
    const item = entry.trace
    const preferCurrent = rule.preferCurrent[entry.modality]
    const currentBest = entry.modality === 'passage' ? current.bestTranscript : current.bestItem
    const passages = chosen.filter((c) => c.modality === 'passage')
    const repeats =
      entry.modality === 'passage'
        ? passages.find((c) => c.videoId === entry.videoId && overlapShare(passageSpan(c), passageSpan(entry)) > policy.redundantOverlap)
        : chosen.find((c) => c.modality === 'item' && sameText(c.text, entry.text, policy.redundantText))
    const sameAsCurrent = entry.modality === 'item' ? current.memories.find((m) => sameText(m.content, entry.text, policy.redundantText)) : undefined
    if (entry.similarity < floor(entry.modality)) discarded.push({ ...item, reason: 'low_score', detail: 'below the cross-video floor' })
    else if (!recall && entry.similarity < best[entry.modality] - rule.withinBest) discarded.push({ ...item, reason: 'low_score', detail: 'far below the best cross-video result' })
    else if (!recall && preferCurrent !== null && entry.similarity < currentBest + preferCurrent) {
      discarded.push({ ...item, reason: 'current_video_preferred', detail: `the current video scores ${round(currentBest)}` })
    } else if (sameAsCurrent) {
      discarded.push({ ...item, reason: 'redundant', detail: `says what ${sameAsCurrent.id} of this video says` })
    } else if (repeats) {
      // Near-duplicates collapse into one item, but a second source is never erased.
      const kept = repeats.prior
      if (kept && entry.videoId !== kept.videoId) {
        kept.alsoFrom = [...(kept.alsoFrom ?? []), { videoId: entry.videoId, videoTitle: entry.prior?.videoTitle ?? entry.hypothesis?.videoTitle ?? null, startMs: entry.prior?.startMs ?? null }]
      }
      discarded.push({ ...item, reason: 'redundant', detail: `says what ${repeats.trace.ref} says${kept && entry.videoId !== kept.videoId ? '; kept as a second source' : ''}` })
    } else if (
      chosen.length >= budget.items ||
      tokens + (item.tokenEstimate ?? 0) > budget.tokens ||
      (entry.modality === 'passage' && passages.length >= rule.passage.limit)
    ) {
      discarded.push({ ...item, reason: 'cross_video_budget' })
    } else {
      chosen.push(entry)
      tokens += item.tokenEstimate ?? 0
      selected.push(item)
    }
  }
  return {
    selected,
    discarded,
    priorStudy: chosen.flatMap((c) => (c.prior ? [c.prior] : [])),
    hypotheses: chosen.flatMap((c) => (c.hypothesis ? [c.hypothesis] : [])),
    openQuestions: chosen.flatMap((c) => (c.question ? [c.question] : [])),
  }
}

/**
 * The memories a reflection may cite as evidence: only those whose content came from the video
 * or an external source can ever be independent (ADR-017). The rest would only tempt the model
 * to cite the companion or the user as proof, so they are left out and traced.
 */
export function evidenceMemories(memories: readonly MemoryHit[]): { usable: MemoryHit[]; discarded: TraceItem[] } {
  const usable: MemoryHit[] = []
  const discarded: TraceItem[] = []
  for (const memory of memories) {
    if (memory.origin === 'video_transcript' || memory.origin === 'external_source') usable.push(memory)
    else discarded.push({ kind: 'memory', ref: memory.id, score: round(memory.similarity), origin: memory.origin, reason: 'provenance_not_useful', detail: 'cannot be evidence (ADR-017)' })
  }
  return { usable, discarded }
}
