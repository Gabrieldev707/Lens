import { formatTimestamp, parseTimestamp, TIMESTAMP_REF_PATTERN } from '@lens/domain'

/** How far from a moment the turn showed a reference may be and still point at it. */
const NEAR_MS = 5_000
const HOUR_MS = 3_600_000

/**
 * Long videos (Etapa 3.3): "[1:48]" always means 1 minute 48 seconds — the app never guesses that
 * it meant 1:48:xx. But in a video over an hour long, a reference written without hours that
 * matches nothing the turn showed (the window, the parts found, the user's own words) is most
 * likely a truncated one, and a link would seek the wrong place. Such a reference stays in the
 * text, without the brackets that make it a link. Nothing is rewritten into another time.
 */
export function unlinkUnshownShortRefs(
  text: string,
  video: { durationMs: number | null },
  shown: readonly { startMs: number; endMs: number }[],
): { text: string; unlinked: string[] } {
  const unlinked: string[] = []
  if (video.durationMs === null || video.durationMs < HOUR_MS) return { text, unlinked }
  const near = (ms: number) => shown.some((s) => ms >= s.startMs - NEAR_MS && ms <= s.endMs + NEAR_MS)
  const pattern = new RegExp(TIMESTAMP_REF_PATTERN.source, 'g')
  const result = text.replace(pattern, (match: string, start: string, end: string | undefined) => {
    // Only the short form is ambiguous: "[1:48:30]" says its hours.
    if (start.split(':').length === 3) return match
    const ms = parseTimestamp(start)
    if (ms === null || near(ms)) return match
    unlinked.push(match)
    return end ? `${start}–${end}` : start
  })
  return { text: result, unlinked }
}

/** Every time written in some text ("12:30", "[1:02:03]"), as moments the turn has seen. */
export function mentionedMoments(texts: readonly string[]): { startMs: number; endMs: number }[] {
  return texts.flatMap((text) =>
    [...text.matchAll(/(?:\d{1,2}:)?\d{1,3}:\d{2}/g)].flatMap((m) => {
      const ms = parseTimestamp(m[0])
      return ms === null ? [] : [{ startMs: ms, endMs: ms }]
    }),
  )
}

/** Per-turn note for long videos (context, not instructions): how to write times past the first hour. */
export function longVideoNote(durationMs: number | null): string | null {
  if (durationMs === null || durationMs < HOUR_MS) return null
  return `This video is longer than an hour (${formatTimestamp(durationMs)}): past the first hour, write times with the hours, as in [1:48:30]. [1:48] means 1 minute 48 seconds.`
}
