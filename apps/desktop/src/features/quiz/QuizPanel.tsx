import { formatTimestamp } from '@lens/domain'
import type { QuizLevel, QuizQuestion, QuizVerdict } from '@lens/schemas'
import { CheckCircle2, CircleDashed, Loader2, RotateCcw, XCircle } from 'lucide-react'
import { useCompanionStore } from '../../stores/companion'
import { player } from '../../stores/player'
import { useQuizStore } from '../../stores/quiz'
import { VoiceNotices } from '../voice/VoiceNotices'

const LEVEL_LABEL: Record<QuizLevel, string> = {
  recall: 'Memória',
  understanding: 'Compreensão',
  application: 'Aplicação',
}

const VERDICT: Record<QuizVerdict, { label: string; icon: typeof CheckCircle2; color: string }> = {
  correct: { label: 'Certo', icon: CheckCircle2, color: 'text-marker-insight' },
  partial: { label: 'Parcial', icon: CircleDashed, color: 'text-marker-important' },
  incorrect: { label: 'Ainda não', icon: XCircle, color: 'text-danger' },
}

/**
 * Structured quiz (spec §22, §44): one question at a time, answered by text, choice or
 * voice; feedback says what was right, what was missing and where to revisit (§44.3).
 * No scores or celebration (§3.6, §21).
 */
export function QuizPanel() {
  const quiz = useQuizStore((s) => s.quiz)
  const phase = useQuizStore((s) => s.phase)
  const error = useQuizStore((s) => s.error)
  const index = useQuizStore((s) => s.index)
  const close = useQuizStore((s) => s.minimize)
  const retry = useQuizStore((s) => s.retry)

  if (phase === 'generating') {
    return (
      <Shell onClose={close}>
        <p role="status" className="flex items-center gap-2 text-ui text-secondary">
          <Loader2 size={14} className="animate-spin" /> Montando perguntas sobre o que você assistiu…
        </p>
      </Shell>
    )
  }
  if (!quiz) {
    return error ? (
      <Shell onClose={close}>
        <p role="alert" className="text-ui text-label">
          {error}
        </p>
        <button type="button" onClick={() => void retry()} className="mt-3 inline-flex items-center gap-1.5 text-ui text-focus hover:underline">
          <RotateCcw size={13} strokeWidth={2} />
          Tentar de novo
        </button>
      </Shell>
    ) : null
  }
  if (phase === 'finished') return <QuizResult />

  const question = quiz.questions[index]
  if (!question) return null
  return (
    <Shell onClose={close}>
      <p className="text-caption text-secondary">
        Pergunta {index + 1} de {quiz.questions.length}, {LEVEL_LABEL[question.level].toLowerCase()}
      </p>
      <p className="selectable mt-1.5 text-body text-label">{question.prompt}</p>
      {question.attempt ? <Feedback question={question} /> : <AnswerInput question={question} />}
      {error && (
        <p role="alert" className="mt-3 text-ui text-danger">
          {error}
        </p>
      )}
    </Shell>
  )
}

function Shell({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <section aria-label="Quiz" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-hairline px-4 py-2">
        <h3 className="text-ui font-semibold text-label">Quiz</h3>
        <button type="button" onClick={onClose} className="text-caption text-secondary hover:text-label">
          Voltar à conversa
        </button>
      </div>
      <VoiceNotices />
      <div className="selectable list-scroll min-h-0 flex-1 py-4">{children}</div>
    </section>
  )
}

function AnswerInput({ question }: { question: QuizQuestion }) {
  const answer = useQuizStore((s) => s.answer)
  const phase = useQuizStore((s) => s.phase)
  const text = useQuizStore((s) => s.drafts[question.id] ?? '')
  const setDraft = useQuizStore((s) => s.setDraft)
  const busy = phase === 'evaluating'

  if (question.format === 'multiple_choice') {
    return (
      <div className="mt-4 space-y-2" role="group" aria-label="Alternativas">
        {question.choices.map((choice, i) => (
          <button
            key={i}
            type="button"
            disabled={busy}
            onClick={() => void answer(choice, { choiceIndex: i })}
            className="flex w-full items-start gap-2.5 rounded-control border border-separator px-3 py-2 text-left text-ui text-label transition-colors hover:border-focus disabled:opacity-60"
          >
            <span className="font-medium text-secondary">{String.fromCharCode(97 + i)})</span>
            <span>{choice}</span>
          </button>
        ))}
        <p className="pt-1 text-caption text-tertiary">Você também pode responder por voz: “letra b”.</p>
      </div>
    )
  }
  return (
    <form
      className="mt-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (text.trim()) void answer(text.trim())
      }}
    >
      <label htmlFor="quiz-answer" className="sr-only">
        Sua resposta
      </label>
      <textarea
        id="quiz-answer"
        rows={4}
        value={text}
        disabled={busy}
        onChange={(event) => setDraft(question.id, event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && text.trim()) {
            event.preventDefault()
            void answer(text.trim())
          }
        }}
        placeholder="Responda com suas palavras, ou por voz."
        className="w-full resize-none rounded-control border border-separator bg-window px-3 py-2 text-ui text-label outline-none focus:border-focus"
      />
      <button
        type="submit"
        disabled={!text.trim() || busy}
        className="mt-2 h-8 rounded-control bg-label px-3 text-ui font-medium text-window disabled:opacity-40"
      >
        {busy ? 'Corrigindo…' : 'Responder'}
      </button>
    </form>
  )
}

function Feedback({ question }: { question: QuizQuestion }) {
  const next = useQuizStore((s) => s.next)
  const finish = useQuizStore((s) => s.finish)
  const phase = useQuizStore((s) => s.phase)
  const quiz = useQuizStore((s) => s.quiz)
  const attempt = question.attempt
  if (!attempt) return null
  const verdict = VERDICT[attempt.verdict]
  const Icon = verdict.icon
  const last = quiz ? quiz.questions.every((q) => q.attempt) : false
  const { feedback } = attempt

  return (
    <div className="mt-4 space-y-3">
      <p className="rounded-control bg-raised px-3 py-2 text-ui text-secondary">
        <span className="text-caption">Sua resposta: </span>
        {attempt.answer}
      </p>
      <p className={`flex items-center gap-2 text-ui font-medium ${verdict.color}`}>
        <Icon size={16} aria-hidden />
        {verdict.label}
      </p>
      <p className="text-ui text-label">{feedback.summary}</p>
      {feedback.whatWasCorrect && <Detail label="O que estava certo">{feedback.whatWasCorrect}</Detail>}
      {feedback.whatWasMissing && <Detail label="O que faltou">{feedback.whatWasMissing}</Detail>}
      {feedback.confusion && <Detail label="Possível confusão">{feedback.confusion}</Detail>}
      {question.reveal && attempt.verdict !== 'correct' && <Detail label="Resposta esperada">{question.reveal.answerKey}</Detail>}
      <div className="flex flex-wrap gap-2 pt-1">
        {feedback.revisitMs !== null && (
          <button
            type="button"
            onClick={() => player()?.seekTo(feedback.revisitMs ?? 0)}
            className="tabular h-8 rounded-control border border-separator px-3 text-ui text-focus hover:border-focus"
          >
            Rever {formatTimestamp(feedback.revisitMs)}
          </button>
        )}
        {last ? (
          <button
            type="button"
            disabled={phase === 'finishing'}
            onClick={() => void finish()}
            className="h-8 rounded-control bg-label px-3 text-ui font-medium text-window disabled:opacity-50"
          >
            {phase === 'finishing' ? 'Analisando…' : 'Ver o que reforçar'}
          </button>
        ) : (
          <button type="button" onClick={next} className="h-8 rounded-control bg-label px-3 text-ui font-medium text-window">
            Próxima pergunta
          </button>
        )}
      </div>
    </div>
  )
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-caption text-secondary">{label}</p>
      <p className="text-ui text-label">{children}</p>
    </div>
  )
}

/** Spec §52 step 24: one weakness identified (or honestly none), then the next step. */
function QuizResult() {
  const quiz = useQuizStore((s) => s.quiz)
  const close = useQuizStore((s) => s.minimize)
  const send = useCompanionStore((s) => s.send)
  if (!quiz) return null
  const answered = quiz.questions.filter((q) => q.attempt)
  const right = answered.filter((q) => q.attempt?.verdict === 'correct').length
  const weakness = quiz.weakness

  return (
    <Shell onClose={close}>
      <p className="text-ui text-secondary">
        {right} de {answered.length} respostas completas.
      </p>
      {weakness ? (
        <div className="mt-4 space-y-3">
          <Detail label="Ponto a reforçar">{weakness.weakness}</Detail>
          <Detail label="Por quê">{weakness.evidence}</Detail>
          <Detail label="Sugestão">{weakness.suggestion}</Detail>
          {weakness.revisitMs !== null && (
            <button
              type="button"
              onClick={() => player()?.seekTo(weakness.revisitMs ?? 0)}
              className="tabular h-8 rounded-control border border-separator px-3 text-ui text-focus hover:border-focus"
            >
              Rever {formatTimestamp(weakness.revisitMs)}
            </button>
          )}
        </div>
      ) : (
        <p className="mt-4 text-ui text-label">As respostas não mostraram uma lacuna clara neste trecho.</p>
      )}
      <div className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            close()
            void send('Qual o próximo passo?', { mode: 'next_step' })
          }}
          className="h-8 rounded-control bg-label px-3 text-ui font-medium text-window"
        >
          Qual o próximo passo?
        </button>
        <button type="button" onClick={close} className="h-8 rounded-control border border-separator px-3 text-ui text-label hover:bg-hover">
          Voltar à conversa
        </button>
      </div>
    </Shell>
  )
}
