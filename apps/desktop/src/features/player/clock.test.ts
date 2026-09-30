import { describe, expect, it, vi } from 'vitest'
import { emit, on } from '../../lib/events'
import { playerClock } from './clock'

describe('playerClock', () => {
  it('notifies subscribers only on change', () => {
    const listener = vi.fn()
    const unsubscribe = playerClock.subscribe(listener)
    playerClock.set(1000)
    playerClock.set(1000)
    playerClock.set(1250)
    unsubscribe()
    playerClock.set(2000)
    expect(listener.mock.calls).toEqual([[1000], [1250]])
    expect(playerClock.get()).toBe(2000)
  })
})

describe('event bus', () => {
  it('delivers typed events and isolates failing handlers', () => {
    const seen: number[] = []
    const offBroken = on('video.paused', () => {
      throw new Error('boom')
    })
    const off = on('video.paused', (event) => seen.push(event.positionMs))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    emit({ type: 'video.paused', positionMs: 42 })
    emit({ type: 'video.played', positionMs: 1 })
    off()
    offBroken()
    emit({ type: 'video.paused', positionMs: 99 })
    expect(seen).toEqual([42])
    expect(spy).toHaveBeenCalledOnce()
    spy.mockRestore()
  })
})
