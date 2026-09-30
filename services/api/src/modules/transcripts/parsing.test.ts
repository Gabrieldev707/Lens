import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDescriptionChapters } from './chapters'
import { parseJson3 } from './json3'
import { parseSrt, parseSubtitles, parseVtt } from './subtitles'

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(import.meta.dirname, '../../../test/fixtures', name), 'utf8'))

const assertWellFormed = (segments: { startMs: number; endMs: number; text: string }[]) => {
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]
    const next = segments[i + 1]
    expect(s?.text.trim()).toBe(s?.text)
    expect(s?.text).not.toBe('')
    expect(s?.endMs).toBeGreaterThanOrEqual(s?.startMs ?? 0)
    if (s && next) expect(s.endMs).toBeLessThanOrEqual(next.startMs)
  }
}

describe('parseJson3', () => {
  it('parses auto-generated (ASR) tracks: drops append events, clips rolling overlaps', () => {
    const segments = parseJson3(fixture('youtube-asr.json3.json'))
    expect(segments.length).toBeGreaterThan(40)
    expect(segments[0]?.startMs).toBe(199)
    expect(segments.some((s) => s.text.includes('\n'))).toBe(false)
    assertWellFormed(segments)
  })

  it('rebuilds ASR phrases from word timings so speaker pauses survive as gaps', () => {
    const segments = parseJson3(fixture('youtube-asr.json3.json'))
    const gaps = segments.slice(1).map((s, i) => s.startMs - (segments[i]?.endMs ?? 0))
    expect(gaps.filter((gap) => gap >= 400).length).toBeGreaterThan(10)
    expect(segments.every((s) => s.endMs - s.startMs <= 10_500)).toBe(true)
  })

  it('splits word-timed captions at pauses', () => {
    const segments = parseJson3({
      events: [
        { tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: 'trust' }, { utf8: ' boundary', tOffsetMs: 300 }, { utf8: ' now', tOffsetMs: 2000 }] },
        { tStartMs: 2500, dDurationMs: 10, aAppend: 1, segs: [{ utf8: '\n' }] },
      ],
    })
    expect(segments).toEqual([
      { startMs: 0, endMs: 650, text: 'trust boundary' },
      { startMs: 2000, endMs: 2350, text: 'now' },
    ])
  })

  it('parses manual tracks with punctuation', () => {
    const segments = parseJson3(fixture('youtube-manual.json3.json'))
    expect(segments).toHaveLength(60)
    expect(segments[0]).toMatchObject({ startMs: 0, endMs: 4080 })
    assertWellFormed(segments)
  })

  it('rejects unexpected payloads', () => {
    expect(() => parseJson3({ events: 'nope' })).toThrow()
  })
})

describe('parseVtt', () => {
  it('handles headers, notes, tags, entities and hour-less timings', () => {
    const vtt = [
      'WEBVTT',
      'Kind: captions',
      '',
      'NOTE this is ignored',
      '',
      '1',
      '00:01.000 --> 00:04.500 align:start',
      '<v Ana>Tom &amp; Jerry</v> explain <c.red>RBAC</c>',
      '',
      '01:02:03.250 --> 01:02:05.000',
      'second line',
    ].join('\n')
    expect(parseVtt(vtt)).toEqual([
      { startMs: 1000, endMs: 4500, text: 'Tom & Jerry explain RBAC' },
      { startMs: 3_723_250, endMs: 3_725_000, text: 'second line' },
    ])
  })

  it('de-duplicates YouTube rolling captions', () => {
    const vtt = [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:02.000',
      'trust boundaries matter',
      '',
      '00:00:02.000 --> 00:00:04.000',
      'trust boundaries matter',
      'because the model is not',
      '',
      '00:00:04.000 --> 00:00:06.000',
      'because the model is not',
      'the final authority',
    ].join('\n')
    expect(parseVtt(vtt).map((s) => s.text)).toEqual([
      'trust boundaries matter',
      'because the model is not',
      'the final authority',
    ])
  })

  it('requires the WEBVTT header', () => {
    expect(() => parseVtt('00:00.000 --> 00:01.000\nhi')).toThrow(/WEBVTT/)
  })
})

describe('parseSrt', () => {
  it('parses comma timings and multi-line cues', () => {
    const srt = '1\r\n00:00:01,000 --> 00:00:03,000\r\n<i>Kerberos</i> issues a\r\nTGT\r\n\r\n2\r\n00:00:03,500 --> 00:00:05,000\r\nto the client\r\n'
    expect(parseSrt(srt)).toEqual([
      { startMs: 1000, endMs: 3000, text: 'Kerberos issues a TGT' },
      { startMs: 3500, endMs: 5000, text: 'to the client' },
    ])
  })

  it('fails loudly on files without cues', () => {
    expect(() => parseSubtitles('srt', 'just some text')).toThrow(/no timed cues/)
  })
})

describe('parseDescriptionChapters', () => {
  it('reads leading and trailing timestamps', () => {
    const description = [
      'Intro text',
      '0:00 Intro',
      '02:15 - Trust boundaries',
      'Authorization vs authentication (10:40)',
      '1:02:03 Policy enforcement',
    ].join('\n')
    expect(parseDescriptionChapters(description, 4_000_000)).toEqual([
      { startMs: 0, endMs: 135_000, title: 'Intro' },
      { startMs: 135_000, endMs: 640_000, title: 'Trust boundaries' },
      { startMs: 640_000, endMs: 3_723_000, title: 'Authorization vs authentication' },
      { startMs: 3_723_000, endMs: 4_000_000, title: 'Policy enforcement' },
    ])
  })

  it('applies YouTube validity rules', () => {
    expect(parseDescriptionChapters('0:05 a\n1:00 b\n2:00 c', null)).toEqual([]) // must start at 0:00
    expect(parseDescriptionChapters('0:00 a\n1:00 b', null)).toEqual([]) // fewer than 3
    expect(parseDescriptionChapters('0:00 a\n0:05 b\n2:00 c', null)).toEqual([]) // < 10 s apart
    expect(parseDescriptionChapters(null, null)).toEqual([])
  })
})

describe('byte-order marks', () => {
  it('accepts VTT files saved with a BOM', () => {
    const vtt = `${String.fromCharCode(0xfeff)}WEBVTT\n\n00:01.000 --> 00:02.000\nhi`
    expect(parseVtt(vtt)).toEqual([{ startMs: 1000, endMs: 2000, text: 'hi' }])
  })
})
