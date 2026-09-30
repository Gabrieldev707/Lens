import { DEFAULT_SETTINGS } from '@lens/schemas'
import { describe, expect, it } from 'vitest'
import { applyAppearance, resolveAppearance } from './appearance'

const system = { dark: true, moreContrast: false, reducedMotion: false }
const general = DEFAULT_SETTINGS.general

describe('appearance settings (spec §49, §66)', () => {
  it('is dark by default and follows the system when asked', () => {
    expect(resolveAppearance(general, { ...system, dark: false }).theme).toBe('dark')
    expect(resolveAppearance({ ...general, theme: 'system' }, { ...system, dark: false }).theme).toBe('light')
    expect(resolveAppearance({ ...general, theme: 'light' }, system).theme).toBe('light')
  })

  it('honors the system asking for more contrast or less motion even with the settings off', () => {
    const appearance = resolveAppearance(general, { dark: true, moreContrast: true, reducedMotion: true })
    expect(appearance).toMatchObject({ contrast: 'high', reduceMotion: true })
    expect(resolveAppearance({ ...general, highContrast: true, reduceMotion: true }, system)).toMatchObject({ contrast: 'high', reduceMotion: true })
  })

  it('writes the attributes and the text scale CSS reads', () => {
    const root = document.createElement('html')
    applyAppearance({ theme: 'light', contrast: 'high', reduceMotion: true, fontScale: 1.2 }, root)
    expect(root.dataset).toMatchObject({ theme: 'light', contrast: 'high', reduceMotion: 'true' })
    expect(root.style.getPropertyValue('--font-scale')).toBe('1.2')
    expect(resolveAppearance({ ...general, fontScale: 3 }, system).fontScale).toBe(1.4)
  })
})
