import { describe, expect, it } from 'vitest'
import { hexToRgb, ORB_PALETTES, orbBudget, orbTarget, withHover } from './orb-model'
import { derivePresence, type PresenceInputs } from './presence-state'

const quiet: PresenceInputs = { voice: 'idle', companion: 'idle', speaking: false, failed: false, awaitingReply: false, micBlocked: false }

describe('presence state (spec §4.3)', () => {
  it('puts what is happening now ahead of what needs the user', () => {
    expect(derivePresence(quiet)).toBe('idle')
    expect(derivePresence({ ...quiet, voice: 'recording', companion: 'streaming' })).toBe('listening')
    expect(derivePresence({ ...quiet, voice: 'transcribing' })).toBe('transcribing')
    expect(derivePresence({ ...quiet, companion: 'thinking', failed: true })).toBe('thinking')
    expect(derivePresence({ ...quiet, speaking: true, awaitingReply: true })).toBe('speaking')
    expect(derivePresence({ ...quiet, speaking: true, companion: 'streaming' })).toBe('speaking')
    expect(derivePresence({ ...quiet, failed: true, awaitingReply: true })).toBe('error')
    expect(derivePresence({ ...quiet, awaitingReply: true, micBlocked: true })).toBe('waiting')
    expect(derivePresence({ ...quiet, micBlocked: true })).toBe('muted')
  })
})

describe('orb behavior per state (spec §31.2)', () => {
  it('gives each activity its own colors, so states are told apart at a glance', () => {
    const palettes = (['idle', 'listening', 'transcribing', 'thinking', 'speaking', 'muted', 'error'] as const).map((s) => orbTarget(s).palette)
    expect(new Set(palettes).size).toBe(palettes.length)
    for (const colors of Object.values(ORB_PALETTES)) for (const hex of colors) expect(hexToRgb(hex).every((c) => c >= 0 && c <= 1)).toBe(true)
  })

  it('pulses with the voice amplitude while speaking and listening', () => {
    expect(orbTarget('speaking', 1).energy).toBeGreaterThan(orbTarget('speaking', 0).energy)
    expect(orbTarget('speaking', 1).wobble).toBeGreaterThan(orbTarget('speaking', 0).wobble)
    expect(orbTarget('listening', 1).glow).toBeGreaterThan(orbTarget('listening', 0).glow)
    expect(orbTarget('listening', 5).energy).toBe(orbTarget('listening', 1).energy)
    expect(orbTarget('listening').wave).toBe(1)
  })

  it('shimmers finely when transcribing and orbits when thinking', () => {
    expect(orbTarget('transcribing').grain).toBe(1)
    expect(orbTarget('transcribing').speed).toBeGreaterThan(orbTarget('idle').speed * 3)
    expect(orbTarget('thinking').swirl).toBe(1)
    expect(orbTarget('idle').swirl).toBe(0)
  })

  it('flattens and mutes on error without an alarm red', () => {
    const error = orbTarget('error')
    expect(error.wobble).toBe(0)
    expect(error.flatten).toBeGreaterThan(0)
    expect(error.palette).toBe('caution')
    expect(orbTarget('muted').desaturate).toBeGreaterThan(0.5)
  })
})

describe('orb frame budget (spec §31.3)', () => {
  const base = { quality: 'medium' as const, state: 'thinking' as const, hidden: false, reducedMotion: false, saveBattery: false }

  it('caps the device pixel ratio', () => {
    for (const quality of ['low', 'medium', 'high'] as const) expect(orbBudget({ ...base, quality }).dpr[1]).toBeLessThanOrEqual(2)
    expect(orbBudget(base)).toEqual({ fps: 30, dpr: [1, 1.5] })
  })

  it('stops animating when hidden or with reduced motion', () => {
    expect(orbBudget({ ...base, hidden: true }).fps).toBe(0)
    expect(orbBudget({ ...base, reducedMotion: true }).fps).toBe(0)
  })

  it('slows calm states and saves battery', () => {
    expect(orbBudget({ ...base, quality: 'high', state: 'idle' }).fps).toBe(20)
    expect(orbBudget({ ...base, state: 'error' }).fps).toBe(8)
    expect(orbBudget({ ...base, quality: 'high', saveBattery: true })).toEqual({ fps: 15, dpr: [1, 1] })
  })

  it('gives the large resting orb a smoother breath, within the quality chosen', () => {
    expect(orbBudget({ ...base, quality: 'high', state: 'idle', prominent: true }).fps).toBe(30)
    expect(orbBudget({ ...base, quality: 'low', state: 'idle', prominent: true }).fps).toBe(20)
    expect(orbBudget({ ...base, state: 'idle', prominent: true, reducedMotion: true }).fps).toBe(0)
  })
})

describe('orb at rest and under the pointer', () => {
  it('breathes visibly at rest and wakes up under the pointer', () => {
    expect(orbTarget('idle').breathe).toBeGreaterThanOrEqual(0.03)
    const hovered = withHover(orbTarget('idle'))
    expect(hovered.energy).toBeGreaterThan(orbTarget('idle').energy)
    expect(hovered.glow).toBeGreaterThan(orbTarget('idle').glow)
    expect(hovered.palette).toBe('calm')
    expect(withHover(orbTarget('speaking', 1)).energy).toBeLessThanOrEqual(1)
  })
})
