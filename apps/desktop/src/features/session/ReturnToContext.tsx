import { formatTimestamp } from '@lens/domain'
import { useEffect, useState } from 'react'
import { useCompanionStore } from '../../stores/companion'
import { useSessionStore } from '../../stores/session'
import { playerClock } from '../player/clock'

/** How long away from the app before LENS offers to rebuild the context (spec §28). */
export const RETURN_AFTER_MS = 15 * 60_000

/**
 * Spec §28 return-to-context: after a long absence mid-session, reconstruct the mental
 * state (thread + position) and offer a recap instead of silently resuming.
 */
export function ReturnToContext() {
  const thread = useSessionStore((s) => s.thread)
  const send = useCompanionStore((s) => s.send)
  const [returnedAtMs, setReturnedAtMs] = useState<number | null>(null)

  useEffect(() => {
    let hiddenSince: number | null = null
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenSince = Date.now()
      } else if (hiddenSince !== null) {
        if (Date.now() - hiddenSince >= RETURN_AFTER_MS) setReturnedAtMs(playerClock.get())
        hiddenSince = null
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  if (returnedAtMs === null) return null
  return (
    <div role="status" className="mx-3 mb-2 shrink-0 rounded-[12px] bg-focus-dim/50 px-3.5 py-3">
      <p className="text-ui text-label">
        Você estava em <span className="tabular font-medium">{formatTimestamp(returnedAtMs)}</span>.
        {thread ? ` ${thread.summary}` : ''}
      </p>
      <div className="mt-2 flex gap-3 text-ui">
        <button
          type="button"
          className="text-focus hover:underline"
          onClick={() => {
            setReturnedAtMs(null)
            void send('Me coloca de volta no contexto.', { mode: 'recap' })
          }}
        >
          Recapitular
        </button>
        <button type="button" className="text-secondary hover:text-label" onClick={() => setReturnedAtMs(null)}>
          Continuar
        </button>
      </div>
    </div>
  )
}
