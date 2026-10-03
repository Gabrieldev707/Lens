import { useRef } from 'react'
import { usePlayerStore } from '../../stores/player'
import { PictureOverlay, PLAYER_BAR, PlayerBar } from './PlayerOverlay'
import { YouTubePlayer } from './YouTubePlayer'

interface Props {
  sourceId: string
  startMs: number
  children?: React.ReactNode
}

/**
 * The black stage is the home of the experience (spec §3.1, §5.2 "video visually
 * dominant"): a rounded surface with the 16:9 frame fitted to the space left once the
 * controls' row is kept under it, picture and controls centered together.
 */
export function VideoStage({ sourceId, startMs, children }: Props) {
  const error = usePlayerStore((s) => s.error)
  const stageRef = useRef<HTMLElement>(null)
  const width = `min(100cqw, calc((100cqh - ${PLAYER_BAR}) * 16 / 9))`

  return (
    <section
      ref={stageRef}
      id="video-stage"
      tabIndex={-1}
      aria-label="Vídeo"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-panel bg-stage outline-none [container-type:size] shadow-[var(--shadow-surface)]"
    >
      <div className="relative aspect-video" style={{ width }}>
        <YouTubePlayer sourceId={sourceId} startMs={startMs} />
        <PictureOverlay stageRef={stageRef} />
        {error && (
          <div role="alert" className="absolute inset-0 flex items-center justify-center bg-stage/90 p-8 text-center">
            <p className="max-w-sm text-body text-secondary">{error}</p>
          </div>
        )}
      </div>
      <div style={{ width }}>
        <PlayerBar stageRef={stageRef} />
      </div>
      {children}
    </section>
  )
}
