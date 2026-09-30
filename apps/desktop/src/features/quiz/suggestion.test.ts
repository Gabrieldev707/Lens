import type { VideoChapter } from '@lens/schemas'
import { describe, expect, it } from 'vitest'
import { QuizSuggestionTracker } from './suggestion'

const chapter = (title: string, startMs: number, endMs: number | null): VideoChapter =>
  ({ id: title, videoId: 'v', title, startMs, endMs, source: 'description' }) as VideoChapter

/** Feeds positions every 250 ms (the player clock rate) and returns the first suggestion. */
function play(tracker: QuizSuggestionTracker, fromMs: number, toMs: number, chapters: VideoChapter[]) {
  for (let ms = fromMs; ms <= toMs; ms += 250) {
    const hit = tracker.observe(ms, chapters)
    if (hit) return { ...hit, atMs: ms }
  }
  return null
}

describe('quiz suggestions (spec §29, §49)', () => {
  const chapters = [chapter('Authentication', 0, 240_000), chapter('Authorization', 240_000, 480_000), chapter('Kerberos', 480_000, null)]

  it('offers a quiz when a watched chapter ends', () => {
    const tracker = new QuizSuggestionTracker()
    expect(play(tracker, 0, 300_000, chapters)).toEqual({ chapterTitle: 'Authentication', atMs: 240_000 })
  })

  it('does not offer one for a chapter only skimmed or jumped over', () => {
    const tracker = new QuizSuggestionTracker()
    // Watched one minute, then seeked near the end of the chapter.
    expect(play(tracker, 0, 60_000, chapters)).toBeNull()
    expect(play(tracker, 230_000, 250_000, chapters)).toBeNull()
    // A seek over a boundary is not the end of a watched chapter either.
    const seeking = new QuizSuggestionTracker()
    expect(play(seeking, 0, 200_000, chapters)).toBeNull()
    expect(seeking.observe(300_000, chapters)).toBeNull()
  })

  it('without chapters, offers one after a long continuous stretch', () => {
    const tracker = new QuizSuggestionTracker()
    const hit = play(tracker, 0, 13 * 60_000, [])
    expect(hit?.chapterTitle).toBeNull()
    expect(hit?.atMs).toBe(12 * 60_000)
    // Then it starts counting again.
    expect(play(tracker, 12 * 60_000 + 250, 20 * 60_000, [])).toBeNull()
  })
})
