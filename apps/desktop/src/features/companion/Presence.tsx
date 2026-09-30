import { DOCK_SIZE, useOrbPlace, useOrbStage } from './OrbStage'
import { PRESENCE_LABEL, type PresenceState } from './presence-state'

/**
 * The companion's identity in the panel header (spec §4.3, §31): the orb's dock, name and a
 * quiet status line. The 3D orb itself floats above the panel (OrbStage) and settles here once
 * the conversation starts; without it, a flat dot carries the same states. The state is always
 * also given as text, never by color or motion alone (§66).
 */
export function Presence() {
  const { enabled, state } = useOrbStage()
  const dock = useOrbPlace('dock')
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <span ref={dock} className="-m-1 flex shrink-0 items-center justify-center" style={{ width: DOCK_SIZE, height: DOCK_SIZE }}>
        {!enabled && <PresenceDot state={state} />}
      </span>
      <div className="min-w-0">
        <h2 className="text-title font-medium leading-5 text-label">Companion</h2>
        <p role="status" data-presence={state} className="truncate text-caption text-tertiary">
          <span className="sr-only">Companion: </span>
          {PRESENCE_LABEL[state]}
        </p>
      </div>
    </div>
  )
}

const DOT_CLASS: Record<PresenceState, string> = {
  idle: 'bg-secondary/50',
  waiting: 'bg-focus/70',
  listening: 'animate-pulse bg-danger',
  transcribing: 'animate-pulse bg-focus',
  thinking: 'animate-pulse bg-focus',
  streaming: 'animate-pulse bg-focus',
  speaking: 'animate-pulse bg-focus',
  muted: 'bg-tertiary/60',
  error: 'bg-marker-important/70',
}

function PresenceDot({ state }: { state: PresenceState }) {
  return <span aria-hidden className={`size-2.5 rounded-full transition-colors ${DOT_CLASS[state]}`} />
}
