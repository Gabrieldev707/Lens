import { formatTimestamp } from '@lens/domain'
import type { Hypothesis, HypothesisEvent, HypothesisStatus } from '@lens/schemas'
import { ChevronDown, X } from 'lucide-react'
import { useState } from 'react'
import { memoryApi } from '../../lib/memory-api'
import { useCompanionStore } from '../../stores/companion'
import { useStudyMemoryStore } from '../../stores/study-memory'
import { useUiStore } from '../../stores/ui'
import { TeachingPanel } from './TeachingPanel'

const STATUS_LABEL: Record<HypothesisStatus, string> = {
  open: 'Aberta',
  supported: 'Com apoio',
  challenged: 'Contestada',
  revised: 'Revista',
  retired: 'Aposentada',
}

const EVENT_LABEL: Record<HypothesisEvent['kind'], string> = {
  created: 'Registrada',
  supported: 'Ganhou apoio',
  challenged: 'Contestada',
  revised: 'Revista',
  retired: 'Aposentada',
  reopened: 'Reaberta',
}

/**
 * The user's long-term study state (spec §11): hypotheses and how they evolved (§15),
 * open questions (§16) and what LENS remembers about this video, all editable.
 */
export function StudyPanel() {
  const hypotheses = useStudyMemoryStore((s) => s.hypotheses)
  const openQuestions = useStudyMemoryStore((s) => s.openQuestions)
  const memories = useStudyMemoryStore((s) => s.memories)
  const closeQuestion = useStudyMemoryStore((s) => s.closeOpenQuestion)
  const forget = useStudyMemoryStore((s) => s.forgetMemory)
  const send = useCompanionStore((s) => s.send)
  const setTab = useUiStore((s) => s.setCompanionTab)
  const active = hypotheses.filter((h) => h.status !== 'retired')
  const retired = hypotheses.filter((h) => h.status === 'retired')

  return (
    <div className="selectable list-scroll min-h-0 flex-1 space-y-7 pb-6 pt-4">
      <TeachingPanel />
      <section aria-labelledby="hyp-title">
        <h3 id="hyp-title" className="text-ui font-semibold text-label">
          Suas hipóteses
        </h3>
        {active.length === 0 ? (
          <p className="mt-1 text-caption text-secondary">
            Quando você levantar uma hipótese (“acho que…”), o companion guarda aqui e acompanha como ela evolui.
          </p>
        ) : (
          <ul className="mt-2 space-y-3">
            {active.map((h) => (
              <HypothesisItem key={h.id} hypothesis={h} />
            ))}
          </ul>
        )}
        {retired.length > 0 && <p className="mt-2 text-caption text-tertiary">{retired.length} aposentada(s).</p>}
      </section>

      <section aria-labelledby="oq-title">
        <h3 id="oq-title" className="text-ui font-semibold text-label">
          Perguntas abertas
        </h3>
        {openQuestions.length === 0 ? (
          <p className="mt-1 text-caption text-secondary">Nenhuma pergunta pendente.</p>
        ) : (
          <ul className="mt-2 space-y-3">
            {openQuestions.map((q) => (
              <li key={q.id} className="rounded-control border border-separator px-3 py-2.5">
                <p className="text-ui text-label">{q.question}</p>
                {q.videoTitle && (
                  <p className="mt-0.5 text-caption text-tertiary">
                    De “{q.videoTitle}”{q.timestampMs !== null ? ` em ${formatTimestamp(q.timestampMs)}` : ''}
                  </p>
                )}
                <div className="mt-2 flex gap-3 text-caption">
                  <button
                    type="button"
                    className="text-focus hover:underline"
                    onClick={() => {
                      setTab('companion')
                      void send(`Vamos retomar uma pergunta que deixei aberta: ${q.question}`)
                    }}
                  >
                    Discutir
                  </button>
                  <button type="button" className="text-secondary hover:text-label" onClick={() => void closeQuestion(q.id, 'resolved')}>
                    Já foi respondida
                  </button>
                  <button type="button" className="text-secondary hover:text-label" onClick={() => void closeQuestion(q.id, 'dismissed')}>
                    Dispensar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="mem-title">
        <h3 id="mem-title" className="text-ui font-semibold text-label">
          O que o LENS lembra
        </h3>
        <p className="mt-0.5 text-caption text-secondary">Deste vídeo e sobre você em geral. Remova o que não fizer sentido guardar.</p>
        {memories.length === 0 ? (
          <p className="mt-2 text-caption text-tertiary">Nada guardado ainda.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {memories.map((m) => (
              <li key={m.id} className="group flex items-start gap-2 text-ui text-label">
                <span className="mt-0.5 shrink-0 rounded bg-raised px-1.5 text-caption text-secondary">{m.scope === 'global' ? 'geral' : 'vídeo'}</span>
                <span className="min-w-0 flex-1">{m.content}</span>
                <button
                  type="button"
                  onClick={() => void forget(m.id)}
                  aria-label={`Esquecer: ${m.content}`}
                  className="shrink-0 rounded p-0.5 text-tertiary opacity-0 hover:text-label focus:opacity-100 group-hover:opacity-100"
                >
                  <X size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function HypothesisItem({ hypothesis }: { hypothesis: Hypothesis }) {
  const setStatus = useStudyMemoryStore((s) => s.setHypothesisStatus)
  const revise = useStudyMemoryStore((s) => s.reviseHypothesis)
  const [events, setEvents] = useState<HypothesisEvent[] | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(hypothesis.statement)

  const toggleHistory = async () => {
    setEvents(events ? null : await memoryApi.hypothesisEvents(hypothesis.id).catch(() => []))
  }

  return (
    <li className="rounded-control border border-separator px-3 py-2.5">
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (draft.trim().length >= 3) void revise(hypothesis.id, draft.trim()).then(() => setEditing(false))
          }}
        >
          <label htmlFor={`rev-${hypothesis.id}`} className="sr-only">
            Nova formulação
          </label>
          <textarea
            id={`rev-${hypothesis.id}`}
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="w-full resize-none rounded-control border border-separator bg-window px-2 py-1.5 text-ui text-label outline-none focus:border-focus"
          />
          <div className="mt-1.5 flex gap-3 text-caption">
            <button type="submit" className="text-focus hover:underline">
              Salvar revisão
            </button>
            <button type="button" onClick={() => setEditing(false)} className="text-secondary hover:text-label">
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <p className="text-ui text-label">{hypothesis.statement}</p>
      )}
      <p className="mt-1 text-caption text-secondary">
        {STATUS_LABEL[hypothesis.status]}
        {hypothesis.videoTitle ? `, de “${hypothesis.videoTitle}”` : ''}
      </p>
      {!editing && (
        <div className="mt-2 flex flex-wrap gap-3 text-caption">
          <button type="button" onClick={() => setEditing(true)} className="text-focus hover:underline">
            Revisar
          </button>
          <button type="button" onClick={() => void setStatus(hypothesis.id, 'retired')} className="text-secondary hover:text-label">
            Aposentar
          </button>
          <button type="button" onClick={() => void toggleHistory()} aria-expanded={events !== null} className="flex items-center gap-1 text-secondary hover:text-label">
            Histórico
            <ChevronDown size={12} className={events ? 'rotate-180' : ''} />
          </button>
        </div>
      )}
      {events && (
        <ol className="mt-2 space-y-1.5 border-l border-separator pl-3">
          {events.map((event) => (
            <li key={event.id} className="text-caption">
              <span className="text-label">{EVENT_LABEL[event.kind]}</span>
              <span className="text-tertiary">
                {' '}
                em {new Date(event.createdAt).toLocaleDateString('pt-BR')}
                {event.videoTitle ? `, “${event.videoTitle}”` : ''}
                {event.source === 'user' ? ', por você' : ''}
              </span>
              {event.previousStatement && <p className="text-secondary line-through">{event.previousStatement}</p>}
              {event.note && <p className="text-secondary">{event.note}</p>}
            </li>
          ))}
        </ol>
      )}
    </li>
  )
}
