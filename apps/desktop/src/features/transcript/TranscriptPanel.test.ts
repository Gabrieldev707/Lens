import { describe, expect, it } from 'vitest'
import { activeSegmentIndex } from './TranscriptPanel'

const segments = [0, 4_000, 8_000, 15_000].map((startMs, seq) => ({ seq, startMs, endMs: startMs + 3_500, text: `s${seq}` }))

describe('activeSegmentIndex', () => {
  it.each([
    [0, 0],
    [3_999, 0],
    [4_000, 1],
    [12_000, 2], // in the silence after a line: keep the last spoken line
    [99_000, 3],
  ])('%i ms → segment %i', (ms, index) => {
    expect(activeSegmentIndex(segments, ms)).toBe(index)
  })

  it('returns -1 before the first line or for an empty transcript', () => {
    expect(activeSegmentIndex([{ seq: 0, startMs: 5_000, endMs: 6_000, text: 'x' }], 1_000)).toBe(-1)
    expect(activeSegmentIndex([], 1_000)).toBe(-1)
  })
})
