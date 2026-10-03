import { formatTimestamp } from '@lens/domain'
import type { Message } from '@lens/schemas'
import { ArrowUp, Loader2, Mic, Plus, RotateCcw, Square, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { player } from '../../stores/player'
import { useCompanionStore } from '../../stores/companion'
import { useStudyMemoryStore } from '../../stores/study-memory'
import { useUiStore } from '../../stores/ui'
import { useVoiceStore } from '../../stores/voice'
import { VoiceNotices } from '../voice/VoiceNotices'
import { VoiceWaveform } from '../voice/VoiceButton'
import { Diagram } from '../diagrams/Diagram'
import { MessageText } from './MessageText'
import { HERO_SIZE, useOrbPlace, useOrbStage } from './OrbStage'
import { StudyConnections } from './StudyConnections'
import { prepareImage } from './prepare-image'

const STARTERS = ['O que ele quis dizer agora?', 'Me dá um exemplo', 'Discorda de mim']

export function Conversation({ composerRef }: { composerRef: React.RefObject<HTMLTextAreaElement | null> }) {
  const messages = useCompanionStore((s) => s.messages)
  const loaded = useCompanionStore((s) => s.loaded)
  const pendingText = useCompanionStore((s) => s.pendingText)
  const pendingImage = useCompanionStore((s) => s.pendingImage)
  const phase = useCompanionStore((s) => s.phase)
  const error = useCompanionStore((s) => s.error)
  const retry = useCompanionStore((s) => s.retry)
  const send = useCompanionStore((s) => s.send)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)

  const lastText = messages.at(-1)?.text
  useEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [messages.length, lastText, pendingText, error])

  const empty = messages.length === 0 && !pendingText

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const el = event.currentTarget
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
        className="selectable list-scroll min-h-0 flex-1 pb-4 pt-2"
        aria-busy={phase !== 'idle'}
      >
        {empty ? (
          loaded && <Welcome onStart={(starter) => void send(starter)} />
        ) : (
          <ol className="space-y-4">
            {messages.map((message, i) => (
              <li key={message.id}>
                {message.role === 'user' ? <UserMessage message={message} /> : <AssistantMessage message={message} isLast={i === messages.length - 1} />}
              </li>
            ))}
            {pendingText && (
              <li>
                <UserBubble text={pendingText} image={pendingImage} />
              </li>
            )}
          </ol>
        )}
        {error && (
          <div role="alert" className="mt-4 rounded-[14px] bg-raised/70 px-3.5 py-3 text-ui">
            <p className="text-label">{error.message}</p>
            {error.retryable && error.userMessageId && (
              <button
                type="button"
                onClick={() => void retry()}
                className="mt-2 inline-flex items-center gap-1.5 text-ui text-focus hover:underline"
              >
                <RotateCcw size={13} strokeWidth={2} />
                Tentar de novo
              </button>
            )}
          </div>
        )}
      </div>
      <AnswerAnnouncer />
      <ConversationModeBar />
      <VoiceNotices />
      <Composer composerRef={composerRef} />
    </div>
  )
}

/**
 * A new conversation: the orb rests at its center, breathing, until the first question sends it
 * up to the header (OrbStage). Without the orb, the same words and starters, centered.
 */
function Welcome({ onStart }: { onStart: (text: string) => void }) {
  const { enabled } = useOrbStage()
  const hero = useOrbPlace('hero')
  return (
    <div className="flex min-h-full flex-col items-center justify-center pb-2 pt-4 text-center">
      {enabled && <div ref={hero} aria-hidden className="shrink-0" style={{ width: HERO_SIZE, height: HERO_SIZE }} />}
      <p className={`${enabled ? 'mt-3' : ''} text-title font-medium text-label`}>Assistindo junto com você</p>
      <p className="mt-1.5 max-w-[30ch] text-body text-secondary">Pergunte sobre o que está vendo. Eu sei em que ponto do vídeo você está.</p>
      <div className="mt-5 flex flex-wrap justify-center gap-1.5">
        {STARTERS.map((starter) => (
          <button
            key={starter}
            type="button"
            onClick={() => onStart(starter)}
            className="rounded-full bg-raised/60 px-3 py-1.5 text-caption text-secondary transition-colors duration-150 hover:bg-raised hover:text-label"
          >
            {starter}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * Screen readers hear each answer once, when it is complete (§66), instead of every
 * streamed fragment. Only answers seen streaming are announced, never loaded history.
 */
function AnswerAnnouncer() {
  const [text, setText] = useState('')

  // Subscribing to the store (not to renders) sees every intermediate state, even when a
  // short answer streams and completes within one React render batch.
  useEffect(() => {
    const streaming = new Set<string>()
    return useCompanionStore.subscribe((state) => {
      for (const m of state.messages) {
        if (m.role !== 'assistant') continue
        if (m.status === 'streaming') streaming.add(m.id)
        else if (streaming.delete(m.id) && m.status === 'complete') setText(`Companion: ${m.text}`)
      }
    })
  }, [])

  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {text}
    </div>
  )
}

function UserMessage({ message }: { message: Message }) {
  return <UserBubble text={message.text} image={message.metadata.image ?? null} atMs={message.videoTimestampMs} voice={message.inputMode === 'voice'} />
}

function UserBubble({ text, image = null, atMs = null, voice = false }: { text: string; image?: string | null; atMs?: number | null; voice?: boolean }) {
  return (
    <div className="flex flex-col items-end">
      {atMs !== null && (
        <span className="tabular mb-1 mr-1 text-caption text-tertiary">
          {voice ? 'Voz' : 'Você'} · {formatTimestamp(atMs)}
        </span>
      )}
      <div className="max-w-[85%] rounded-[16px] rounded-br-[6px] bg-focus-dim p-2 text-ui text-label">
        {image && <img src={image} alt="Imagem anexada à pergunta" className="mb-1.5 max-h-56 max-w-full rounded-[10px] object-contain" />}
        <p className="whitespace-pre-wrap px-1.5 py-0.5">{text}</p>
      </div>
    </div>
  )
}

function AssistantMessage({ message, isLast }: { message: Message; isLast: boolean }) {
  const send = useCompanionStore((s) => s.send)
  const openStudy = useUiStore((s) => s.openStudy)
  const setTab = useUiStore((s) => s.setCompanionTab)
  // Select the stable array, filter outside: a selector returning a new array loops (zustand v5).
  const allNotices = useStudyMemoryStore((s) => s.notices)
  const notices = allNotices.filter((n) => n.messageId === message.id)
  const actions = message.metadata.actions ?? []
  const done = message.status === 'complete'
  return (
    <div className="rounded-[16px] rounded-tl-[6px] bg-raised/45 px-4 py-3 text-body text-label">
      <MessageText text={message.text} />
      {message.status === 'streaming' && <span aria-hidden className="ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 animate-pulse bg-focus" />}
      {actions.map((action, i) => {
        if (action.type === 'diagram') return <Diagram key={i} diagram={action.diagram} />
        if (action.type === 'open_video') {
          // Spec §42 step 7: reopen the video studied before, at the moment it discussed this.
          return (
            <button
              key={i}
              type="button"
              onClick={() => openStudy({ videoId: action.videoId, sourceId: action.sourceId, title: action.title, startMs: action.ms })}
              className="mt-2.5 flex w-full flex-col items-start rounded-control border border-separator px-3 py-2 text-left text-ui transition-colors hover:border-focus"
            >
              <span className="font-medium text-focus">
                Abrir “{action.title}”{action.ms !== null ? ` em ${formatTimestamp(action.ms)}` : ''}
              </span>
              <span className="text-caption text-secondary">{action.reason}</span>
            </button>
          )
        }
        if (action.type === 'seek' && !action.auto) {
          return (
            <button
              key={i}
              type="button"
              onClick={() => player()?.seekTo(action.ms)}
              className="mt-2.5 flex w-full items-center gap-2 rounded-control border border-separator px-3 py-2 text-left text-ui text-secondary transition-colors hover:border-focus hover:text-label"
            >
              <span className="tabular shrink-0 whitespace-nowrap font-medium text-focus">Rever a partir de {formatTimestamp(action.ms)}</span>
              <span className="min-w-0 truncate">{action.reason}</span>
            </button>
          )
        }
        return null
      })}
      {/* Etapa 3.2: where an answer drew on another video's study, and a way back to it. */}
      <StudyConnections
        connections={message.metadata.connections ?? []}
        actions={actions}
        onOpen={(c) => openStudy({ videoId: c.videoId, sourceId: c.sourceId, title: c.title, startMs: c.startMs })}
      />
      {notices.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {notices.map((notice) => (
            <li key={notice.id}>
              <button type="button" onClick={() => setTab('study')} className="text-left text-caption text-tertiary hover:text-secondary">
                {notice.text}
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* Spec §27 "I drifted" actions: replay (above), a 20-second recap, or continue. */}
      {isLast && done && message.mode === 'recap' && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Chip onClick={() => void send('Me dá um recap de 20 segundos do que eu perdi.', { mode: 'recap' })}>Recap de 20 segundos</Chip>
          <Chip onClick={() => player()?.play()}>Continuar mesmo assim</Chip>
        </div>
      )}
    </div>
  )
}

function Chip({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-full border border-separator px-2.5 py-1 text-caption text-secondary transition-colors hover:border-hover hover:text-label"
    >
      {children}
    </button>
  )
}

/**
 * A debate continues across messages (spec §20.2 "allow the user to respond"); this shows
 * it is on and lets the user leave it explicitly.
 */
function ConversationModeBar() {
  const messages = useCompanionStore((s) => s.messages)
  const forcedMode = useCompanionStore((s) => s.forcedMode)
  const leave = useCompanionStore((s) => s.leaveConversationMode)
  const last = messages.findLast((m) => m.role === 'assistant' && m.status === 'complete')
  if (last?.mode !== 'debate' || forcedMode !== null) return null
  return (
    <div className="flex shrink-0 items-center gap-2 px-4 pt-2 text-caption text-secondary" role="status">
      <span aria-hidden className="size-1.5 rounded-full bg-marker-concept" />
      <span className="flex-1">Debate em andamento: sua próxima mensagem continua a discussão.</span>
      <button type="button" onClick={leave} className="text-focus hover:underline">
        Sair do debate
      </button>
    </div>
  )
}

function Composer({ composerRef }: { composerRef: React.RefObject<HTMLTextAreaElement | null> }) {
  const phase = useCompanionStore((s) => s.phase)
  const send = useCompanionStore((s) => s.send)
  const cancel = useCompanionStore((s) => s.cancel)
  const text = useCompanionStore((s) => s.draft)
  const setText = useCompanionStore((s) => s.setDraft)
  const image = useCompanionStore((s) => s.draftImage)
  const voicePositionMs = useCompanionStore((s) => s.draftVoicePositionMs)
  const setImage = useCompanionStore((s) => s.setDraftImage)
  const fileInput = useRef<HTMLInputElement>(null)
  const [imageError, setImageError] = useState<string | null>(null)
  const busy = phase !== 'idle'

  // Keep the height right when text arrives from outside (voice preview, restored draft).
  useEffect(() => {
    const el = composerRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`
  }, [text, composerRef])

  const submit = async () => {
    if ((!text.trim() && !image) || busy) return
    const value = text
    const attached = image
    setText('')
    setImage(null)
    const result = await send(value, { ...(attached ? { image: attached } : {}), ...(voicePositionMs !== null ? { inputMode: 'voice', positionMs: voicePositionMs } : {}) })
    if ((result === 'ignored' || result === 'failed') && !useCompanionStore.getState().draft) setText(value, voicePositionMs !== null ? { voicePositionMs } : undefined)
    if (result === 'ignored' || result === 'failed') setImage(attached)
    else {
      useCompanionStore.setState({ draftVoicePositionMs: null })
      if (result === 'sent' && voicePositionMs !== null) await useVoiceStore.getState().afterAnswer()
    }
  }

  const attach = async (file: File) => {
    try {
      setImage(await prepareImage(file))
      setImageError(null)
    } catch (error) {
      setImageError((error as Error).message)
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
      className="shrink-0 px-4 pb-3 pt-2"
    >
      {image && (
        <div className="mb-2 flex items-center gap-2 rounded-[12px] border border-separator bg-window/70 p-2">
          <img src={image} alt="Prévia da imagem anexada" className="h-14 w-20 rounded-[7px] object-cover" />
          <span className="flex-1 text-caption text-secondary">Imagem pronta para enviar com a pergunta</span>
          <button type="button" onClick={() => setImage(null)} aria-label="Remover imagem" className="rounded-full p-1 text-secondary hover:bg-raised hover:text-label"><X size={15} /></button>
        </div>
      )}
      {imageError && <p role="alert" className="mb-2 text-caption text-danger">{imageError}</p>}
      <div className="flex items-end gap-1 rounded-[18px] bg-window py-1.5 pl-3.5 pr-1.5 shadow-[inset_0_0_0_1px_var(--color-hairline)] transition-shadow duration-150 focus-within:shadow-[inset_0_0_0_1px_var(--color-focus)]">
        <label htmlFor="companion-input" className="sr-only">
          Mensagem para o companion
        </label>
        <textarea
          id="companion-input"
          ref={composerRef}
          value={text}
          rows={1}
          onChange={(event) => setText(event.target.value)}
          onPaste={(event) => {
            const item = [...event.clipboardData.items].find((entry) => entry.type.startsWith('image/'))
            const file = item?.getAsFile()
            if (file) { event.preventDefault(); void attach(file) }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submit()
            }
          }}
          placeholder="Pergunte algo…"
          className="max-h-[132px] min-h-8 flex-1 resize-none bg-transparent py-1 text-ui leading-6 text-label outline-none placeholder:text-tertiary"
        />
        <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label="Selecionar imagem" onChange={(event) => { const file = event.target.files?.[0]; if (file) void attach(file); event.target.value = '' }} />
        <button type="button" onClick={() => fileInput.current?.click()} aria-label="Anexar" title="Anexar uma imagem (ou cole um print)" className="flex size-8 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-raised hover:text-label"><Plus size={17} strokeWidth={1.8} /></button>
        <ComposerVoice />
        {busy ? (
          <button type="button" onClick={cancel} aria-label="Parar resposta" className={iconButton}>
            <Square size={12} fill="currentColor" strokeWidth={0} />
          </button>
        ) : (
          <button type="submit" disabled={!text.trim() && !image} aria-label="Enviar" className={iconButton}>
            <ArrowUp size={15} strokeWidth={2.25} />
          </button>
        )}
      </div>
    </form>
  )
}

const iconButton =
  'flex size-8 shrink-0 items-center justify-center rounded-full bg-label text-window transition-[opacity,background-color] duration-150 hover:opacity-90 disabled:bg-raised disabled:text-tertiary'

/** Voice from the composer: the same tap-to-record flow as the action bar (§6.1). */
function ComposerVoice() {
  const phase = useVoiceStore((s) => s.phase)
  const toggle = useVoiceStore((s) => s.toggle)
  const recording = phase === 'recording'
  const busy = phase === 'transcribing' || phase === 'starting'
  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      aria-pressed={recording}
      aria-label={recording ? 'Parar e transcrever a gravação' : 'Perguntar por voz'}
      className={`flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-150 disabled:opacity-60 ${
        recording ? 'bg-focus text-window' : 'text-secondary hover:bg-raised hover:text-label'
      }`}
    >
      {busy ? <Loader2 size={15} className="animate-spin" /> : recording ? <VoiceWaveform /> : <Mic size={16} strokeWidth={1.8} />}
    </button>
  )
}
