import { describe, expect, it } from 'vitest'
import { extractTimestampRefs, formatTimestamp, parseTimestamp } from './time'

describe('formatTimestamp', () => {
  it.each([
    [0, '0:00'],
    [9_999, '0:09'],
    [2_598_000, '43:18'],
    [3_723_000, '1:02:03'],
    [-5, '0:00'],
  ])('%i ms → %s', (ms, expected) => {
    expect(formatTimestamp(ms)).toBe(expected)
  })
})

describe('parseTimestamp', () => {
  it.each([
    ['43:18', 2_598_000],
    ['1:02:03', 3_723_000],
    ['0:05', 5_000],
    ['90', 90_000],
    ['120:00', 7_200_000],
  ])('%s → %i ms', (input, expected) => {
    expect(parseTimestamp(input)).toBe(expected)
  })

  it.each(['', 'abc', '1:60', '1:61:00', '12:3'])('rejects %j', (input) => {
    expect(parseTimestamp(input)).toBeNull()
  })

  it('round-trips with formatTimestamp', () => {
    for (const ms of [0, 59_000, 60_000, 3_599_000, 3_600_000, 5_430_000]) {
      expect(parseTimestamp(formatTimestamp(ms))).toBe(ms)
    }
  })
})

describe('extractTimestampRefs', () => {
  it('finds bracketed references in order', () => {
    const refs = extractTimestampRefs('Ele define RBAC em [12:04] e retoma em [1:02:03]; ignore 12:04 sem colchetes.')
    expect(refs.map((r) => r.ms)).toEqual([724_000, 3_723_000])
    expect(refs[0]?.raw).toBe('[12:04]')
  })

  it('reads a range as a reference to its start, keeping the end (Etapa 3.1)', () => {
    const refs = extractTimestampRefs('O token 5 não vê o futuro [43:14–43:23], como em [43:41—43:45] e [1:02:03-1:02:10].')
    expect(refs.map((r) => [r.ms, r.endMs])).toEqual([
      [2_594_000, 2_603_000],
      [2_621_000, 2_625_000],
      [3_723_000, 3_730_000],
    ])
    expect(refs[0]?.raw).toBe('[43:14–43:23]')
    // A single moment has no end; an end before the start is not a range.
    expect(extractTimestampRefs('[12:04] [43:23–43:14]').map((r) => r.endMs)).toEqual([null, null])
  })

  it('reads every form literally, long videos included, never guessing the hours (Etapa 3.3)', () => {
    const refs = extractTimestampRefs('[1:48] [01:48] [48:05] [108:45] [1:48:00] [01:48:30] [1:48:30–1:49:03] [1:48:30–1:49]')
    expect(refs.map((r) => [r.raw, r.ms, r.endMs])).toEqual([
      // "[1:48]" is 1 minute 48 seconds, whatever the video's length.
      ['[1:48]', 108_000, null],
      ['[01:48]', 108_000, null],
      ['[48:05]', 2_885_000, null],
      ['[108:45]', 6_525_000, null],
      ['[1:48:00]', 6_480_000, null],
      ['[01:48:30]', 6_510_000, null],
      ['[1:48:30–1:49:03]', 6_510_000, 6_543_000],
      // A range whose end is written without hours ends before it starts: no range, no guess.
      ['[1:48:30–1:49]', 6_510_000, null],
    ])
    // Malformed times are not references.
    expect(extractTimestampRefs('[1:60] [1:75:00] [1:48:3]')).toEqual([])
  })
})
