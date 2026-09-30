import { formatTimestamp } from '@lens/domain'
import { useEffect, useRef, useState } from 'react'
import { player, usePlayerStore } from '../../stores/player'
import { playerClock } from '../player/clock'
import { MarkerChips, TimelineMarkers } from './markers'

const KEY_STEP_MS = 5_000

/**
 * The study timeline under the player (spec §5.2: "visible without feeling like an
 * editor"): where the video is, the moments marked along it, and those moments listed.
 * The playhead is moved by direct DOM writes from the player clock, not React renders.
 */
export function Timeline() {
  const durationMs = usePlayerStore((s) => s.durationMs)
  const status = usePlayerStore((s) => s.status)
  const trackRef = useRef<HTMLDivElement>(null)
  const fillRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<{ x: number; ms: number } | null>(null)

  useEffect(() => {
    let lastSecond = -1
    const paint = (ms: number) => {
      const ratio = durationMs > 0 ? Math.min(1, ms / durationMs) : 0
      if (fillRef.current) fillRef.current.style.transform = `scaleX(${ratio})`
      if (headRef.current) headRef.current.style.left = `${ratio * 100}%`
      const second = Math.floor(ms / 1000)
      if (trackRef.current && second !== lastSecond) {
        lastSecond = second
        trackRef.current.setAttribute('aria-valuenow', String(second))
        trackRef.current.setAttribute('aria-valuetext', formatTimestamp(ms))
      }
    }
    paint(playerClock.get())
    return playerClock.subscribe(paint)
  }, [durationMs])

  const msAt = (clientX: number): number | null => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || durationMs <= 0) return null
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    return Math.round(ratio * durationMs)
  }

  const onPointerDown = (event: React.PointerEvent) => {
    const ms = msAt(event.clientX)
    if (ms === null) return
    event.currentTarget.setPointerCapture(event.pointerId)
    player()?.seekTo(ms)
  }

  const onPointerMove = (event: React.PointerEvent) => {
    const ms = msAt(event.clientX)
    const rect = trackRef.current?.getBoundingClientRect()
    if (ms === null || !rect) return setHover(null)
    setHover({ x: event.clientX - rect.left, ms })
    if (event.buttons === 1) player()?.seekTo(ms)
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    const controller = player()
    if (!controller) return
    if (event.key === 'ArrowLeft') controller.seekBy(-KEY_STEP_MS)
    else if (event.key === 'ArrowRight') controller.seekBy(KEY_STEP_MS)
    else if (event.key === 'Home') controller.seekTo(0)
    else if (event.key === 'End') controller.seekTo(durationMs)
    else return
    event.preventDefault()
  }

  const disabled = status === 'idle' || status === 'loading' || status === 'error'

  return (
    <div className="shrink-0 space-y-2 px-1">
      <div
        ref={trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="Posição no vídeo"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationMs / 1000)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKeyDown}
        className="group relative flex h-7 cursor-pointer items-center rounded-control"
      >
        <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-raised">
          <div ref={fillRef} className="absolute inset-0 origin-left scale-x-0 rounded-full bg-gradient-to-r from-focus/50 to-focus/80" />
        </div>
        <div
          ref={headRef}
          className="pointer-events-none absolute top-1/2 h-3.5 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-label shadow-[0_0_8px_rgb(143_162_255/0.5)] transition-transform duration-150 group-hover:scale-y-125"
        />
        <TimelineMarkers />
        {hover && (
          <div
            className="tabular pointer-events-none absolute -top-6 -translate-x-1/2 rounded-[6px] bg-raised px-1.5 py-0.5 text-caption text-label float"
            style={{ left: hover.x }}
          >
            {formatTimestamp(hover.ms)}
          </div>
        )}
      </div>
      <MarkerChips />
    </div>
  )
}
