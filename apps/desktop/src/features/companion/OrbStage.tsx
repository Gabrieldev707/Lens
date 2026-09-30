import {
  Component,
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { useSystemPreferences } from '../../lib/appearance'
import { useSettingsStore } from '../../stores/settings'
import { orbBudget } from './orb-model'
import { usePresenceState, type PresenceState } from './presence-state'

const Orb = lazy(() => import('./Orb'))

/** The orb is drawn at hero size and scaled down when it docks in the panel header. */
export const HERO_SIZE = 152
export const DOCK_SIZE = 40

/**
 * Where the orb can sit: the center of an empty conversation ("hero"), or its dock in the panel
 * header. When the conversation starts, the hero place disappears and the orb rises to the dock.
 */
type Place = 'hero' | 'dock'

interface OrbStageValue {
  /** The 3D orb is shown (setting on, WebGL works, it has not failed); otherwise a flat dot. */
  enabled: boolean
  state: PresenceState
  /** Ref callbacks that mark where the orb may sit. */
  place: Record<Place, (element: HTMLElement | null) => void>
}

const noop = () => undefined
const DISABLED: OrbStageValue = { enabled: false, state: 'idle', place: { hero: noop, dock: noop } }
const OrbStageContext = createContext<OrbStageValue>(DISABLED)

export function useOrbStage(): Pick<OrbStageValue, 'enabled' | 'state'> {
  return useContext(OrbStageContext)
}

/** The ref callback that marks a place where the orb may sit. */
export function useOrbPlace(where: Place): (element: HTMLElement | null) => void {
  return useContext(OrbStageContext).place[where]
}

/**
 * One orb for the whole companion panel (spec §31, ADR-016): a single WebGL canvas that moves
 * between its places instead of a second orb appearing, so the presence feels continuous.
 * `children` must be inside a positioned container: the orb floats over it.
 */
export function OrbStage({ children, onActivate }: { children: ReactNode; onActivate: () => void }) {
  const state = usePresenceState()
  const quality = useSettingsStore((s) => s.settings.performance.orbQuality)
  const reduceOnBattery = useSettingsStore((s) => s.settings.performance.reduceOrbOnBattery)
  const reduceMotionSetting = useSettingsStore((s) => s.settings.general.reduceMotion)
  const systemReducedMotion = useSystemPreferences().reducedMotion
  const reducedMotion = reduceMotionSetting || systemReducedMotion
  const hidden = useDocumentHidden()
  const onBattery = useOnBattery(reduceOnBattery)
  const [failed, setFailed] = useState(false)
  const [elements, setElements] = useState<Record<Place, HTMLElement | null>>({ hero: null, dock: null })
  const place = useMemo<OrbStageValue['place']>(
    () => ({
      hero: (element) => setElements((current) => (current.hero === element ? current : { ...current, hero: element })),
      dock: (element) => setElements((current) => (current.dock === element ? current : { ...current, dock: element })),
    }),
    [],
  )

  const enabled = quality !== 'off' && !failed && webglAvailable()
  const value = useMemo(() => ({ enabled, state, place }), [enabled, state, place])
  const at: Place = elements.hero ? 'hero' : 'dock'
  const budget = enabled
    ? orbBudget({ quality, state, hidden, reducedMotion, saveBattery: reduceOnBattery && onBattery, prominent: at === 'hero' })
    : null

  return (
    <OrbStageContext.Provider value={value}>
      {children}
      {budget && (
        <OrbBoundary onError={() => setFailed(true)}>
          <FloatingOrb target={elements[at]} at={at} state={state} budget={budget} reducedMotion={reducedMotion} onActivate={onActivate} />
        </OrbBoundary>
      )}
    </OrbStageContext.Provider>
  )
}

interface Placement {
  x: number
  y: number
  scale: number
}

const FLIGHT = 'transform 760ms cubic-bezier(0.16, 1, 0.3, 1)'

function FloatingOrb({
  target,
  at,
  state,
  budget,
  reducedMotion,
  onActivate,
}: {
  target: HTMLElement | null
  at: Place
  state: PresenceState
  budget: ReturnType<typeof orbBudget>
  reducedMotion: boolean
  onActivate: () => void
}) {
  const frame = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const [hovered, setHovered] = useState(false)
  // Only a change of place flies; the first placement and layout changes just move the orb.
  const [flight, setFlight] = useState({ at, flying: false })
  if (flight.at !== at) setFlight({ at, flying: !reducedMotion })
  const flying = flight.flying
  const land = () => setFlight((current) => (current.flying ? { ...current, flying: false } : current))

  useLayoutEffect(() => {
    const container = frame.current
    if (!container || !target) return
    const measure = () => {
      const outer = container.getBoundingClientRect()
      const inner = target.getBoundingClientRect()
      if (inner.width === 0) return
      const next = { x: inner.left - outer.left, y: inner.top - outer.top, scale: inner.width / HERO_SIZE }
      setPlacement((current) =>
        current && Math.abs(current.x - next.x) < 0.5 && Math.abs(current.y - next.y) < 0.5 && Math.abs(current.scale - next.scale) < 0.001
          ? current
          : next,
      )
    }
    // The observer reports once right away (the new place) and again whenever the place moves,
    // including without changing size (a banner opening above it): its container is watched too.
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    observer.observe(target)
    if (target.parentElement) observer.observe(target.parentElement)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [target])

  // A flight always ends, even if its transition never reports (e.g. nothing actually moved).
  useEffect(() => {
    if (!flying) return
    const timer = setTimeout(() => setFlight((current) => ({ ...current, flying: false })), 900)
    return () => clearTimeout(timer)
  }, [flying])

  const hero = at === 'hero'
  return (
    <div ref={frame} aria-hidden={!hero} className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {placement && (
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{
            width: HERO_SIZE,
            height: HERO_SIZE,
            transform: `translate3d(${placement.x}px, ${placement.y}px, 0) scale(${placement.scale})`,
            transition: flying ? FLIGHT : 'none',
          }}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget) land()
          }}
        >
          {/* A soft shadow on the "floor" under the resting orb; it shrinks as the orb rises. */}
          <span
            aria-hidden
            className={`orb-floor absolute bottom-1 left-[calc(50%-40px)] h-3 w-20 rounded-full transition-opacity duration-500 ${hero && !flying ? 'opacity-100' : 'opacity-0'}`}
          />
          <button
            type="button"
            tabIndex={hero ? 0 : -1}
            aria-label="Perguntar ao companion"
            onClick={onActivate}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onFocus={() => setHovered(true)}
            onBlur={() => setHovered(false)}
            className={`pointer-events-auto block size-full cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus/70 ${hero && !flying ? 'orb-float' : ''}`}
          >
            <Suspense fallback={<span aria-hidden className="orb-placeholder block size-full rounded-full" />}>
              <Orb state={state} budget={budget} size={HERO_SIZE} hovered={hovered} />
            </Suspense>
          </button>
        </div>
      )}
    </div>
  )
}

/** A WebGL failure (lost context, blocked GPU) turns the orb off; the panel shows the dot instead. */
class OrbBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidCatch() {
    this.props.onError()
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}

let webgl: boolean | null = null
function webglAvailable(): boolean {
  if (webgl === null) {
    try {
      const canvas = document.createElement('canvas')
      webgl = Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'))
    } catch {
      webgl = false
    }
  }
  return webgl
}

function useDocumentHidden(): boolean {
  return useSyncExternalStore(
    (listener) => {
      document.addEventListener('visibilitychange', listener)
      return () => document.removeEventListener('visibilitychange', listener)
    },
    () => document.hidden,
  )
}

interface BatteryLike extends EventTarget {
  charging: boolean
}

/**
 * True when running on battery. Only Chromium webviews (WebView2 on Windows) expose the
 * Battery Status API; elsewhere this stays false and the orb keeps its normal budget.
 */
function useOnBattery(enabled: boolean): boolean {
  const [onBattery, setOnBattery] = useState(false)
  useEffect(() => {
    const getBattery = (navigator as Navigator & { getBattery?: () => Promise<BatteryLike> }).getBattery
    if (!enabled || !getBattery) return
    let battery: BatteryLike | null = null
    const update = () => setOnBattery(battery ? !battery.charging : false)
    void getBattery
      .call(navigator)
      .then((b) => {
        battery = b
        update()
        b.addEventListener('chargingchange', update)
      })
      .catch(() => undefined)
    return () => battery?.removeEventListener('chargingchange', update)
  }, [enabled])
  return enabled && onBattery
}
