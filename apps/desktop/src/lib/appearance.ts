import type { Settings } from '@lens/schemas'
import { useEffect, useSyncExternalStore } from 'react'
import { useSettingsStore } from '../stores/settings'

/**
 * Applies the appearance settings (spec §49 General, §66 accessibility) to <html>:
 * theme, text size, high contrast and reduced motion. CSS reads the data attributes.
 */
export interface Appearance {
  theme: 'dark' | 'light'
  contrast: 'normal' | 'high'
  reduceMotion: boolean
  fontScale: number
}

export interface SystemPreferences {
  dark: boolean
  moreContrast: boolean
  reducedMotion: boolean
}

export function resolveAppearance(general: Settings['general'], system: SystemPreferences): Appearance {
  return {
    theme: general.theme === 'system' ? (system.dark ? 'dark' : 'light') : general.theme,
    // The system asking for more contrast or less motion is honored even with the setting off.
    contrast: general.highContrast || system.moreContrast ? 'high' : 'normal',
    reduceMotion: general.reduceMotion || system.reducedMotion,
    fontScale: Math.min(1.4, Math.max(0.85, general.fontScale)),
  }
}

export function applyAppearance(appearance: Appearance, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = appearance.theme
  root.dataset.contrast = appearance.contrast
  root.dataset.reduceMotion = String(appearance.reduceMotion)
  root.style.setProperty('--font-scale', String(appearance.fontScale))
}

/**
 * How wide a thin scrollbar is on this platform (0 where scrollbars overlay the content), as
 * `--scrollbar-size`: panel lists give it back so their content lines up with the rows around them.
 */
export function measureScrollbar(root: HTMLElement = document.documentElement): void {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll;scrollbar-width:thin'
  document.body.appendChild(probe)
  root.style.setProperty('--scrollbar-size', `${probe.offsetWidth - probe.clientWidth}px`)
  probe.remove()
}

const QUERIES = {
  dark: '(prefers-color-scheme: dark)',
  moreContrast: '(prefers-contrast: more)',
  reducedMotion: '(prefers-reduced-motion: reduce)',
} as const

let cached: SystemPreferences | null = null
function readSystem(): SystemPreferences {
  const next = {
    dark: window.matchMedia(QUERIES.dark).matches,
    moreContrast: window.matchMedia(QUERIES.moreContrast).matches,
    reducedMotion: window.matchMedia(QUERIES.reducedMotion).matches,
  }
  if (!cached || cached.dark !== next.dark || cached.moreContrast !== next.moreContrast || cached.reducedMotion !== next.reducedMotion) cached = next
  return cached
}

function subscribeSystem(listener: () => void): () => void {
  const lists = Object.values(QUERIES).map((query) => window.matchMedia(query))
  for (const list of lists) list.addEventListener('change', listener)
  return () => {
    for (const list of lists) list.removeEventListener('change', listener)
  }
}

export function useSystemPreferences(): SystemPreferences {
  return useSyncExternalStore(subscribeSystem, readSystem)
}

/** Keeps <html> in sync with the settings and the system preferences. */
export function useAppearance(): Appearance {
  const general = useSettingsStore((s) => s.settings.general)
  const system = useSystemPreferences()
  const appearance = resolveAppearance(general, system)
  const { theme, contrast, reduceMotion, fontScale } = appearance
  useEffect(() => applyAppearance({ theme, contrast, reduceMotion, fontScale }), [theme, contrast, reduceMotion, fontScale])
  return appearance
}
