import type { VideoChapter } from '@lens/schemas'
import { useEffect } from 'react'
import { create } from 'zustand'
import { usePlayerStore } from '../../stores/player'
import { useQuizStore } from '../../stores/quiz'
import { useSettingsStore } from '../../stores/settings'
import { useUiStore } from '../../stores/ui'
import { useVideoStore } from '../../stores/video'
import { playerClock } from '../player/clock'

/** A chapter must have been watched at least this long to be worth a quiz. */
const MIN_CHAPTER_WATCH_MS = 3 * 60_000
/** Without chapters, suggest after this much continuous watching. */
const NO_CHAPTER_WATCH_MS = 12 * 60_000
/** A position jump larger than this is a seek, not watching. */
const MAX_TICK_MS = 5_000

/**
 * Quiz suggestions (spec §29, §49 "quiz suggestions"): offered at the end of a chapter the
 * user actually watched, or after a long stretch without chapters. Watching is counted from
 * continuous forward playback, so seeking around never triggers it.
 */
export class QuizSuggestionTracker {
  private watchedMs = 0
  private lastMs: number | null = null

  /** Returns the finished chapter (or a chapterless stretch) when a quiz should be offered. */
  observe(positionMs: number, chapters: readonly VideoChapter[]): { chapterTitle: string | null } | null {
    const previous = this.lastMs
    this.lastMs = positionMs
    if (previous === null) return null
    const delta = positionMs - previous
    if (delta <= 0 || delta > MAX_TICK_MS) return null
    this.watchedMs += delta

    if (chapters.length > 1) {
      const before = chapterIndex(chapters, previous)
      const after = chapterIndex(chapters, positionMs)
      if (after > before && before !== -1 && this.watchedMs >= MIN_CHAPTER_WATCH_MS) {
        this.reset(positionMs)
        return { chapterTitle: chapters[before]?.title ?? null }
      }
      return null
    }
    if (this.watchedMs >= NO_CHAPTER_WATCH_MS) {
      this.reset(positionMs)
      return { chapterTitle: null }
    }
    return null
  }

  reset(positionMs: number | null = null): void {
    this.watchedMs = 0
    this.lastMs = positionMs
  }
}

function chapterIndex(chapters: readonly VideoChapter[], ms: number): number {
  let index = -1
  for (const [i, chapter] of chapters.entries()) if (chapter.startMs <= ms) index = i
  return index
}

interface SuggestionState {
  suggestion: { chapterTitle: string | null } | null
  set: (suggestion: { chapterTitle: string | null } | null) => void
}

export const useQuizSuggestionStore = create<SuggestionState>((set) => ({
  suggestion: null,
  set: (suggestion) => set({ suggestion }),
}))

export function useQuizSuggestions() {
  const enabled = useSettingsStore((s) => s.settings.study.quizSuggestions)
  const playing = usePlayerStore((s) => s.status === 'playing')

  useEffect(() => {
    if (!enabled || !playing) return
    const tracker = new QuizSuggestionTracker()
    tracker.reset(playerClock.get())
    const offClock = playerClock.subscribe((ms) => {
      const quizBusy = useQuizStore.getState().quiz !== null || useQuizStore.getState().phase !== 'idle'
      if (quizBusy) {
        tracker.reset(ms)
        return
      }
      const hit = tracker.observe(ms, useVideoStore.getState().chapters)
      if (hit) useQuizSuggestionStore.getState().set(hit)
    })
    return offClock
  }, [enabled, playing])

  useEffect(() => () => useQuizSuggestionStore.getState().set(null), [])
}

export function QuizSuggestion() {
  const suggestion = useQuizSuggestionStore((s) => s.suggestion)
  const dismiss = useQuizSuggestionStore((s) => s.set)
  if (!suggestion) return null
  return (
    <div role="status" className="mx-3 mb-2 shrink-0 rounded-[12px] bg-raised/60 px-3.5 py-3">
      <p className="text-ui text-label">
        {suggestion.chapterTitle ? `Fim de “${suggestion.chapterTitle}”. Quer um quiz rápido sobre esse trecho?` : 'Quer um quiz rápido sobre os últimos minutos?'}
      </p>
      <div className="mt-2 flex gap-3 text-ui">
        <button
          type="button"
          className="text-focus hover:underline"
          onClick={() => {
            dismiss(null)
            useUiStore.getState().setCompanionTab('companion')
            void useQuizStore.getState().start('recent')
          }}
        >
          Fazer quiz
        </button>
        <button type="button" className="text-secondary hover:text-label" onClick={() => dismiss(null)}>
          Agora não
        </button>
      </div>
    </div>
  )
}
