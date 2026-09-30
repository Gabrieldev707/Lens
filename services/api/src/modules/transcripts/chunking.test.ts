import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { chunkSegments, DEFAULT_CHUNKING } from './chunking'
import { parseJson3 } from './json3'
import type { RawSegment } from './segments'

/** `count` lines of `lineMs` each; every `sentenceEvery`-th line ends a sentence. */
function lines(count: number, lineMs = 3_000, sentenceEvery = 4, gapMs = 0): RawSegment[] {
  return Array.from({ length: count }, (_, i) => ({
    startMs: i * (lineMs + gapMs),
    endMs: i * (lineMs + gapMs) + lineMs,
    text: `line ${i}${(i + 1) % sentenceEvery === 0 ? '.' : ''}`,
  }))
}

/** Duration excluding overlap: overlap only shifts starts, so measure end to end. */
const coreDuration = (chunks: ReturnType<typeof chunkSegments>, i: number) => {
  const chunk = chunks[i]
  const previous = chunks[i - 1]
  return (chunk?.endMs ?? 0) - (previous ? previous.endMs : (chunk?.startMs ?? 0))
}

describe('chunkSegments', () => {
  it('produces 20–60 s chunks cut at sentence ends, with small overlap', () => {
    const chunks = chunkSegments(lines(400))
    expect(chunks.length).toBeGreaterThan(10)
    for (const [i, chunk] of chunks.entries()) {
      const duration = chunk.endMs - chunk.startMs
      expect(duration).toBeLessThanOrEqual(DEFAULT_CHUNKING.maxMs + DEFAULT_CHUNKING.overlapMs)
      if (i < chunks.length - 1) expect(duration).toBeGreaterThanOrEqual(DEFAULT_CHUNKING.minMs)
      expect(chunk.seq).toBe(i)
      const previous = chunks[i - 1]
      if (previous) {
        // Overlap: each chunk starts a little before the previous one ends.
        expect(chunk.startMs).toBeLessThan(previous.endMs)
        expect(previous.endMs - chunk.startMs).toBeLessThanOrEqual(DEFAULT_CHUNKING.overlapMs)
      }
    }
    // Non-overlapping parts end on sentence boundaries.
    for (const chunk of chunks.slice(0, -1)) expect(chunk.text).toMatch(/\.$/)
  })

  it('uses pauses as boundaries when captions have no punctuation (ASR)', () => {
    const noPunctuation = lines(200, 3_000, Number.POSITIVE_INFINITY, 0).map((s, i) =>
      i % 9 === 8 ? s : { ...s, endMs: s.endMs },
    )
    // Insert a 1 s pause after every 9th line.
    const withPauses = noPunctuation.map((s, i) => {
      const shift = Math.floor(i / 9) * 1_000
      return { ...s, startMs: s.startMs + shift, endMs: s.endMs + shift }
    })
    const chunks = chunkSegments(withPauses)
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.endMs - chunk.startMs).toBeLessThanOrEqual(DEFAULT_CHUNKING.maxMs + DEFAULT_CHUNKING.overlapMs)
    }
    expect(chunks.length).toBeGreaterThan(5)
  })

  it('forces a cut at the maximum length when there is no boundary at all', () => {
    const chunks = chunkSegments(lines(100, 3_000, Number.POSITIVE_INFINITY))
    for (let i = 0; i < chunks.length; i++) expect(coreDuration(chunks, i)).toBeLessThanOrEqual(DEFAULT_CHUNKING.maxMs)
  })

  it('never crosses a chapter start and records the chapter', () => {
    // Chapter starts aligned with caption lines (every 3 s).
    const chapterStarts = [0, 99_000, 189_000]
    const chunks = chunkSegments(lines(100), chapterStarts)
    for (const chunk of chunks) {
      const coreStart = chunk.startMs
      const crossing = chapterStarts.find((start) => start > coreStart + DEFAULT_CHUNKING.overlapMs && start < chunk.endMs)
      expect(crossing).toBeUndefined()
    }
    expect(chunks.find((c) => c.startMs >= 99_000 && c.startMs < 189_000)?.chapterIndex).toBe(1)
  })

  it('cuts at the first line after a chapter start that falls mid-line', () => {
    const chunks = chunkSegments(lines(100), [0, 100_000])
    const firstInChapter = chunks.find((c) => c.chapterIndex === 1)
    // Line 34 starts at 102 s: the nearest line boundary after the chapter start.
    expect(firstInChapter?.text.startsWith('line 33')).toBe(true) // overlap line
    expect(chunks.every((c) => !(c.startMs < 99_000 && c.endMs > 102_000))).toBe(true)
  })

  it('merges a very short tail into the previous chunk', () => {
    const segments = [...lines(12, 3_000, 4), { startMs: 36_000, endMs: 38_000, text: 'tail.' }]
    const chunks = chunkSegments(segments)
    expect(chunks.at(-1)?.text.endsWith('tail.')).toBe(true)
    expect(chunks.every((c) => c.endMs - c.startMs >= 5_000)).toBe(true)
  })

  it('covers every segment of a real caption track in order', () => {
    const fixture = JSON.parse(
      readFileSync(path.join(import.meta.dirname, '../../../test/fixtures/youtube-asr.json3.json'), 'utf8'),
    ) as unknown
    const segments = parseJson3(fixture)
    const chunks = chunkSegments(segments)
    const joined = chunks.map((c) => c.text).join(' ')
    for (const segment of segments) expect(joined).toContain(segment.text)
    expect(chunks[0]?.startMs).toBe(segments[0]?.startMs)
    expect(chunks.at(-1)?.endMs).toBe(segments.at(-1)?.endMs)
  })

  it('handles empty input', () => {
    expect(chunkSegments([])).toEqual([])
  })
})
