import { describe, expect, it } from 'vitest'
import { citedSpan, MAX_CITED_SPAN_MS, sameEvidence, verifyEvidence } from './evidence'

// The real transcript around 43:30 of the Karpathy lecture and the quote the model gave
// in the Etapa 2 revalidation (it spans three lines and was cited as a bracketed range).
const LINES = [
  { ms: 2_610_000, text: 'the token on the fifth location should only talk to the one in the fourth third second and first' },
  { ms: 2_616_000, text: "so it's only so information only flows from previous context to the current time step" },
  { ms: 2_621_000, text: 'and we cannot get any information from the future because we are about to try to predict the' },
  { ms: 2_627_000, text: 'future' },
]
const QUOTE =
  "the token on the fifth location should only talk to the one in the fourth third second and first so it's only so information only flows from previous context to the current time step and we cannot get any information from the future because we are about to try to predict the future"

const context = {
  transcriptBetween: async (fromMs: number, toMs: number) =>
    LINES.filter((line) => line.ms >= fromMs - 20_000 && line.ms <= toMs + 20_000)
      .map((line) => line.text)
      .join(' '),
  memories: [],
  userTexts: [],
}

describe('cited transcript spans (ADR-017)', () => {
  it.each([
    ['43:30', 2_610_000, 2_610_000],
    ['[43:30]', 2_610_000, 2_610_000],
    ['43:30-43:41', 2_610_000, 2_621_000],
    ['[43:30]-[43:41]', 2_610_000, 2_621_000],
    ['43:30 a 43:41', 2_610_000, 2_621_000],
    ['1:02:03', 3_723_000, 3_723_000],
  ])('%j', (ref, fromMs, toMs) => {
    expect(citedSpan(ref)).toEqual({ fromMs, toMs })
  })

  it('refuses refs without a timestamp or spanning too much of the video', () => {
    expect(citedSpan('H1')).toBeNull()
    expect(citedSpan('no vídeo')).toBeNull()
    expect(citedSpan('10:00-40:00')).toBeNull()
    expect(MAX_CITED_SPAN_MS).toBe(60_000)
  })

  it('verifies a real multi-line quote cited as a bracketed range, and still refuses a made-up one', async () => {
    const [real] = await verifyEvidence([{ source: 'video_transcript', ref: '[43:30]-[43:41]', quote: QUOTE }], context)
    expect(real?.independent).toBe(true)
    const [invented] = await verifyEvidence(
      [{ source: 'video_transcript', ref: '[43:30]', quote: 'tokens only look at the past because the future is what we predict' }],
      context,
    )
    expect(invented?.independent).toBe(false)
    // Real words, wrong place: 40:05 is about estimating the loss.
    const [misplaced] = await verifyEvidence([{ source: 'video_transcript', ref: '40:05', quote: QUOTE }], context)
    expect(misplaced?.independent).toBe(false)
  })
})

// Real lines of "building makemore" (1:48:27–1:48:40), another video the user studied.
const OTHER = [
  { ms: 6_507_000, text: 'multiplying that one-hot vector with W actually ends up plucking out the fifth row of W' },
  { ms: 6_520_000, text: 'Logits would become just a fifth row of W' },
]
const otherVideo = {
  label: 'X1',
  videoId: '00000000-0000-4000-8000-00000000000b',
  startMs: 6_507_000,
  endMs: 6_543_000,
  transcriptBetween: async (fromMs: number, toMs: number) =>
    OTHER.filter((line) => line.ms >= fromMs - 20_000 && line.ms <= toMs + 20_000)
      .map((line) => line.text)
      .join(' '),
}
const PLUCK = 'multiplying that one-hot vector with W actually ends up plucking out the fifth row of W'

describe('evidence from another video (Etapa 3.2)', () => {
  const here = { ...context, videoId: '00000000-0000-4000-8000-00000000000a' }

  it('verifies a line of a part of another video that was shown, and keeps pointing at that video', async () => {
    const [labeled, bare] = await verifyEvidence(
      [
        { source: 'video_transcript', ref: 'X1 1:48:27', quote: PLUCK },
        { source: 'video_transcript', ref: '1:48:27', quote: PLUCK },
      ],
      { ...here, otherVideos: [otherVideo] },
    )
    expect(labeled).toMatchObject({ independent: true, videoId: otherVideo.videoId })
    expect(bare).toMatchObject({ independent: true, videoId: otherVideo.videoId })
  })

  it('never verifies another video that was not shown, nor a time outside the part shown', async () => {
    const [notShown] = await verifyEvidence([{ source: 'video_transcript', ref: '1:48:27', quote: PLUCK }], here)
    expect(notShown?.independent).toBe(false)
    const [elsewhere] = await verifyEvidence([{ source: 'video_transcript', ref: 'X1 1:20:00', quote: PLUCK }], { ...here, otherVideos: [otherVideo] })
    expect(elsewhere?.independent).toBe(false)
  })

  it('records the current video on its own transcript evidence', async () => {
    const [real] = await verifyEvidence([{ source: 'video_transcript', ref: '[43:30]-[43:41]', quote: QUOTE }], { ...here, otherVideos: [otherVideo] })
    expect(real).toMatchObject({ independent: true, videoId: here.videoId })
  })

  it('keeps two videos saying the same thing as two sources', () => {
    const quote = 'the loss is the average negative log likelihood'
    const a = { source: 'video_transcript' as const, quote, videoId: 'a' }
    expect(sameEvidence(a, { ...a })).toBe(true)
    expect(sameEvidence(a, { ...a, videoId: 'b' })).toBe(false)
    // Older evidence without a video is compared by its words, as before.
    expect(sameEvidence({ source: 'video_transcript', quote }, a)).toBe(true)
  })
})
