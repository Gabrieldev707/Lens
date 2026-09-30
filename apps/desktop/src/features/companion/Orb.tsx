import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import { type ShaderMaterial, Vector3 } from 'three'
import { speechPlayer } from '../voice/speech'
import { voiceLevel } from '../voice/recorder'
import { hexToRgb, ORB_PALETTES, orbTarget, withHover, type OrbBudget, type OrbPalette } from './orb-model'
import { ORB_FRAGMENT, ORB_VERTEX } from './orb-shaders'
import type { PresenceState } from './presence-state'

/**
 * The companion's presence as a small 3D orb (spec §31): a sphere drawn per pixel on one
 * quad, lit from within by the state's colors. Rendering is on demand at the budgeted frame
 * rate, stops when the window is hidden and becomes a single static frame with reduced
 * motion (§31.3, §66).
 */
export default function Orb({ state, budget, size, hovered = false }: { state: PresenceState; budget: OrbBudget; size: number; hovered?: boolean }) {
  return (
    <div aria-hidden style={{ width: size, height: size }} className="shrink-0">
      <Canvas
        frameloop="demand"
        dpr={budget.dpr}
        // The orb is scaled with a CSS transform when it docks (OrbStage): measure the layout size,
        // not the transformed one, or the scale would be applied twice.
        resize={{ offsetSize: true }}
        flat
        gl={{ alpha: true, antialias: false, powerPreference: 'low-power', premultipliedAlpha: true }}
        style={{ width: size, height: size }}
      >
        <Pacer fps={budget.fps} state={state} hovered={hovered} />
        <Sphere state={state} animate={budget.fps > 0} hovered={hovered} />
      </Canvas>
    </div>
  )
}

/** Drives on-demand rendering at a fixed rate instead of the display's refresh rate. */
function Pacer({ fps, state, hovered }: { fps: number; state: PresenceState; hovered: boolean }) {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    invalidate()
    if (fps <= 0) return
    const interval = 1000 / fps
    let last = 0
    let frame = requestAnimationFrame(function loop(now) {
      frame = requestAnimationFrame(loop)
      if (now - last >= interval - 2) {
        last = now
        invalidate()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [fps, state, hovered, invalidate])
  return null
}

type Uniforms = Record<'uTime' | 'uPhase' | 'uLevel' | 'uEnergy' | 'uGlow' | 'uWobble' | 'uSwirl' | 'uWave' | 'uGrain' | 'uBreathe' | 'uDesaturate' | 'uFlatten', { value: number }> &
  Record<'uColA' | 'uColB' | 'uColC', { value: Vector3 }>

const EASED = ['energy', 'glow', 'wobble', 'swirl', 'wave', 'grain', 'breathe', 'desaturate', 'flatten', 'speed'] as const

/** Read-only palette vectors; the color uniforms ease towards them. */
const PALETTES = Object.fromEntries(
  Object.entries(ORB_PALETTES).map(([name, colors]) => [name, colors.map((hex) => new Vector3(...hexToRgb(hex)))]),
) as Record<OrbPalette, Vector3[]>

function Sphere({ state, animate, hovered }: { state: PresenceState; animate: boolean; hovered: boolean }) {
  const material = useRef<ShaderMaterial>(null)
  const live = useRef({ ...orbTarget('idle'), level: 0, phase: 0, time: 0, first: true })
  const initialUniforms = useMemo<Uniforms>(() => {
    const [a, b, c] = ORB_PALETTES.calm.map((hex) => new Vector3(...hexToRgb(hex)))
    const zero = () => ({ value: 0 })
    return {
      uTime: zero(),
      uPhase: zero(),
      uLevel: zero(),
      uEnergy: zero(),
      uGlow: zero(),
      uWobble: zero(),
      uSwirl: zero(),
      uWave: zero(),
      uGrain: zero(),
      uBreathe: zero(),
      uDesaturate: zero(),
      uFlatten: zero(),
      uColA: { value: a ?? new Vector3() },
      uColB: { value: b ?? new Vector3() },
      uColC: { value: c ?? new Vector3() },
    }
  }, [])

  useFrame((_, rawDelta) => {
    const u = material.current?.uniforms as Uniforms | undefined
    if (!u) return
    const s = live.current
    const delta = Math.min(rawDelta, 0.1)
    const rawLevel = state === 'listening' ? voiceLevel.current() : state === 'speaking' ? speechPlayer.level() : 0
    // Static frames (reduced motion) snap to the target; animated ones ease towards it.
    const k = !animate || s.first ? 1 : 1 - Math.exp(-delta * 6)
    s.first = false
    s.level += (rawLevel - s.level) * (animate ? 1 - Math.exp(-delta * 14) : 0)
    const resting = orbTarget(state, s.level)
    const target = hovered ? withHover(resting) : resting
    for (const key of EASED) s[key] += (target[key] - s[key]) * k
    if (animate) {
      s.phase += delta * s.speed
      s.time += delta
    }

    u.uTime.value = s.time
    u.uPhase.value = s.phase
    u.uLevel.value = s.level
    u.uEnergy.value = s.energy
    u.uGlow.value = s.glow
    u.uWobble.value = s.wobble
    u.uSwirl.value = s.swirl
    u.uWave.value = s.wave
    u.uGrain.value = s.grain
    u.uBreathe.value = s.breathe
    u.uDesaturate.value = s.desaturate
    u.uFlatten.value = s.flatten
    const [a, b, c] = PALETTES[target.palette]
    if (a && b && c) {
      u.uColA.value.lerp(a, k)
      u.uColB.value.lerp(b, k)
      u.uColC.value.lerp(c, k)
    }
  })

  return (
    <mesh frustumCulled={false}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={material}
        uniforms={initialUniforms}
        vertexShader={ORB_VERTEX}
        fragmentShader={ORB_FRAGMENT}
        transparent
        premultipliedAlpha
        depthWrite={false}
        depthTest={false}
      />
    </mesh>
  )
}
