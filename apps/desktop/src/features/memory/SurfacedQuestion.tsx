import { useEffect } from 'react'
import { memoryApi } from '../../lib/memory-api'
import { useCompanionStore } from '../../stores/companion'
import { usePlayerStore } from '../../stores/player'
import { useSessionStore } from '../../stores/session'
import { useSettingsStore } from '../../stores/settings'
import { useStudyMemoryStore } from '../../stores/study-memory'
import { playerClock } from '../player/clock'

/** How often, while playing, LENS checks whether the video touches an open question. */
const CHECK_EVERY_MS = 20_000
/** Only look again after the video moved to another part (≈ one transcript chunk). */
const MIN_MOVE_MS = 30_000

/**
 * Spec §16: "Esse trecho parece relacionado a uma pergunta que você deixou aberta."
 * The server compares the current chunk with open questions (no API call); strong
 * relevance only, once per question per session, so it never becomes spam.
 */
export function useOpenQuestionSurfacing() {
  const playing = usePlayerStore((s) => s.status === 'playing')
  const memoryEnabled = useSettingsStore((s) => s.settings.ai.memoryEnabled)

  useEffect(() => {
    if (!playing || !memoryEnabled) return
    let lastCheckedMs = -MIN_MOVE_MS
    const check = async () => {
      const session = useSessionStore.getState().session
      const position = playerClock.get()
      if (!session || useStudyMemoryStore.getState().surfaced || Math.abs(position - lastCheckedMs) < MIN_MOVE_MS) return
      lastCheckedMs = position
      const { question } = await memoryApi.relevantOpenQuestion(session.id, position).catch(() => ({ question: null }))
      if (question) {
        useStudyMemoryStore.getState().setSurfaced(question)
        void memoryApi.markSurfaced(question.id, session.id).catch(() => undefined)
      }
    }
    const timer = setInterval(() => void check(), CHECK_EVERY_MS)
    return () => clearInterval(timer)
  }, [playing, memoryEnabled])
}

export function SurfacedQuestion() {
  const question = useStudyMemoryStore((s) => s.surfaced)
  const setSurfaced = useStudyMemoryStore((s) => s.setSurfaced)
  const send = useCompanionStore((s) => s.send)
  if (!question) return null
  return (
    <div role="status" className="mx-3 mb-2 shrink-0 rounded-[12px] bg-focus-dim/50 px-3.5 py-3">
      <p className="text-caption text-secondary">Este trecho parece relacionado a uma pergunta que você deixou aberta:</p>
      <p className="mt-1 text-ui text-label">“{question.question}”</p>
      <div className="mt-2 flex gap-3 text-ui">
        <button
          type="button"
          className="text-focus hover:underline"
          onClick={() => {
            setSurfaced(null)
            void send(`Esse trecho responde a minha pergunta aberta: “${question.question}”?`)
          }}
        >
          Discutir agora
        </button>
        <button type="button" className="text-secondary hover:text-label" onClick={() => setSurfaced(null)}>
          Dispensar
        </button>
      </div>
    </div>
  )
}
