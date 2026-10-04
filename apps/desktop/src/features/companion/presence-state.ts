import type { CompanionMode } from '@lens/schemas'
import { useSyncExternalStore } from 'react'
import { useCompanionStore } from '../../stores/companion'
import { useQuizStore } from '../../stores/quiz'
import { useVoiceStore } from '../../stores/voice'
import { speechPlayer } from '../voice/speech'

/** Spec §4.3 orb states; "streaming" is the text-only counterpart of speaking. */
export type PresenceState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'streaming'
  | 'speaking'
  | 'waiting'
  | 'muted'
  | 'error'

export const PRESENCE_LABEL: Record<PresenceState, string> = {
  idle: 'Pronto',
  listening: 'Ouvindo…',
  transcribing: 'Transcrevendo…',
  thinking: 'Pensando…',
  streaming: 'Respondendo…',
  speaking: 'Falando…',
  waiting: 'Sua vez',
  muted: 'Microfone indisponível',
  error: 'Falhou. Tente de novo',
}

/** Modes whose answer asks the user for a reply (debate, quiz, explain-back, challenge). */
const EXPECTS_REPLY = new Set<CompanionMode>(['debate', 'quiz', 'explain_back', 'challenge'])

const subscribeSpeaking = (listener: () => void) => speechPlayer.onSpeaking(listener)
const getSpeaking = () => speechPlayer.speaking

export interface PresenceInputs {
  voice: 'idle' | 'starting' | 'recording' | 'transcribing'
  companion: 'idle' | 'thinking' | 'streaming'
  speaking: boolean
  failed: boolean
  awaitingReply: boolean
  micBlocked: boolean
}

/** One presence state, in priority order: activity first, then what needs the user. */
export function derivePresence(inputs: PresenceInputs): PresenceState {
  if (inputs.voice === 'recording' || inputs.voice === 'starting') return 'listening'
  if (inputs.voice === 'transcribing') return 'transcribing'
  if (inputs.speaking) return 'speaking'
  if (inputs.companion === 'thinking') return 'thinking'
  if (inputs.companion === 'streaming') return 'streaming'
  if (inputs.failed) return 'error'
  if (inputs.awaitingReply) return 'waiting'
  if (inputs.micBlocked) return 'muted'
  return 'idle'
}

export function usePresenceState(): PresenceState {
  const voice = useVoiceStore((s) => s.phase)
  const micBlocked = useVoiceStore((s) => s.micBlocked)
  const transcriptionFailed = useVoiceStore((s) => s.failedRecording !== null)
  const companion = useCompanionStore((s) => s.phase)
  const turnFailed = useCompanionStore((s) => s.error !== null)
  const asked = useCompanionStore((s) => {
    const last = s.messages.at(-1)
    return last?.role === 'assistant' && last.status === 'complete' && EXPECTS_REPLY.has(last.mode ?? 'direct') && last.text.trimEnd().endsWith('?')
  })
  const quizWaiting = useQuizStore((s) => s.visible && s.phase === 'answering' && s.quiz !== null && s.quiz.questions[s.index]?.attempt === null)
  const speaking = useSyncExternalStore(subscribeSpeaking, getSpeaking)
  return derivePresence({
    voice,
    companion,
    speaking,
    failed: transcriptionFailed || turnFailed,
    awaitingReply: asked || quizWaiting,
    micBlocked,
  })
}
