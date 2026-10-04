import { useEffect, useRef, useState } from 'react'
import { on } from '../../lib/events'
import { videosApi } from '../../lib/videos-api'
import { useCompanionStore } from '../../stores/companion'
import { useMarkersStore } from '../../stores/markers'
import { useSessionStore } from '../../stores/session'
import { useUiStore, type OpenVideo } from '../../stores/ui'
import { useVideoStore } from '../../stores/video'
import { useVoiceStore } from '../../stores/voice'
import { useQuizStore } from '../../stores/quiz'
import { useStudyMemoryStore } from '../../stores/study-memory'
import { useOpenQuestionSurfacing } from '../memory/SurfacedQuestion'
import { useQuizSuggestions } from '../quiz/suggestion'
import { usePauseOnBlur } from '../session/study-mode'
import { isMac } from '../../lib/platform'
import { focusContext, matchShortcut, type ShortcutAction } from '../../lib/shortcuts'
import { player } from '../../stores/player'
import { speechPlayer } from '../voice/speech'
import { CompanionPanel } from '../companion/CompanionPanel'
import { VideoStage } from '../player/VideoStage'
import { Timeline } from '../timeline/Timeline'
import { ActionBar } from './ActionBar'

/**
 * Spec §5.1: video (dominant) + companion, timeline and action bar below.
 * Opening follows spec §12.2 "Continue": seek to the stored position, restore thread,
 * recent messages and markers; the companion is ready when the view appears.
 */
export function StudyView({ video }: { video: OpenVideo }) {
  const composerRef = useRef<HTMLTextAreaElement>(null)
  // Tied to the video it belongs to: when another video opens in this view (a connection to
  // earlier study, §42), the player must not mount with the previous video's position.
  const [start, setStart] = useState<{ videoId: string; ms: number } | null>(null)
  useOpenQuestionSurfacing()
  useQuizSuggestions()
  usePauseOnBlur()

  useEffect(() => {
    let cancelled = false
    void useVideoStore.getState().load(video.videoId)
    void useMarkersStore.getState().load(video.videoId)
    void useStudyMemoryStore.getState().load(video.videoId)
    void useSessionStore
      .getState()
      .open(video.videoId)
      .then(async (session) => {
        if (cancelled) return
        // An explicit start (resume choice, link with t=) wins; otherwise continue where it stopped.
        setStart({ videoId: video.videoId, ms: video.startMs ?? session?.currentPositionMs ?? 0 })
        if (!session) return
        await Promise.all([useCompanionStore.getState().load(session.id), useQuizStore.getState().restore(session.id)])
        if (cancelled) return
        const intent = useUiStore.getState().consumeStudyIntent()
        if (intent?.kind === 'recap') {
          void useCompanionStore.getState().send('Me coloca de volta no contexto.', { mode: 'recap' })
        }
      })

    // Metadata may lack the duration; the player knows it exactly.
    const off = on('video.loaded', (event) => {
      if (event.durationMs > 0 && useVideoStore.getState().video?.durationMs === null) {
        void videosApi.reportDuration(video.videoId, event.durationMs).catch(() => undefined)
      }
    })
    const offEnded = on('video.completed', () => useUiStore.getState().setVideoEnded(true))
    // Keyboard shortcuts (spec §50, platform conflicts in ADR-014).
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return
      const action = matchShortcut(event, isMac, focusContext(event.target))
      if (!action) return
      event.preventDefault()
      runShortcut(action)
    }
    window.addEventListener('keydown', onKey)

    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
      useVoiceStore.getState().cancel()
      speechPlayer.stop()
      off()
      offEnded()
      useQuizStore.getState().close()
      useStudyMemoryStore.getState().clear()
      useCompanionStore.getState().reset()
      useSessionStore.getState().close()
      useMarkersStore.getState().clear()
      useVideoStore.getState().clear()
    }
  }, [video.videoId, video.startMs])

  // Spec §5.1/§5.2: the video column leads (~70%); timeline and actions belong to it.
  return (
    <div className="flex min-h-0 flex-1 gap-3 px-3 pb-3">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {start?.videoId !== video.videoId ? (
          <div className="min-h-0 flex-1 rounded-panel bg-stage" />
        ) : (
          <VideoStage key={video.sourceId} sourceId={video.sourceId} startMs={start.ms} />
        )}
        <Timeline />
        <ActionBar composerRef={composerRef} />
      </div>
      <CompanionPanel composerRef={composerRef} />
    </div>
  )
}

function runShortcut(action: ShortcutAction) {
  const ui = useUiStore.getState()
  switch (action) {
    case 'playPause':
      player()?.togglePlay()
      return
    case 'voice':
      void useVoiceStore.getState().toggle()
      return
    case 'mark':
      void useMarkersStore.getState().mark('important').catch(() => undefined)
      return
    case 'insight':
      void useMarkersStore.getState().mark('insight').catch(() => undefined)
      return
    case 'quiz':
      if (useQuizStore.getState().phase === 'generating') return
      ui.setCompanionTab('companion')
      void useQuizStore.getState().start('recent')
      return
    case 'challenge':
      useQuizStore.getState().minimize()
      ui.setCompanionTab('companion')
      void useCompanionStore.getState().send('Desafia a ideia deste momento do vídeo.', { mode: 'challenge' })
      return
    case 'returnToVideo':
      ;(document.activeElement as HTMLElement | null)?.blur()
      document.getElementById('video-stage')?.focus()
      return
  }
}
