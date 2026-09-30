/**
 * Video time helpers. All positions are integer milliseconds from the start of a video.
 */

/** Formats a position as `m:ss` or `h:mm:ss` (e.g. `43:18`, `1:02:03`). */
export function formatTimestamp(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const ss = String(seconds).padStart(2, '0')
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`
  return `${minutes}:${ss}`
}

/**
 * Parses `ss`, `m:ss`, `mm:ss` or `h:mm:ss` into milliseconds.
 * Returns `null` for anything that is not a well-formed timestamp.
 */
export function parseTimestamp(input: string): number | null {
  const match = /^\s*(?:(\d{1,2}):)?(\d{1,3}):(\d{2})\s*$/.exec(input) ?? /^\s*()()(\d+)\s*$/.exec(input)
  if (!match) return null
  const hours = match[1] ? Number(match[1]) : 0
  const minutes = match[2] ? Number(match[2]) : 0
  const seconds = Number(match[3])
  if (match[2] && seconds >= 60) return null
  if (match[1] && minutes >= 60) return null
  return ((hours * 60 + minutes) * 60 + seconds) * 1000
}

export function clampMs(ms: number, min: number, max: number): number {
  return Math.min(Math.max(ms, min), max)
}

/**
 * Matches inline timestamp references in companion text: `[12:04]`, `[1:02:03]`, and ranges
 * such as `[43:14–43:23]` (en dash, em dash or hyphen). A range points at its start.
 */
export const TIMESTAMP_REF_PATTERN = /\[(\d{1,2}:\d{2}:\d{2}|\d{1,3}:\d{2})(?:\s*[–—-]\s*(\d{1,2}:\d{2}:\d{2}|\d{1,3}:\d{2}))?\]/g

export interface TimestampRef {
  /** The full matched text including brackets. */
  raw: string
  ms: number
  /** End of a range reference; null for a single moment (or an end before the start). */
  endMs: number | null
  index: number
}

/** Extracts `[mm:ss]` and `[mm:ss–mm:ss]` references from text, in order of appearance. */
export function extractTimestampRefs(text: string): TimestampRef[] {
  const refs: TimestampRef[] = []
  for (const match of text.matchAll(TIMESTAMP_REF_PATTERN)) {
    const ms = parseTimestamp(match[1] ?? '')
    if (ms === null) continue
    const end = match[2] ? parseTimestamp(match[2]) : null
    refs.push({ raw: match[0], ms, endMs: end !== null && end > ms ? end : null, index: match.index })
  }
  return refs
}
