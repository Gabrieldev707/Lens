import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applySettingsPatch, DEFAULT_SETTINGS } from '@lens/schemas'
import { usePlayerStore } from '../../stores/player'
import { useSettingsStore } from '../../stores/settings'
import { usePauseOnBlur } from './study-mode'

function Probe() {
  usePauseOnBlur()
  return null
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  usePlayerStore.setState({ controller: null })
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS })
})

describe('pause when LENS loses focus', () => {
  it('pauses playback when study mode and pause on blur are enabled', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const pause = vi.fn()
    usePlayerStore.setState({ controller: { getSnapshot: () => ({ status: 'playing' }), pause } as never })
    const host = document.createElement('div')
    const root = createRoot(host)
    useSettingsStore.setState({ settings: applySettingsPatch(DEFAULT_SETTINGS, { study: { studyModeEnabled: true, pauseOnBlur: true } }) })
    await act(async () => root.render(<Probe />))
    window.dispatchEvent(new Event('blur'))
    await act(async () => vi.advanceTimersByTime(60))
    expect(pause).toHaveBeenCalledOnce()
    await act(async () => root.unmount())
  })
})
