import { formatTimestamp } from '@lens/domain'
import { useCompanionStore } from '../../stores/companion'
import { player } from '../../stores/player'
import { useQuizStore } from '../../stores/quiz'
import { useSessionStore } from '../../stores/session'
import { useStudyMemoryStore } from '../../stores/study-memory'
import { useUiStore } from '../../stores/ui'
import { teachingPrompt, teachingTopics } from './teaching'

export function TeachingPanel() {
  const session = useSessionStore((s) => s.session)
  const hypotheses = useStudyMemoryStore((s) => s.hypotheses)
  const questions = useStudyMemoryStore((s) => s.openQuestions)
  const memories = useStudyMemoryStore((s) => s.memories)
  const quiz = useQuizStore((s) => s.quiz)
  const busy = useCompanionStore((s) => s.phase !== 'idle')
  if (!session) return null
  const { supported, gaps } = teachingTopics(session.videoId, session.id, hypotheses, questions, memories, quiz)
  const next = gaps[0]
  const ask = (action: 'explain' | 'example' | 'diagram' | 'test') => {
    if (!next) return
    useQuizStore.getState().minimize()
    useUiStore.getState().setCompanionTab('companion')
    void useCompanionStore.getState().send(teachingPrompt(next, action), next.timestampMs === null ? undefined : { positionMs: next.timestampMs })
  }
  return (
    <section aria-labelledby="teaching-title" className="space-y-3 rounded-control border border-separator bg-raised p-3">
      <h3 id="teaching-title" className="text-ui font-semibold text-label">LENS ensina</h3>
      <p className="text-caption text-secondary">Um próximo passo a partir do seu estudo. Apoio e acertos são sinais de compreensão, não uma certificação de domínio.</p>
      {supported.length > 0 && <details><summary className="cursor-pointer text-caption text-secondary">Com apoio ou resposta correta ({supported.length})</summary><ul className="mt-2 space-y-2">{supported.map((topic) => <li key={topic.id} className="text-caption text-label">{topic.text}<p className="text-tertiary">{topic.reason}</p></li>)}</ul></details>}
      {next ? <>
        <p className="text-caption font-semibold text-secondary">Vale revisar ({gaps.length})</p>
        <p className="text-ui text-label">{next.text}</p>
        <p className="text-caption text-secondary">Por quê: {next.reason}</p>
        <div className="flex flex-wrap gap-2">
          {([['explain', 'Explicar'], ['example', 'Dar exemplo'], ['diagram', 'Diagrama'], ['test', 'Me testar']] as const).map(([action, label]) => <button key={action} type="button" disabled={busy} onClick={() => ask(action)} className="rounded-control border border-separator px-2.5 py-1.5 text-caption text-label hover:bg-hover disabled:opacity-50">{label}</button>)}
          {next.timestampMs !== null && <button type="button" onClick={() => { if (next.timestampMs !== null) player()?.seekTo(next.timestampMs) }} className="rounded-control border border-separator px-2.5 py-1.5 text-caption text-focus">Rever {formatTimestamp(next.timestampMs)}</button>}
        </div>
        {gaps.length > 1 && <details><summary className="cursor-pointer text-caption text-secondary">Outros pontos para revisar</summary><ul className="mt-2 space-y-2">{gaps.slice(1).map((topic) => <li key={topic.id} className="text-caption text-label">{topic.text}<p className="text-tertiary">{topic.reason}</p></li>)}</ul></details>}
      </> : <p className="text-caption text-secondary">Ainda não há uma lacuna registrada neste vídeo. Converse sobre o trecho ou responda um quiz para orientar o próximo passo.</p>}
    </section>
  )
}
