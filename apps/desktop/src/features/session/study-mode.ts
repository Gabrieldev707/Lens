import { useEffect } from 'react'
import { player } from '../../stores/player'
import { useSettingsStore } from '../../stores/settings'

/**
 * Study Mode "pause when the app loses focus" (spec §29). Opt-in: nothing is locked by
 * default. Clicking into the YouTube player moves focus to its iframe, which also blurs
 * the window, so the pause only happens when the document itself lost focus.
 */
export function usePauseOnBlur() {
  const enabled = useSettingsStore((s) => s.settings.study.studyModeEnabled && s.settings.study.pauseOnBlur)

  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const pauseIfAway = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        if (!document.hidden && document.hasFocus()) return
        const controller = player()
        const status = controller?.getSnapshot().status
        if (status === 'playing' || status === 'buffering') controller?.pause()
      }, 50)
    }
    const onVisibility = () => {
      if (document.hidden) pauseIfAway()
    }
    window.addEventListener('blur', pauseIfAway)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener('blur', pauseIfAway)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled])
}
