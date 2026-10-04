import { Ellipsis, History, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { useEscape } from '../../lib/escape-stack'
import { useCompanionStore } from '../../stores/companion'
import { useQuizStore } from '../../stores/quiz'
import { useUiStore, type CompanionTab } from '../../stores/ui'
import { Tooltip } from '../../ui/Tooltip'
import { StudyPanel } from '../memory/StudyPanel'
import { SurfacedQuestion } from '../memory/SurfacedQuestion'
import { QuizPanel } from '../quiz/QuizPanel'
import { QuizSuggestion } from '../quiz/suggestion'
import { EndOfVideo } from '../session/EndOfVideo'
import { ReturnToContext } from '../session/ReturnToContext'
import { TranscriptPanel } from '../transcript/TranscriptPanel'
import { TranscriptStatus } from '../transcript/TranscriptStatus'
import { Conversation } from './Conversation'
import { OrbStage } from './OrbStage'
import { Presence } from './Presence'
import { ThreadHeader } from './ThreadHeader'

const TABS: { id: CompanionTab; label: string }[] = [
  { id: 'companion', label: 'Companion' },
  { id: 'transcript', label: 'Transcrição' },
  { id: 'study', label: 'Estudo' },
]

/** Companion panel (spec §5.1): secondary to the video, with the synced transcript alongside. */
export function CompanionPanel({ composerRef }: { composerRef: React.RefObject<HTMLTextAreaElement | null> }) {
  const tab = useUiStore((s) => s.companionTab)
  const videoEnded = useUiStore((s) => s.videoEnded)
  const quizAvailable = useQuizStore((s) => s.quiz !== null || s.phase !== 'idle' || s.error !== null)
  const quizOpen = useQuizStore((s) => s.visible) && quizAvailable
  const quizPhase = useQuizStore((s) => s.phase)

  // Touching the orb means "I want to ask": go to the conversation and focus the composer.
  const activate = () => {
    useQuizStore.getState().minimize()
    useUiStore.getState().setCompanionTab('companion')
    requestAnimationFrame(() => composerRef.current?.focus())
  }

  return (
    <aside aria-label="Companion" data-companion-panel className="surface relative flex w-[30%] min-w-[340px] max-w-[460px] shrink-0 flex-col overflow-hidden">
      <OrbStage onActivate={activate}>
        <header className="shrink-0 space-y-3 px-4 pb-3 pt-3.5">
          <div className="flex items-center gap-2">
            <Presence />
            <OptionsMenu />
          </div>
          <Tabs />
        </header>
        <TranscriptStatus />
        <ReturnToContext />
        <SurfacedQuestion />
        <QuizSuggestion />
        {tab === 'companion' && quizAvailable && (
          <div className="mx-4 mb-2 flex shrink-0 items-center gap-2 rounded-control bg-window p-1" role="group" aria-label="Conversa e quiz">
            <button type="button" aria-pressed={!quizOpen} onClick={() => useQuizStore.getState().minimize()} className="h-8 flex-1 rounded-control px-2 text-ui text-secondary hover:text-label aria-pressed:bg-raised aria-pressed:text-label">Conversa</button>
            <button type="button" aria-pressed={quizOpen} onClick={() => useQuizStore.getState().resume()} className="h-8 flex-1 rounded-control px-2 text-ui text-secondary hover:text-label aria-pressed:bg-raised aria-pressed:text-label">Quiz · {quizPhase === 'finished' ? 'concluído' : quizPhase === 'generating' ? 'preparando' : quizPhase === 'idle' ? 'tentar novamente' : 'em progresso'}</button>
          </div>
        )}
        {tab === 'companion' && <ThreadHeader />}
        <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="flex min-h-0 flex-1 flex-col">
          {tab === 'transcript' ? (
            <TranscriptPanel />
          ) : tab === 'study' ? (
            <StudyPanel />
          ) : quizOpen ? (
            <QuizPanel />
          ) : (
            <>
              {videoEnded && <EndOfVideo />}
              <Conversation composerRef={composerRef} />
            </>
          )}
        </div>
      </OrbStage>
    </aside>
  )
}

/** macOS-style segmented control; the selection slides between segments (§16). */
function Tabs() {
  const tab = useUiStore((s) => s.companionTab)
  const setTab = useUiStore((s) => s.setCompanionTab)
  const index = TABS.findIndex((t) => t.id === tab)
  return (
    <div
      role="tablist"
      aria-label="Painel do companion"
      className="relative flex rounded-[9px] bg-window p-0.5"
      onKeyDown={(event) => {
        // ARIA tabs pattern (§66 keyboard navigation): arrows move between tabs.
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1 : step ? (index + step + TABS.length) % TABS.length : -1
        if (target === -1) return
        event.preventDefault()
        const next = TABS[target]
        if (!next) return
        setTab(next.id)
        document.getElementById(`tab-${next.id}`)?.focus()
      }}
    >
      <span
        aria-hidden
        className="absolute inset-y-0.5 left-0.5 rounded-[7px] bg-raised shadow-[0_1px_2px_rgb(0_0_0/0.35),0_0_0_0.5px_rgb(255_255_255/0.06)] transition-transform duration-200 ease-[var(--ease-calm)]"
        style={{ width: `calc((100% - 4px) / ${TABS.length})`, transform: `translateX(${index * 100}%)` }}
      />
      {TABS.map((item) => (
        <button
          key={item.id}
          id={`tab-${item.id}`}
          type="button"
          role="tab"
          tabIndex={tab === item.id ? 0 : -1}
          aria-selected={tab === item.id}
          aria-controls={`panel-${item.id}`}
          onClick={() => setTab(item.id)}
          className="relative z-10 h-7 flex-1 rounded-[7px] text-ui text-secondary transition-colors duration-150 hover:text-label aria-selected:text-label"
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

/** Options for the companion: only existing actions, gathered in one quiet menu. */
function OptionsMenu() {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <Tooltip label="Opções">
        <button
          type="button"
          aria-label="Opções do companion"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex size-8 items-center justify-center rounded-control text-secondary transition-colors duration-150 hover:bg-raised hover:text-label aria-expanded:bg-raised aria-expanded:text-label"
        >
          <Ellipsis size={17} strokeWidth={1.8} />
        </button>
      </Tooltip>
      {open && <OptionsList onClose={() => setOpen(false)} />}
    </div>
  )
}

function OptionsList({ onClose }: { onClose: () => void }) {
  useEscape(onClose)
  const item = 'flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-ui text-label transition-colors hover:bg-hover'
  return (
    <>
      <button type="button" aria-hidden tabIndex={-1} className="fixed inset-0 z-30 cursor-default" onClick={onClose} />
      <div role="menu" className="glass absolute right-0 top-full z-40 mt-1.5 w-60 rounded-[12px] p-1 float">
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={() => {
            onClose()
            useQuizStore.getState().minimize()
            useUiStore.getState().setCompanionTab('companion')
            void useCompanionStore.getState().send('Me coloca de volta no contexto.', { mode: 'recap' })
          }}
        >
          <History size={15} strokeWidth={1.8} className="text-secondary" />
          Recapitular este trecho
        </button>
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={() => {
            onClose()
            useUiStore.getState().openSettingsSection('Companion')
          }}
        >
          <Settings2 size={15} strokeWidth={1.8} className="text-secondary" />
          Ajustes do companion
        </button>
      </div>
    </>
  )
}
