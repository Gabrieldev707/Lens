import type { SessionSummary } from '@lens/schemas'
import { formatTimestamp } from '@lens/domain'
import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import { ApiRequestError } from '../../lib/api'
import { resumeApi } from '../../lib/study-api'
import { useCompanionStore } from '../../stores/companion'
import { useQuizStore } from '../../stores/quiz'
import { useSessionStore } from '../../stores/session'
import { useUiStore } from '../../stores/ui'

/**
 * Spec §21 post-video active study and §24 smart ending. Calm, compact, no celebration;
 * the first offer is to test understanding (§52 step 22).
 */
export function EndOfVideo() {
  const setEnded = useUiStore((s) => s.setVideoEnded)
  const setTab = useUiStore((s) => s.setCompanionTab)
  const startQuiz = useQuizStore((s) => s.start)
  const send = useCompanionStore((s) => s.send)
  const [summary, setSummary] = useState<SessionSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const ask = (text: string, mode: Parameters<typeof send>[1]) => {
    setEnded(false)
    void send(text, mode)
  }

  const summarize = async () => {
    const session = useSessionStore.getState().session
    if (!session) return
    setBusy(true)
    setError(null)
    try {
      setSummary(await resumeApi.summarize(session.id))
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Não consegui gerar o resumo.')
    } finally {
      setBusy(false)
    }
  }

  if (summary) return <SummaryCard summary={summary} />

  return (
    <section aria-label="Fim do vídeo" className="shrink-0 border-b border-hairline px-4 py-4">
      <p className="text-ui font-medium text-label">Você chegou ao fim do vídeo.</p>
      <p className="mt-0.5 text-ui text-secondary">Quer testar o que ficou antes de fechar?</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => {
            setEnded(false)
            void startQuiz('video')
          }}
          className="h-8 rounded-control bg-label px-3 text-ui font-medium text-window hover:opacity-90"
        >
          Me testa
        </button>
        <Option onClick={() => ask('Vamos debater a ideia central do vídeo.', { mode: 'debate' })}>Debater</Option>
        <Option onClick={() => ask('Revisa comigo os conceitos principais do vídeo, em poucas linhas.', { mode: 'direct' })}>Revisar conceitos</Option>
        <Option onClick={() => ask('Acho que entendi a ideia central.', { mode: 'explain_back' })}>Explicar com minhas palavras</Option>
        <Option onClick={() => ask('Qual o próximo passo?', { mode: 'next_step' })}>Próximo passo</Option>
        <Option
          onClick={() => {
            setEnded(false)
            setTab('study')
          }}
        >
          Perguntas abertas e hipóteses
        </Option>
        <Option onClick={() => void summarize()} disabled={busy}>
          {busy ? (
            <span className="flex items-center gap-1.5">
              <Loader2 size={12} className="animate-spin" /> Resumindo…
            </span>
          ) : (
            'Resumo da sessão'
          )}
        </Option>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-ui text-danger">
          {error}
        </p>
      )}
      <button type="button" onClick={() => setEnded(false)} className="mt-2 text-caption text-tertiary hover:text-secondary">
        Agora não
      </button>
    </section>
  )
}

function Option({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="h-8 rounded-control border border-separator px-3 text-ui text-label transition-colors hover:bg-hover disabled:opacity-60"
    >
      {children}
    </button>
  )
}

/** What the video says, the user's own ideas, then their hypotheses by recorded status (Etapa 3.1). */
function summarySections(content: SessionSummary['content']): [string, string[]][] {
  return [
    ['O que o vídeo sustenta', content.videoFacts.map((fact) => (fact.sourceMs === null ? fact.text : `${fact.text} (${formatTimestamp(fact.sourceMs)})`))],
    ['Ideias suas', content.insights],
    ['Hipóteses em aberto', content.hypotheses.open],
    ['Hipóteses apoiadas pelo vídeo', content.hypotheses.supported],
    ['Hipóteses contestadas', content.hypotheses.challenged],
    ['Hipóteses revistas', content.hypotheses.revised],
    ['Ainda incerto', content.uncertainPoints],
    ['Perguntas abertas', content.openQuestions],
    ['Para rever', content.reviewNext],
  ]
}

/** Spec §24 session summary; it is already persisted as video memory. */
function SummaryCard({ summary }: { summary: SessionSummary }) {
  const setEnded = useUiStore((s) => s.setVideoEnded)
  const showLibrary = useUiStore((s) => s.showLibrary)
  const [closed, setClosed] = useState(false)
  const [busy, setBusy] = useState(false)

  const close = async () => {
    const session = useSessionStore.getState().session
    if (!session) return
    setBusy(true)
    await resumeApi.complete(session.id).catch(() => undefined)
    setBusy(false)
    setClosed(true)
  }

  return (
    <section aria-label="Resumo da sessão" className="max-h-[60%] shrink-0 overflow-y-auto border-b border-hairline px-4 py-4">
      <h3 className="text-ui font-semibold text-label">Resumo da sessão</h3>
      <div className="selectable mt-2 space-y-3">
        {summarySections(summary.content).map(([label, items]) =>
          items.length > 0 ? (
            <div key={label}>
              <p className="text-caption text-secondary">{label}</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-ui text-label marker:text-tertiary">
                {items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null,
        )}
        {summary.content.nextStep && (
          <div>
            <p className="text-caption text-secondary">Próximo passo</p>
            <p className="text-ui text-label">{summary.content.nextStep}</p>
          </div>
        )}
      </div>
      <p className="mt-3 text-caption text-tertiary">O resumo ficou salvo na memória deste vídeo.</p>
      {closed ? (
        <div className="mt-3 flex items-center gap-3">
          <p className="text-ui text-label">Sessão encerrada.</p>
          <button type="button" onClick={showLibrary} className="text-ui text-focus hover:underline">
            Voltar à biblioteca
          </button>
        </div>
      ) : (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void close()}
            className="h-8 rounded-control bg-label px-3 text-ui font-medium text-window disabled:opacity-50"
          >
            Encerrar sessão
          </button>
          <button type="button" onClick={() => setEnded(false)} className="h-8 rounded-control border border-separator px-3 text-ui text-label hover:bg-hover">
            Continuar estudando
          </button>
        </div>
      )}
    </section>
  )
}
