import { z } from 'zod'
import { cleanCaptionText, finalizeSegments, type RawSegment } from './segments'

/** YouTube timedtext `fmt=json3`. Only the fields we rely on are validated. */
const Json3Schema = z.object({
  events: z
    .array(
      z.object({
        tStartMs: z.number().optional(),
        dDurationMs: z.number().optional(),
        aAppend: z.number().optional(),
        segs: z.array(z.object({ utf8: z.string().optional(), tOffsetMs: z.number().optional() })).optional(),
      }),
    )
    .default([]),
})

type Json3Event = z.infer<typeof Json3Schema>['events'][number]

/** A silence this long between word onsets starts a new phrase (includes the word itself). */
const PHRASE_GAP_MS = 800
/** Keeps phrases short enough for precise temporal lookups. */
const MAX_PHRASE_MS = 10_000
/** Assumed duration of the last word of a phrase when nothing follows closely. */
const WORD_TAIL_MS = 350

/**
 * Converts timedtext json3 into timed lines.
 *
 * Auto-generated (ASR) tracks are rolling captions: each line stays on screen until the
 * next one, so line timings hide the speaker's pauses. When word offsets are present we
 * rebuild phrases from word onsets instead, which keeps real pauses as gaps between
 * segments. The chunker uses those gaps as boundaries because ASR has no punctuation.
 */
export function parseJson3(input: unknown): RawSegment[] {
  const parsed = Json3Schema.safeParse(input)
  if (!parsed.success) throw new Error('unexpected timedtext json3 payload')
  const events = parsed.data.events.filter((event) => event.segs && !event.aAppend)
  const hasWordTimings = events.some((event) => event.segs?.some((seg) => seg.tOffsetMs !== undefined))
  return hasWordTimings ? phrasesFromWords(events) : linesFromEvents(events)
}

function linesFromEvents(events: Json3Event[]): RawSegment[] {
  const lines: RawSegment[] = []
  for (const event of events) {
    const text = cleanCaptionText((event.segs ?? []).map((seg) => seg.utf8 ?? '').join(''))
    if (text === '') continue
    const startMs = event.tStartMs ?? 0
    lines.push({ startMs, endMs: startMs + (event.dDurationMs ?? 0), text })
  }
  return finalizeSegments(lines)
}

function phrasesFromWords(events: Json3Event[]): RawSegment[] {
  const words: { atMs: number; text: string }[] = []
  for (const event of events) {
    for (const seg of event.segs ?? []) {
      const text = cleanCaptionText(seg.utf8 ?? '')
      if (text !== '') words.push({ atMs: (event.tStartMs ?? 0) + (seg.tOffsetMs ?? 0), text })
    }
  }
  words.sort((a, b) => a.atMs - b.atMs)

  const phrases: RawSegment[] = []
  let current: typeof words = []
  const flush = (nextAtMs: number | null) => {
    const first = current[0]
    const last = current.at(-1)
    if (!first || !last) return
    const tail = nextAtMs === null ? WORD_TAIL_MS : Math.min(WORD_TAIL_MS, nextAtMs - last.atMs)
    phrases.push({ startMs: first.atMs, endMs: last.atMs + tail, text: current.map((w) => w.text).join(' ') })
    current = []
  }

  for (const [i, word] of words.entries()) {
    current.push(word)
    const next = words[i + 1]
    const first = current[0]
    if (!next || next.atMs - word.atMs >= PHRASE_GAP_MS || (first && next.atMs - first.atMs > MAX_PHRASE_MS)) {
      flush(next?.atMs ?? null)
    }
  }
  return finalizeSegments(phrases)
}
