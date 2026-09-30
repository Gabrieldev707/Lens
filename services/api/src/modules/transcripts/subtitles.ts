import { cleanCaptionText, finalizeSegments, type RawSegment } from './segments'

/** Byte-order mark some editors prepend to subtitle files. */
const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`)

const TIMING = /((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/

function parseCueTime(value: string): number {
  const [clock = '', fraction = '0'] = value.split(/[.,]/)
  const parts = clock.split(':').map(Number)
  const [h, m, s] = parts.length === 3 ? parts : [0, ...parts]
  return ((h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0)) * 1000 + Number(fraction.padEnd(3, '0').slice(0, 3))
}

function blocks(content: string): string[][] {
  return content
    .replace(BOM, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.split('\n').filter((line) => line.trim() !== ''))
    .filter((lines) => lines.length > 0)
}

/**
 * Parses cues from WebVTT or SRT. Rolling captions (each cue repeating the previous
 * line, as in YouTube auto-subs) are de-duplicated line by line.
 */
function parseCues(content: string, skipBlock: (lines: string[]) => boolean): RawSegment[] {
  const segments: RawSegment[] = []
  let previousLines = new Set<string>()
  for (const lines of blocks(content)) {
    if (skipBlock(lines)) continue
    const timingIndex = lines.findIndex((line) => TIMING.test(line))
    const timing = timingIndex >= 0 ? TIMING.exec(lines[timingIndex] ?? '') : null
    if (!timing?.[1] || !timing[2]) continue

    const cueLines = lines
      .slice(timingIndex + 1)
      .map(cleanCaptionText)
      .filter((line) => line !== '')
    const fresh = cueLines.filter((line) => !previousLines.has(line))
    previousLines = new Set(cueLines)
    if (fresh.length === 0) continue

    segments.push({ startMs: parseCueTime(timing[1]), endMs: parseCueTime(timing[2]), text: fresh.join(' ') })
  }
  return finalizeSegments(segments)
}

export function parseVtt(content: string): RawSegment[] {
  if (!/^WEBVTT/.test(content.replace(BOM, '').trimStart())) throw new Error('not a WebVTT file (missing WEBVTT header)')
  return parseCues(content, (lines) => /^(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0] ?? ''))
}

export function parseSrt(content: string): RawSegment[] {
  return parseCues(content, () => false)
}

export function parseSubtitles(format: 'vtt' | 'srt', content: string): RawSegment[] {
  const segments = format === 'vtt' ? parseVtt(content) : parseSrt(content)
  if (segments.length === 0) throw new Error(`no timed cues found in the ${format.toUpperCase()} file`)
  return segments
}
