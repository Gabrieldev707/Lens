import { parseTimestamp } from '@lens/domain'
import type { Evidence, EvidenceSource, Memory } from '@lens/schemas'
import type { Queryable } from '../../db/pool'

/**
 * Evidence provenance for hypotheses (ADR-017). The model says where each piece of evidence
 * comes from; the server checks it against the transcript, the memories that were in play
 * and the user's own words, and never trusts the claim itself. A hypothesis changes status
 * only on verified evidence from outside the companion's own reasoning.
 */
export interface EvidenceClaim {
  source: EvidenceSource
  ref: string | null
  quote: string
}

export type HypothesisAction = 'support' | 'challenge' | 'revise' | 'retire'

export interface EvidenceContext {
  /** The session's video, recorded on the evidence its transcript verifies. */
  videoId?: string
  /** Transcript text of the session's video between two timestamps (window padding included). */
  transcriptBetween: (fromMs: number, toMs: number) => Promise<string>
  /**
   * Parts of other videos the user studied that were selected and shown to the reflection
   * (Etapa 3.2), labeled X1, X2… A quote from one is checked against that video's transcript and
   * keeps pointing at that video. Nothing else of another video can ever verify.
   */
  otherVideos?: readonly OtherVideoPassage[]
  /** Memories shown to the reflection, with the labels it saw (M1, M2…). */
  memories: readonly { label: string; memory: Pick<Memory, 'id' | 'origin' | 'content'> }[]
  /** What the user actually wrote in the exchanges under reflection. */
  userTexts: readonly string[]
}

export interface OtherVideoPassage {
  label: string
  videoId: string
  startMs: number
  endMs: number
  transcriptBetween: (fromMs: number, toMs: number) => Promise<string>
}

/** Share of a quote's words that must appear in its claimed source. */
export const QUOTE_MATCH = 0.6
/** Shorter quotes are too weak to verify anything. */
const MIN_QUOTE_WORDS = 3
/** How far from the cited timestamp the quoted words may be. */
export const TRANSCRIPT_WINDOW_MS = 20_000
/** Two pieces of evidence this similar are the same evidence, however often repeated. */
const SAME_EVIDENCE = 0.8
/** A cited range may cover a few lines, never a large part of the video. */
export const MAX_CITED_SPAN_MS = 60_000

/**
 * The timestamps a ref cites, in the forms the reflection sees and writes: "43:30",
 * "[43:30]", "43:30-43:41", "[43:30]–[43:41]" (Etapa 2 revalidation: a real quote spanning
 * three lines was refused because the ref was "[43:30]-[43:41]").
 */
export function citedSpan(ref: string): { fromMs: number; toMs: number } | null {
  const stamps = citedTimestamps(ref)
  if (stamps.length === 0) return null
  const fromMs = Math.min(...stamps)
  const toMs = Math.max(...stamps)
  return toMs - fromMs <= MAX_CITED_SPAN_MS ? { fromMs, toMs } : null
}

/** Every timestamp written in a text, bracketed or not ("43:30", "[43:30]", "1:02:03"). */
export function citedTimestamps(text: string): number[] {
  return [...text.matchAll(/(?:\d{1,2}:)?\d{1,3}:\d{2}/g)]
    .map((match) => parseTimestamp(match[0]))
    .filter((ms): ms is number => ms !== null)
}

export function words(text: string): Set<string> {
  return new Set(
    text
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 3),
  )
}

/** Share of `part`'s words found in `whole`. */
export function coverage(part: string, whole: string): number {
  const partWords = words(part)
  if (partWords.size === 0) return 0
  const wholeWords = words(whole)
  let found = 0
  for (const word of partWords) if (wholeWords.has(word)) found++
  return found / partWords.size
}

export const quotable = (quote: string) => words(quote).size >= MIN_QUOTE_WORDS

/** Checks each claimed piece of evidence against where it says it comes from. */
export async function verifyEvidence(claims: readonly EvidenceClaim[], context: EvidenceContext): Promise<Evidence[]> {
  const verified: Evidence[] = []
  for (const claim of claims) {
    const quote = claim.quote.trim()
    let independent = false
    let videoId: string | undefined
    switch (claim.source) {
      case 'video_transcript': {
        const found = await verifyTranscriptQuote(claim.ref, quote, context)
        independent = found !== null
        videoId = found ?? undefined
        break
      }
      case 'video_memory': {
        // Only a memory that itself came from the video is independent of the companion.
        const entry = context.memories.find((m) => m.label.toUpperCase() === claim.ref?.trim().toUpperCase())
        independent = entry !== undefined && (entry.memory.origin === 'video_transcript' || entry.memory.origin === 'external_source')
        break
      }
      case 'user_statement':
        // "Independent" here means: the user really said it.
        independent = quotable(quote) && context.userTexts.some((text) => coverage(quote, text) >= QUOTE_MATCH)
        break
      case 'external_source':
        // V1 consults no external sources, so none can be verified.
        independent = false
        break
      case 'assistant_statement':
        // The companion's own words are never evidence for the user's hypothesis.
        independent = false
        break
    }
    verified.push({ source: claim.source, ref: claim.ref, quote, independent, ...(videoId && independent ? { videoId } : {}) })
  }
  return verified
}

/**
 * Which video's transcript says the quote at the cited time: the session's video first, then a
 * part of another video shown to the reflection whose span holds the citation ("X1 1:48:40"
 * names the part). `null` when none does. The empty string stands for the session's video when
 * its id is unknown.
 */
async function verifyTranscriptQuote(ref: string | null, quote: string, context: EvidenceContext): Promise<string | null> {
  const span = ref ? citedSpan(ref) : null
  if (span === null || !quotable(quote)) return null
  const named = /\bX(\d{1,2})\b/i.exec(ref ?? '')
  const others = context.otherVideos ?? []
  if (!named && coverage(quote, await context.transcriptBetween(span.fromMs, span.toMs)) >= QUOTE_MATCH) return context.videoId ?? ''
  const candidates = named ? others.filter((p) => p.label.toUpperCase() === `X${named[1]}`) : others
  for (const passage of candidates) {
    const within = span.fromMs >= passage.startMs - TRANSCRIPT_WINDOW_MS && span.toMs <= passage.endMs + TRANSCRIPT_WINDOW_MS
    if (within && coverage(quote, await passage.transcriptBetween(span.fromMs, span.toMs)) >= QUOTE_MATCH) return passage.videoId
  }
  return null
}

/** A restatement of the hypothesis itself is not evidence for or against it. */
export function isRestatement(quote: string, statement: string): boolean {
  return coverage(statement, quote) >= QUOTE_MATCH || coverage(quote, statement) >= QUOTE_MATCH
}

/**
 * Whether one verified piece of evidence can justify this change:
 * - support needs the video or an independent memory (the user repeating it is not support);
 * - challenge also accepts the user's own new objection, not a restatement;
 * - revise and retire are the user's own acts, so they need the user's verified words.
 */
export function qualifies(action: HypothesisAction, evidence: Evidence, hypothesisStatement: string): boolean {
  if (!evidence.independent) return false
  switch (evidence.source) {
    case 'video_transcript':
    case 'video_memory':
    case 'external_source':
      return action === 'support' || action === 'challenge'
    case 'user_statement':
      if (action === 'support') return false
      if (action === 'challenge') return !isRestatement(evidence.quote, hypothesisStatement)
      return true
    case 'assistant_statement':
      return false
  }
}

/**
 * The same evidence, however often repeated. Two videos saying the same thing are two sources
 * (Etapa 3.2): transcript evidence from different videos is never merged.
 */
export function sameEvidence(a: Pick<Evidence, 'source' | 'quote' | 'videoId'>, b: Pick<Evidence, 'source' | 'quote' | 'videoId'>): boolean {
  if (a.source === 'video_transcript' && a.videoId && b.videoId && a.videoId !== b.videoId) return false
  return a.source === b.source && coverage(a.quote, b.quote) >= SAME_EVIDENCE && coverage(b.quote, a.quote) >= SAME_EVIDENCE
}

/** Evidence that can justify the change and was not already used for this hypothesis. */
export function newQualifyingEvidence(
  action: HypothesisAction,
  verified: readonly Evidence[],
  statement: string,
  alreadyUsed: readonly Evidence[],
): Evidence[] {
  return verified.filter((e) => qualifies(action, e, statement) && !alreadyUsed.some((used) => sameEvidence(used, e)))
}

/** A quote (or the lines cited together, up to MAX_CITED_SPAN_MS) never spans more lines than this. */
const MAX_QUOTED_LINES = 20

/**
 * The transcript lines a verified quote was taken from (Etapa 3.3): the shortest run of
 * consecutive lines that contains it by the same measure ADR-017 used to verify it, the one
 * closest to the cited moment when several do. The relation check reads these lines, the
 * video's own words, never the quote the model wrote.
 */
export function quotedLines<T extends { text: string; startMs: number }>(quote: string, lines: readonly T[], atMs: number): T[] {
  let best: { from: number; to: number } | null = null
  const distance = (i: number) => Math.abs((lines[i]?.startMs ?? 0) - atMs)
  for (let from = 0; from < lines.length; from++) {
    let text = ''
    for (let to = from; to < Math.min(lines.length, from + MAX_QUOTED_LINES); to++) {
      text += ` ${lines[to]?.text ?? ''}`
      if (coverage(quote, text) < QUOTE_MATCH) continue
      const shorter = !best || to - from < best.to - best.from
      const closer = best && to - from === best.to - best.from && distance(from) < distance(best.from)
      if (shorter || closer) best = { from, to }
      break
    }
  }
  return best ? lines.slice(best.from, best.to + 1) : []
}

/** Transcript lookup for the session's video, any part of it (not only the current window). */
export function transcriptLookup(db: Queryable, videoId: string): (fromMs: number, toMs: number) => Promise<string> {
  return async (fromMs, toMs) => {
    const { rows } = await db.query<{ text: string }>(
      'SELECT text FROM transcript_segments WHERE video_id = $1 AND start_ms BETWEEN $2 AND $3 ORDER BY start_ms',
      [videoId, Math.max(0, fromMs - TRANSCRIPT_WINDOW_MS), toMs + TRANSCRIPT_WINDOW_MS],
    )
    return rows.map((row) => row.text).join(' ')
  }
}
