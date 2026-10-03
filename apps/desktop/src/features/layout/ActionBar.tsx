import { formatTimestamp } from '@lens/domain'
import { Bookmark, HelpCircle, Lightbulb, MessageCircle, PenLine } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useMarkersStore } from '../../stores/markers'
import { useQuizStore } from '../../stores/quiz'
import { useUiStore } from '../../stores/ui'
import { MARKER_STYLE } from '../timeline/markers'
import { isMac } from '../../lib/platform'
import { shortcutList } from '../../lib/shortcuts'
import { Tooltip } from '../../ui/Tooltip'
import { VoiceButton } from '../voice/VoiceButton'

/**
 * Spec §5.1 action bar: Ask, Note, Quiz, Save, Mark, Voice.
 * Marking never interrupts the video; a short confirmation offers undo.
 */
export function ActionBar({ composerRef }: { composerRef: React.RefObject<HTMLTextAreaElement | null> }) {
  const quizBusy = useQuizStore((s) => s.phase === 'generating')
  const mark = useMarkersStore((s) => s.mark)
  const setTab = useUiStore((s) => s.setCompanionTab)
  const [noteOpen, setNoteOpen] = useState(false)

  return (
    // Same height (44px) and baseline as the companion's message box across the window.
    <div className="relative flex shrink-0 justify-center pb-3">
      <MarkConfirmation />
      {noteOpen && <NotePopover onClose={() => setNoteOpen(false)} />}
      <nav aria-label="Ações de estudo" className="flex items-center gap-0.5 rounded-full bg-panel p-1.5 shadow-[var(--shadow-surface)]">
        <ActionButton
          label="Perguntar"
          onClick={() => {
            setTab('companion')
            requestAnimationFrame(() => composerRef.current?.focus())
          }}
        >
          <MessageCircle size={15} strokeWidth={1.8} />
        </ActionButton>
        <ActionButton label="Nota" pressed={noteOpen} onClick={() => setNoteOpen((open) => !open)}>
          <PenLine size={15} strokeWidth={1.8} />
        </ActionButton>
        <ActionButton
          label="Quiz"
          shortcut={shortcut('quiz')}
          disabled={quizBusy}
          onClick={() => {
            setTab('companion')
            void useQuizStore.getState().start('recent')
          }}
        >
          <HelpCircle size={15} strokeWidth={1.8} />
        </ActionButton>
        <ActionButton label="Salvar insight" shortcut={shortcut('insight')} onClick={() => void mark('insight').catch(() => undefined)}>
          <Lightbulb size={15} strokeWidth={1.8} />
        </ActionButton>
        <ActionButton label="Marcar" shortcut={shortcut('mark')} onClick={() => void mark('important').catch(() => undefined)}>
          <Bookmark size={15} strokeWidth={1.8} />
        </ActionButton>
        <span aria-hidden className="mx-1 h-5 w-px bg-hairline" />
        <VoiceButton />
      </nav>
    </div>
  )
}

/** Shortcut label for a study action, from the same table Settings shows (§50). */
function shortcut(action: 'quiz' | 'insight' | 'mark'): string | undefined {
  return shortcutList(isMac).find((s) => s.action === action)?.keys
}

function NotePopover({ onClose }: { onClose: () => void }) {
  const mark = useMarkersStore((s) => s.mark)
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ref.current?.focus(), [])

  const save = async () => {
    const value = text.trim()
    if (!value) return
    const [first = value, ...rest] = value.split('\n')
    await mark('note', { title: first.slice(0, 200), ...(rest.length ? { content: rest.join('\n').trim() } : {}) }).catch(() => undefined)
    onClose()
  }

  return (
    <div className="glass absolute bottom-full left-1/2 z-20 mb-2.5 w-96 -translate-x-1/2 rounded-surface p-3 float">
      <label htmlFor="note-input" className="text-caption text-secondary">
        Nota neste momento do vídeo
      </label>
      <textarea
        id="note-input"
        ref={ref}
        rows={3}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void save()
        }}
        className="mt-1.5 w-full resize-none rounded-control border border-separator bg-window px-2.5 py-2 text-ui text-label outline-none focus:border-focus"
      />
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-7 rounded-control px-2.5 text-ui text-secondary hover:text-label">
          Cancelar
        </button>
        <button
          type="button"
          disabled={!text.trim()}
          onClick={() => void save()}
          className="h-7 rounded-control bg-label px-3 text-ui font-medium text-window disabled:opacity-40"
        >
          Salvar nota
        </button>
      </div>
    </div>
  )
}

function MarkConfirmation() {
  const marker = useMarkersStore((s) => s.lastCreated)
  const remove = useMarkersStore((s) => s.remove)
  const [dismissedId, setDismissedId] = useState<string | null>(null)

  useEffect(() => {
    if (!marker) return
    const timer = setTimeout(() => setDismissedId(marker.id), 4_000)
    return () => clearTimeout(timer)
  }, [marker])

  if (!marker || dismissedId === marker.id) return null
  const style = MARKER_STYLE[marker.type]
  const Icon = style.icon
  return (
    <div role="status" className="glass absolute bottom-full left-1/2 z-10 mb-2.5 flex -translate-x-1/2 items-center gap-2.5 rounded-full py-1.5 pl-3 pr-1.5 text-ui float">
      <Icon size={14} className={style.color} />
      <span className="max-w-72 truncate text-label">
        {style.label} em {formatTimestamp(marker.timestampMs)}: {marker.title}
      </span>
      <button
        type="button"
        onClick={() => {
          setDismissedId(marker.id)
          void remove(marker.id)
        }}
        className="rounded-full px-2.5 py-0.5 text-focus hover:bg-hover"
      >
        Desfazer
      </button>
    </div>
  )
}

export function ActionButton(props: {
  label: string
  shortcut?: string
  onClick: () => void
  disabled?: boolean
  pressed?: boolean
  children: React.ReactNode
}) {
  const button = (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      aria-pressed={props.pressed}
      className="flex h-8 items-center gap-1.5 rounded-full px-3 text-ui text-secondary transition-colors duration-150 hover:bg-raised hover:text-label disabled:opacity-40 disabled:hover:bg-transparent aria-pressed:bg-raised aria-pressed:text-label"
    >
      {props.children}
      <span>{props.label}</span>
    </button>
  )
  return props.shortcut ? (
    <Tooltip label={props.label} shortcut={props.shortcut} side="top">
      {button}
    </Tooltip>
  ) : (
    button
  )
}
