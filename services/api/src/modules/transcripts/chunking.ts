import type { RawSegment } from './segments'

/**
 * Spec §8.3: semantic sentence boundaries where possible, ~20–60 s per chunk, small
 * overlap, timing preserved for seek-to-source. Auto-generated captions usually lack
 * punctuation, so pauses in speech count as boundaries too.
 */
export interface ChunkingOptions {
  targetMs: number
  minMs: number
  maxMs: number
  overlapMs: number
  /** Silence between lines that counts as a boundary. */
  pauseMs: number
}

export const DEFAULT_CHUNKING: ChunkingOptions = {
  targetMs: 35_000,
  minMs: 20_000,
  maxMs: 60_000,
  overlapMs: 5_000,
  // Word-level ASR phrases end ~350 ms after their last word onset, so a real pause of
  // ≥ 0.8 s between onsets shows up as a gap of ≥ ~0.45 s.
  pauseMs: 400,
}

export interface TranscriptChunkDraft {
  seq: number
  startMs: number
  endMs: number
  text: string
  tokenEstimate: number
  /** Index into the chapters passed in, when the chunk falls inside one. */
  chapterIndex: number | null
}

const SENTENCE_END = /[.!?…]["'”’)\]]*$/

export function chunkSegments(
  segments: readonly RawSegment[],
  chapterStarts: readonly number[] = [],
  options: ChunkingOptions = DEFAULT_CHUNKING,
): TranscriptChunkDraft[] {
  const groups = groupSegments(segments, chapterStarts, options)
  return groups.map((group, index) => {
    const previous = groups[index - 1]
    const overlap = previous ? overlapTail(previous, options.overlapMs) : []
    const members = [...overlap, ...group]
    const first = members[0]
    const last = members.at(-1)
    const text = members.map((segment) => segment.text).join(' ')
    const coreStart = group[0]?.startMs ?? 0
    return {
      seq: index,
      startMs: first?.startMs ?? 0,
      endMs: last?.endMs ?? 0,
      text,
      tokenEstimate: Math.ceil(text.length / 4),
      chapterIndex: chapterIndexAt(chapterStarts, coreStart),
    }
  })
}

/** Non-overlapping groups of consecutive segments, cut at boundaries and chapter starts. */
function groupSegments(
  segments: readonly RawSegment[],
  chapterStarts: readonly number[],
  options: ChunkingOptions,
): RawSegment[][] {
  const groups: RawSegment[][] = []
  let current: RawSegment[] = []

  const flush = (upTo = current.length) => {
    if (upTo > 0) groups.push(current.slice(0, upTo))
    current = current.slice(upTo)
  }
  const span = (list: RawSegment[], count = list.length) =>
    count === 0 ? 0 : (list[count - 1]?.endMs ?? 0) - (list[0]?.startMs ?? 0)

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]
    if (!segment) continue
    const head = current[0]
    if (head && crossesChapter(chapterStarts, head.startMs, segment.startMs)) flush()

    current.push(segment)
    const next = segments[i + 1]
    const atBoundary =
      !next || SENTENCE_END.test(segment.text) || next.startMs - segment.endMs >= options.pauseMs

    const duration = span(current)
    if (duration >= options.maxMs) {
      // Too long: cut at the last boundary that still leaves a reasonable chunk.
      let cut = current.length
      for (let j = current.length - 1; j > 0; j--) {
        const candidate = current[j - 1]
        const after = current[j]
        if (!candidate || !after) continue
        const isBoundary = SENTENCE_END.test(candidate.text) || after.startMs - candidate.endMs >= options.pauseMs
        if (isBoundary && span(current, j) >= options.minMs) {
          cut = j
          break
        }
      }
      flush(cut)
    } else if (duration >= options.targetMs && atBoundary) {
      flush()
    }
  }
  flush()

  // A short tail reads better merged into its predecessor.
  const last = groups.at(-1)
  const beforeLast = groups.at(-2)
  if (last && beforeLast && span(last) < options.minMs / 2) {
    const merged = [...beforeLast, ...last]
    const sameChapter = !crossesChapter(chapterStarts, beforeLast[0]?.startMs ?? 0, last[0]?.startMs ?? 0)
    if (sameChapter && span(merged) <= options.maxMs * 1.25) groups.splice(-2, 2, merged)
  }
  return groups
}

function overlapTail(group: readonly RawSegment[], overlapMs: number): RawSegment[] {
  const end = group.at(-1)?.endMs ?? 0
  const tail: RawSegment[] = []
  for (let i = group.length - 1; i >= 0; i--) {
    const segment = group[i]
    if (!segment || segment.startMs < end - overlapMs) break
    tail.unshift(segment)
  }
  // Never let the overlap swallow the whole previous chunk.
  return tail.length === group.length ? tail.slice(1) : tail
}

function crossesChapter(chapterStarts: readonly number[], fromMs: number, toMs: number): boolean {
  return chapterStarts.some((start) => start > fromMs && start <= toMs)
}

function chapterIndexAt(chapterStarts: readonly number[], ms: number): number | null {
  let index: number | null = null
  chapterStarts.forEach((start, i) => {
    if (start <= ms) index = i
  })
  return index
}
