import { parseIntent, type LocalCommand } from '@lens/domain'
import type { CompanionMode, InputMode, Message, MessageAction, TurnEvent } from '@lens/schemas'
import { create } from 'zustand'
import { ApiRequestError } from '../lib/api'
import { sessionsApi } from '../lib/sessions-api'
import { streamTurn } from '../lib/turn-stream'
import { useMarkersStore } from './markers'
import { useStudyMemoryStore } from './study-memory'
import { SentenceSplitter, speechPlayer } from '../features/voice/speech'
import { player } from './player'
import { settings } from './settings'
import { useQuizStore } from './quiz'
import { useSessionStore } from './session'
import { useUiStore } from './ui'

/**
 * Companion state (spec §37.2). `phase` drives the presence indicator (orb states §4.3):
 * thinking = waiting for the first token, streaming = answer arriving.
 */
export type CompanionPhase = 'idle' | 'thinking' | 'streaming'

export interface TurnError {
  message: string
  retryable: boolean
  userMessageId: string | null
}

interface SendOptions {
  inputMode?: InputMode
  mode?: CompanionMode
  image?: string
  /** Video time the question refers to; voice freezes it when recording starts (§6.3). */
  positionMs?: number
}

interface CompanionState {
  messages: Message[]
  /** The session's messages have arrived: an empty list now really means a new conversation. */
  loaded: boolean
  phase: CompanionPhase
  error: TurnError | null
  /** Text of a question not yet acknowledged by the server (optimistic echo). */
  pendingText: string | null
  pendingImage: string | null
  /** Composer contents; voice preview (§6.1) writes the transcript here. */
  draft: string
  draftImage: string | null
  draftVoicePositionMs: number | null
  /** Mode forced on the next question (leaving a debate explicitly). */
  forcedMode: CompanionMode | null
  leaveConversationMode: () => void
  setDraft: (text: string, options?: { voicePositionMs: number }) => void
  setDraftImage: (image: string | null) => void
  load: (sessionId: string) => Promise<void>
  /** Returns 'command' when the text was a local command executed without the companion. */
  /** 'failed' means the question never reached the server: the caller should keep the text. */
  send: (text: string, options?: SendOptions) => Promise<'sent' | 'command' | 'ignored' | 'failed'>
  retry: () => Promise<void>
  cancel: () => void
  reset: () => void
}

let controller: AbortController | null = null
/** Increments per turn; stale turns never change the current phase. */
let turnSeq = 0

/** Runs a voice/typed command locally (spec §6.4: commands are intents, not chat). */
export function runLocalCommand(command: LocalCommand): boolean {
  if (command.kind === 'start_quiz') {
    // The structured quiz (recall/understanding/application), same as the Quiz button.
    if (!useSessionStore.getState().session) return false
    useUiStore.getState().setCompanionTab('companion')
    void useQuizStore.getState().start('recent')
    return true
  }
  const p = player()
  if (!p) return false
  switch (command.kind) {
    case 'pause':
      p.pause()
      return true
    case 'play':
      p.play()
      return true
    case 'seek_relative':
      p.seekBy(command.deltaMs)
      return true
    case 'replay':
      p.seekBy(command.deltaMs)
      p.play()
      return true
    case 'mark':
      void useMarkersStore.getState().mark(command.markerType).catch(() => undefined)
      return true
    case 'save_insight':
      void useMarkersStore.getState().mark('insight').catch(() => undefined)
      return true
  }
}

/** An item of a video other than the one being studied (its change shows as a connection). */
const fromAnotherStudy = (videoId: string | null) => {
  const current = useSessionStore.getState().session?.videoId
  return videoId !== null && current !== undefined && videoId !== current
}

const HYPOTHESIS_NOTICE = {
  created: 'Hipótese registrada',
  supported: 'Sua hipótese ganhou apoio',
  challenged: 'Sua hipótese foi contestada',
  revised: 'Hipótese revista',
  retired: 'Hipótese aposentada',
} as const

const QUESTION_NOTICE = {
  opened: 'Pergunta aberta guardada',
  reopened: 'Pergunta reaberta',
  resolved: 'Pergunta aberta respondida',
} as const

export const useCompanionStore = create<CompanionState>((set, get) => {
  const lastAnswerId = () => get().messages.findLast((m) => m.role === 'assistant')?.id ?? null
  const upsert = (message: Message) =>
    set((state) => {
      const index = state.messages.findIndex((m) => m.id === message.id)
      if (index === -1) return { messages: [...state.messages, message] }
      const messages = state.messages.slice()
      messages[index] = message
      return { messages }
    })

  /** Phase changes from a turn only apply while it is still the latest turn. */
  const setPhaseFor = (token: number, patch: Partial<Pick<CompanionState, 'phase' | 'error' | 'pendingText' | 'pendingImage'>>) => {
    if (token === turnSeq) set(patch)
  }

  const handleEvent = (token: number, event: TurnEvent, speech: SentenceSplitter | null) => {
    switch (event.type) {
      case 'turn.started':
        set({ pendingText: null, pendingImage: null })
        upsert(event.userMessage)
        break
      case 'answer.delta': {
        const current = get().messages.find((m) => m.id === event.messageId)
        if (current) {
          upsert({ ...current, text: current.text + event.delta })
        } else {
          const sessionId = useSessionStore.getState().session?.id ?? ''
          upsert(placeholder(event.messageId, sessionId, event.delta))
        }
        setPhaseFor(token, { phase: 'streaming' })
        if (speech) for (const sentence of speech.push(event.delta)) speechPlayer.enqueue(sentence)
        break
      }
      case 'action': {
        const current = get().messages.find((m) => m.id === event.messageId)
        const base = current ?? placeholder(event.messageId, useSessionStore.getState().session?.id ?? '', '')
        const actions: MessageAction[] = [...(base.metadata.actions ?? []), event.action]
        upsert({ ...base, metadata: { ...base.metadata, actions } })
        if (event.action.type === 'seek' && event.action.auto) player()?.seekTo(event.action.ms)
        if (event.action.type === 'marker') {
          const session = useSessionStore.getState().session
          if (session) {
            useMarkersStore.getState().add({
              id: event.action.markerId,
              sessionId: session.id,
              videoId: session.videoId,
              timestampMs: event.action.ms,
              type: event.action.markerType,
              title: event.action.title,
              content: null,
              createdBy: 'assistant',
              createdAt: new Date().toISOString(),
            })
          }
        }
        break
      }
      case 'answer.done':
        upsert(event.message)
        if (speech) for (const sentence of speech.flush()) speechPlayer.enqueue(sentence)
        // The answer is complete: the user can ask again while reflection finishes.
        setPhaseFor(token, { phase: 'idle' })
        break
      case 'thread.updated':
        useSessionStore.getState().setThread(event.thread)
        break
      case 'thread.stale':
        useSessionStore.getState().markThreadStale()
        break
      // Long-term memory kept by the reflection (spec §15, §16, §40): update the lists and
      // acknowledge it quietly under the answer that produced it.
      case 'hypothesis.saved': {
        const memory = useStudyMemoryStore.getState()
        memory.upsertHypothesis(event.hypothesis)
        // One of another study that changed here is shown as a connection instead (Etapa 3.3).
        if (fromAnotherStudy(event.hypothesis.videoId) && event.change !== 'created') break
        memory.notify({ id: `${event.hypothesis.id}:${event.change}`, messageId: lastAnswerId(), text: `${HYPOTHESIS_NOTICE[event.change]}: “${event.hypothesis.statement}”` })
        break
      }
      case 'question.saved': {
        const memory = useStudyMemoryStore.getState()
        memory.upsertOpenQuestion(event.question)
        if (fromAnotherStudy(event.question.videoId) && event.change === 'resolved') break
        const label = QUESTION_NOTICE[event.change]
        memory.notify({ id: `${event.question.id}:${event.change}`, messageId: lastAnswerId(), text: `${label}: “${event.question.question}”` })
        break
      }
      // The reflection used another study (Etapa 3.3): the answer's connections, updated.
      case 'connections.updated':
        set((state) => ({
          messages: state.messages.map((m) => (m.id === event.messageId ? { ...m, metadata: { ...m.metadata, connections: event.connections } } : m)),
        }))
        break
      case 'memory.saved': {
        const memory = useStudyMemoryStore.getState()
        memory.addMemory(event.memory)
        if (!event.merged) memory.notify({ id: event.memory.id, messageId: lastAnswerId(), text: `Guardei na memória: “${event.memory.content}”` })
        break
      }
      case 'turn.completed':
        setPhaseFor(token, { phase: 'idle' })
        break
      case 'error':
        // The unfinished answer leaves the view; the question stays for the retry.
        set((state) => ({ messages: state.messages.filter((m) => !(m.role === 'assistant' && m.status === 'streaming')) }))
        setPhaseFor(token, {
          phase: 'idle',
          pendingText: null,
          pendingImage: null,
          error: event.code === 'cancelled' ? null : { message: event.message, retryable: event.retryable, userMessageId: event.userMessageId },
        })
        break
      default:
        break
    }
  }

  /** Returns whether the server acknowledged the turn (its question is persisted). */
  const run = async (body: Parameters<typeof streamTurn>[1]): Promise<boolean> => {
    const session = useSessionStore.getState().session
    if (!session) return false
    let started = false
    const token = ++turnSeq
    // Spoken reply for voice questions when enabled (spec §6.1 step 9).
    const speech = body.inputMode === 'voice' && settings().voice.replyWithVoice ? new SentenceSplitter() : null
    // A previous turn may still be streaming its reflection: let it finish on its own.
    const turnController = new AbortController()
    controller = turnController
    set({ phase: 'thinking', error: null })
    try {
      await streamTurn(
        session.id,
        body,
        (event) => {
          if (event.type === 'turn.started') started = true
          handleEvent(token, event, speech)
        },
        turnController.signal,
      )
      return started
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        setPhaseFor(token, { phase: 'idle', pendingText: null, pendingImage: null })
        return started
      }
      setPhaseFor(token, {
        phase: 'idle',
        pendingText: null,
        pendingImage: null,
        error: {
          message: error instanceof ApiRequestError ? error.message : 'Não foi possível falar com o companion.',
          retryable: error instanceof ApiRequestError ? error.retryable : true,
          userMessageId: null,
        },
      })
      return started
    } finally {
      if (token === turnSeq && get().phase !== 'idle') set({ phase: 'idle' })
      if (controller === turnController) controller = null
    }
  }

  return {
    messages: [],
    loaded: false,
    phase: 'idle',
    error: null,
    pendingText: null,
    pendingImage: null,
    draft: '',
    draftImage: null,
    draftVoicePositionMs: null,
    setDraft: (draft, options) => set({ draft, ...(options ? { draftVoicePositionMs: options.voicePositionMs } : draft === '' ? { draftVoicePositionMs: null } : {}) }),
    setDraftImage: (draftImage) => set({ draftImage }),
    forcedMode: null,
    leaveConversationMode: () => set({ forcedMode: 'direct' }),
    load: async (sessionId) => {
      set({ messages: [], loaded: false, error: null, phase: 'idle' })
      const messages = await sessionsApi.messages(sessionId).catch(() => [])
      set({ messages: messages.filter((m) => m.status === 'complete'), loaded: true })
    },
    send: async (raw, options = {}) => {
      const text = raw.trim() || (options.image ? 'O que esta imagem mostra?' : '')
      if (!text || get().phase !== 'idle') return 'ignored'
      const intent = parseIntent(text)
      if (!options.mode && !options.image && intent.type === 'command' && runLocalCommand(intent.command)) return 'command'
      const mode = options.mode ?? get().forcedMode ?? undefined
      set({ pendingText: text, pendingImage: options.image ?? null, forcedMode: null })
      const acknowledged = await run({
        text,
        inputMode: options.inputMode ?? 'text',
        ...(options.image ? { image: options.image } : {}),
        positionMs: options.positionMs ?? player()?.getPositionMs() ?? 0,
        ...(mode ? { mode } : {}),
      })
      return acknowledged ? 'sent' : 'failed'
    },
    retry: async () => {
      const error = get().error
      if (!error) return
      const original = get().messages.find((m) => m.id === error.userMessageId)
      if (!original) {
        set({ error: null })
        return
      }
      await run({
        text: original.text,
        inputMode: original.inputMode,
        positionMs: original.videoTimestampMs ?? 0,
        retryOfMessageId: original.id,
        ...(original.metadata.image ? { image: original.metadata.image } : {}),
      })
    },
    cancel: () => {
      controller?.abort()
      controller = null
    },
    reset: () => {
      controller?.abort()
      controller = null
      turnSeq++
      set({ messages: [], loaded: false, phase: 'idle', error: null, pendingText: null, pendingImage: null, draft: '', draftImage: null, draftVoicePositionMs: null })
    },
  }
})

function placeholder(id: string, sessionId: string, text: string): Message {
  return {
    id,
    sessionId,
    threadId: null,
    role: 'assistant',
    text,
    videoTimestampMs: null,
    inputMode: 'text',
    mode: null,
    status: 'streaming',
    replyToId: null,
    metadata: {},
    createdAt: new Date().toISOString(),
  }
}
