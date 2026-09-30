import { describe, expect, it } from 'vitest'
import { longVideoNote, mentionedMoments, unlinkUnshownShortRefs } from './references'

// The makemore lecture is 1:57:45 long; at 1:48:45 the turn showed 1:46:45–1:48:55.
const long = { durationMs: 7_065_000 }
const shown = [{ startMs: 6_405_000, endMs: 6_535_000 }]

describe('short references in long videos (Etapa 3.3)', () => {
  it('leaves a truncated reference as text instead of a link to the wrong place, without guessing', () => {
    // The real answer of the Etapa 3.2 validation: "[1:48]" for 1:48:12.
    const result = unlinkUnshownShortRefs('a linha escolhida vira os logits do próximo caractere [1:48].', long, shown)
    expect(result.text).toBe('a linha escolhida vira os logits do próximo caractere 1:48.')
    expect(result.unlinked).toEqual(['[1:48]'])
  })

  it('keeps references with hours, references to what the turn showed, and anything in short videos', () => {
    const text = 'Veja [1:48:12–1:48:31] e [1:47:10].'
    expect(unlinkUnshownShortRefs(text, long, shown).text).toBe(text)
    // A short reference the turn did show (the first minutes, a user mention) stays a link.
    expect(unlinkUnshownShortRefs('Como no começo [1:48].', long, [{ startMs: 108_000, endMs: 108_000 }]).unlinked).toEqual([])
    expect(unlinkUnshownShortRefs('Em [1:48].', { durationMs: 3_000_000 }, shown).unlinked).toEqual([])
    expect(unlinkUnshownShortRefs('Em [1:48].', { durationMs: null }, shown).unlinked).toEqual([])
  })

  it('treats times the user wrote as shown', () => {
    expect(mentionedMoments(['volta pra 1:48 e depois 1:02:03'])).toEqual([
      { startMs: 108_000, endMs: 108_000 },
      { startMs: 3_723_000, endMs: 3_723_000 },
    ])
  })

  it('tells the companion how to write times only for videos over an hour', () => {
    expect(longVideoNote(7_065_000)).toBe(
      'This video is longer than an hour (1:57:45): past the first hour, write times with the hours, as in [1:48:30]. [1:48] means 1 minute 48 seconds.',
    )
    expect(longVideoNote(3_000_000)).toBeNull()
    expect(longVideoNote(null)).toBeNull()
  })
})
