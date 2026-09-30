import { useEffect } from 'react'
import { ConnectionBanner } from './features/layout/ConnectionBanner'
import { LibraryView } from './features/library/LibraryView'
import { StudyView } from './features/layout/StudyView'
import { TitleBar } from './features/layout/TitleBar'
import { ResumeCard } from './features/session/ResumeCard'
import { SettingsSheet } from './features/settings/SettingsSheet'
import { useAppearance } from './lib/appearance'
import { resumeApi } from './lib/study-api'
import { useSettingsStore } from './stores/settings'
import { useUiStore } from './stores/ui'

export function App() {
  const view = useUiStore((s) => s.view)
  const openVideo = useUiStore((s) => s.openVideo)
  const resume = useUiStore((s) => s.resume)
  const settingsOpen = useUiStore((s) => s.settingsOpen)
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen)
  useAppearance()

  // Spec §12.2: when LENS opens, offer to continue the last unfinished session.
  useEffect(() => {
    void (async () => {
      await useSettingsStore.getState().load()
      if (!useSettingsStore.getState().settings.study.returnToContext) return
      const { bundle } = await resumeApi.candidate().catch(() => ({ bundle: null }))
      if (bundle && useUiStore.getState().view === 'library') useUiStore.getState().setResume(bundle)
    })()
  }, [])

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <ConnectionBanner />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {view === 'study' && openVideo ? <StudyView video={openVideo} /> : <LibraryView />}
        {view === 'library' && resume && <ResumeCard bundle={resume} />}
        {settingsOpen && <SettingsSheet onClose={() => setSettingsOpen(false)} />}
      </div>
    </div>
  )
}
