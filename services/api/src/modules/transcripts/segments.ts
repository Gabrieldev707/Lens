/** A caption line with its timing, as acquired from a provider (before chunking). */
export interface RawSegment {
  startMs: number
  endMs: number
  text: string
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
}

export function cleanCaptionText(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Sorts, drops empty lines and clips overlaps: rolling captions keep a line on screen
 * while the next one starts, which would otherwise double-count time.
 */
export function finalizeSegments(segments: RawSegment[]): RawSegment[] {
  const sorted = segments
    .filter((segment) => segment.text !== '' && Number.isFinite(segment.startMs) && segment.startMs >= 0)
    .sort((a, b) => a.startMs - b.startMs)
  const result: RawSegment[] = []
  for (let i = 0; i < sorted.length; i++) {
    const segment = sorted[i]
    if (!segment) continue
    const next = sorted[i + 1]
    let endMs = Math.max(segment.endMs, segment.startMs)
    if (next && endMs > next.startMs) endMs = Math.max(segment.startMs, next.startMs)
    result.push({ startMs: Math.round(segment.startMs), endMs: Math.round(endMs), text: segment.text })
  }
  return result
}
