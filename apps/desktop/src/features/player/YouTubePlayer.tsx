import { useEffect, useRef } from 'react'
import { usePlayerStore } from '../../stores/player'
import { PlayerController } from './controller'

interface Props {
  sourceId: string
  /** Initial position; later seeks go through the controller. */
  startMs: number
}

export function YouTubePlayer({ sourceId, startMs }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  // The start position only matters when a video mounts; changing it must not remount.
  const startRef = useRef(startMs)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const store = usePlayerStore.getState()
    const controller = new PlayerController(sourceId, (snapshot) => usePlayerStore.getState().applySnapshot(snapshot))
    store.attach(controller)
    void controller.mount(host, startRef.current)
    return () => {
      controller.destroy()
      usePlayerStore.getState().detach(controller)
    }
  }, [sourceId])

  return <div ref={hostRef} className="h-full w-full" />
}
