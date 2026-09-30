import { parseTimestamp } from '@lens/domain'

export interface ParsedChapter {
  startMs: number
  endMs: number | null
  title: string
}

const LEADING = /^\s*(?:[-•*▶►]\s*)?\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*(?:[-–—:|]\s*)?(.+?)\s*$/
const TRAILING = /^\s*(?:[-•*]\s*)?(.+?)\s*(?:[-–—:|]\s*)?\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*$/

/**
 * Extracts chapters from a video description using YouTube's own rules: the first
 * timestamp is 0:00, there are at least three, they ascend, each lasts ≥ 10 s.
 * Returns [] when the description does not define valid chapters.
 */
export function parseDescriptionChapters(description: string | null | undefined, durationMs: number | null): ParsedChapter[] {
  if (!description) return []
  const found: { startMs: number; title: string }[] = []
  for (const line of description.split(/\r?\n/)) {
    const leading = LEADING.exec(line)
    const trailing = leading ? null : TRAILING.exec(line)
    const stamp = leading?.[1] ?? trailing?.[2]
    const title = (leading?.[2] ?? trailing?.[1])?.trim()
    if (!stamp || !title) continue
    const startMs = parseTimestamp(stamp)
    if (startMs === null) continue
    found.push({ startMs, title: title.replace(/^[-–—:|]\s*/, '') })
  }

  if (found.length < 3 || found[0]?.startMs !== 0) return []
  for (let i = 1; i < found.length; i++) {
    const previous = found[i - 1]
    const current = found[i]
    if (!previous || !current || current.startMs - previous.startMs < 10_000) return []
  }
  if (durationMs !== null && (found.at(-1)?.startMs ?? 0) >= durationMs) return []

  return found.map((chapter, i) => ({
    startMs: chapter.startMs,
    endMs: found[i + 1]?.startMs ?? durationMs,
    title: chapter.title.slice(0, 200),
  }))
}
