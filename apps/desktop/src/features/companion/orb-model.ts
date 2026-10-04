import type { PresenceState } from './presence-state'

/**
 * What the orb looks like in each presence state (spec §31.2), kept apart from the
 * renderer so the mapping and the frame budget (§31.3) are testable without WebGL.
 * Style: "Aurora", bands of state-colored light flowing inside a glass sphere.
 */
export interface OrbTarget {
  /** Brightness of the light inside the sphere. */
  energy: number
  /** Rim light and outer halo. */
  glow: number
  /** Edge wobble (the surface responding to sound). */
  wobble: number
  /** How fast the inner light flows. */
  speed: number
  /** Orbiting highlight and domain swirl (thinking). */
  swirl: number
  /** Directional waveform across the sphere (listening). */
  wave: number
  /** Fine inner shimmer (transcribing). */
  grain: number
  /** Idle breathing (scale oscillation amplitude). */
  breathe: number
  desaturate: number
  /** Vertical squash for the error state ("muted/flattened", §31.2). */
  flatten: number
  palette: OrbPalette
}

export type OrbPalette = 'calm' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'muted' | 'caution'

/** Three colors per palette (sRGB): two flowing bands and a highlight. */
export const ORB_PALETTES: Record<OrbPalette, [string, string, string]> = {
  calm: ['#4fd1e8', '#6d6afc', '#a88bff'],
  listening: ['#ff7a6b', '#ff4f9a', '#ffb36b'],
  transcribing: ['#6fe3ff', '#8fb7ff', '#ffffff'],
  thinking: ['#8f6bff', '#4f8cff', '#e0d4ff'],
  speaking: ['#3fd9ff', '#2fe0b4', '#baf7ff'],
  muted: ['#8e8e93', '#636366', '#aeaeb2'],
  caution: ['#e8a33c', '#c46b2b', '#f5d08a'],
}

const REST: OrbTarget = {
  energy: 0.35,
  glow: 0.35,
  wobble: 0.02,
  speed: 0.38,
  swirl: 0,
  wave: 0,
  grain: 0,
  // A slow, visible breath (one cycle every ~5 s): at rest the companion still looks present.
  breathe: 0.035,
  desaturate: 0,
  flatten: 0,
  palette: 'calm',
}

/**
 * `level` is the live audio amplitude 0..1: microphone input while listening, voice
 * output while speaking (§31.2 "surface response", "amplitude-reactive pulse").
 */
export function orbTarget(state: PresenceState, level = 0): OrbTarget {
  const l = Math.max(0, Math.min(1, level))
  switch (state) {
    case 'idle':
      return REST
    case 'waiting':
      return { ...REST, energy: 0.5, glow: 0.5, breathe: 0.035 }
    case 'listening':
      return { ...REST, energy: 0.55 + 0.4 * l, glow: 0.5 + 0.4 * l, wobble: 0.03 + 0.06 * l, wave: 1, speed: 0.7, breathe: 0, palette: 'listening' }
    case 'transcribing':
      return { ...REST, energy: 0.5, glow: 0.45, grain: 1, speed: 1.4, breathe: 0, palette: 'transcribing' }
    case 'thinking':
      return { ...REST, energy: 0.55, glow: 0.5, swirl: 1, speed: 0.8, breathe: 0, palette: 'thinking' }
    case 'streaming':
      return { ...REST, energy: 0.6, glow: 0.55, speed: 0.6, breathe: 0.015, palette: 'speaking' }
    case 'speaking':
      return { ...REST, energy: 0.55 + 0.45 * l, glow: 0.5 + 0.5 * l, wobble: 0.02 + 0.04 * l, speed: 0.8, breathe: 0.04 * l, palette: 'speaking' }
    case 'muted':
      return { ...REST, energy: 0.15, glow: 0.08, wobble: 0, speed: 0.08, breathe: 0.01, desaturate: 0.9, palette: 'muted' }
    case 'error':
      return { ...REST, energy: 0.3, glow: 0.2, wobble: 0, speed: 0.1, breathe: 0, desaturate: 0.3, flatten: 0.12, palette: 'caution' }
  }
}

/** Under the pointer the orb wakes up a little: brighter, faster light, a livelier edge. */
export function withHover(target: OrbTarget): OrbTarget {
  return {
    ...target,
    energy: Math.min(1, target.energy + 0.2),
    glow: Math.min(1, target.glow + 0.3),
    speed: target.speed * 1.35,
    wobble: target.wobble + 0.015,
  }
}

export type OrbQuality = 'low' | 'medium' | 'high'

export interface OrbBudgetInput {
  quality: OrbQuality
  state: PresenceState
  hidden: boolean
  reducedMotion: boolean
  /** On battery with "reduce orb animation on battery" enabled (§49). */
  saveBattery: boolean
  /** Large, at the center of an empty conversation: calm states need smoother motion there. */
  prominent?: boolean
}

export interface OrbBudget {
  /** Frames per second to render; 0 = render only when the state changes. */
  fps: number
  /** Device-pixel-ratio range handed to the canvas (capped, §31.3). */
  dpr: [number, number]
}

const BY_QUALITY: Record<OrbQuality, OrbBudget> = {
  low: { fps: 20, dpr: [1, 1] },
  medium: { fps: 30, dpr: [1, 1.5] },
  high: { fps: 60, dpr: [1, 2] },
}

/** Slow states do not need more frames than this to look smooth. */
const CALM_FPS: Partial<Record<PresenceState, number>> = { idle: 20, waiting: 20, muted: 8, error: 8 }
/** A large orb shows the steps of a slow breath: it gets a little more. */
const PROMINENT_CALM_FPS = 30

export function orbBudget(input: OrbBudgetInput): OrbBudget {
  const base = BY_QUALITY[input.quality]
  if (input.hidden || input.reducedMotion) return { ...base, fps: 0 }
  const calm = CALM_FPS[input.state]
  const cap = calm !== undefined && input.prominent ? Math.max(calm, PROMINENT_CALM_FPS) : (calm ?? base.fps)
  const fps = Math.max(1, Math.min(base.fps, cap))
  if (input.saveBattery) return { fps: Math.min(fps, 15), dpr: [1, 1] }
  return { ...base, fps }
}

/** sRGB hex → 0..1 triple, handed to the shader as is (no color management). */
export function hexToRgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
}
