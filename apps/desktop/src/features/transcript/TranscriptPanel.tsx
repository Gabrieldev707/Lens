import { formatTimestamp } from '@lens/domain'
import type { TranscriptSegment } from '@lens/schemas'
import { useEffect, useRef } from 'react'
import { player } from '../../stores/player'
import { useVideoStore } from '../../stores/video'
import { playerClock } from '../player/clock'

/** Index of the segment being spoken at `ms` (last segment starting at or before it). */
export function activeSegmentIndex(segments: readonly TranscriptSegment[], ms: number): number {
  let low = 0
  let high = segments.length - 1
  let found = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if ((segments[mid]?.startMs ?? 0) <= ms) {
      found = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return found
}

/** A manual scroll pauses auto-follow for this long. */
const FOLLOW_PAUSE_MS = 5_000

/**
 * Transcript synced to playback (spec §69 item 15, §66 transcript text). The active line
 * is tracked with DOM writes so thousands of lines never re-render on each tick.
 */
export function TranscriptPanel() {
  const segments = useVideoStore((s) => s.segments)
  const listRef = useRef<HTMLOListElement>(null)
  const lastUserScroll = useRef(0)

  useEffect(() => {
    const list = listRef.current
    if (!list || segments.length === 0) return
    let active = -1
    const update = (ms: number) => {
      const index = activeSegmentIndex(segments, ms)
      if (index === active) return
      list.children[active]?.removeAttribute('data-active')
      active = index
      const item = list.children[index]
      if (!item) return
      item.setAttribute('data-active', 'true')
      if (Date.now() - lastUserScroll.current > FOLLOW_PAUSE_MS) item.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
    update(playerClock.get())
    return playerClock.subscribe(update)
  }, [segments])

  if (segments.length === 0) {
    return <p className="p-6 text-center text-ui text-tertiary">A transcrição aparece aqui quando estiver pronta.</p>
  }

  return (
    <ol
      ref={listRef}
      aria-label="Transcrição"
      onWheel={() => (lastUserScroll.current = Date.now())}
      onTouchMove={() => (lastUserScroll.current = Date.now())}
      className="selectable min-h-0 flex-1 overflow-y-auto pb-5 pl-2 pr-[max(0px,calc(0.5rem-var(--scrollbar-size,0px)))] pt-3 [scrollbar-gutter:stable]"
    >
      {segments.map((segment) => (
        <li key={segment.seq} className="group">
          <button
            type="button"
            onClick={() => player()?.seekTo(segment.startMs)}
            className="flex w-full gap-3 rounded-control px-2 py-1.5 text-left text-ui text-secondary transition-colors hover:bg-raised group-data-active:bg-focus-dim group-data-active:text-label"
          >
            <span className="tabular w-12 shrink-0 pt-px text-caption text-tertiary">{formatTimestamp(segment.startMs)}</span>
            <span>{segment.text}</span>
          </button>
        </li>
      ))}
    </ol>
  )
}
