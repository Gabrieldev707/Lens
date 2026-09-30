import { describe, expect, it, vi } from 'vitest'
import { pushEscape } from './escape-stack'

const esc = () => {
  const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
  window.dispatchEvent(event)
  return event
}

describe('Esc closes the topmost overlay only (spec §50)', () => {
  it('closes the settings sheet without dismissing the resume card below it', () => {
    const resume = { current: vi.fn() }
    const settings = { current: vi.fn() }
    const offResume = pushEscape(resume)
    const offSettings = pushEscape(settings)

    expect(esc().defaultPrevented).toBe(true)
    expect(settings.current).toHaveBeenCalledTimes(1)
    expect(resume.current).not.toHaveBeenCalled()

    offSettings()
    esc()
    expect(resume.current).toHaveBeenCalledTimes(1)
    offResume()
    expect(esc().defaultPrevented).toBe(false)
  })
})
