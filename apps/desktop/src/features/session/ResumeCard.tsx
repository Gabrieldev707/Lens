import { formatTimestamp } from '@lens/domain'
import type { ResumeBundle } from '@lens/schemas'
import { useEffect, useRef } from 'react'
import { useEscape } from '../../lib/escape-stack'
import { track } from '../../lib/telemetry'
import { useUiStore } from '../../stores/ui'

/**
 * Spec §12.2 "Resume next day": the product's core promise, so it is the one bold moment
 * of the interface. Reconstructs where the head was, not just where the video was (§28).
 */
export function ResumeCard({ bundle }: { bundle: ResumeBundle }) {
  const openStudyNow = useUiStore((s) => s.openStudy)
  const setResumeNow = useUiStore((s) => s.setResume)
  const continueRef = useRef<HTMLButtonElement>(null)
  const { session, video, thread, lastUserMessage, localTranscript } = bundle
  const position = formatTimestamp(session.currentPositionMs)
  // Spec §55 "resume success": which choice the card led to (counts only, no content).
  const choose = (choice: 'continue' | 'recap' | 'thread' | 'earlier' | 'later') =>
    track('session.resume_choice', { sessionId: session.id, videoId: video.id, props: { choice } })
  const openStudy: typeof openStudyNow = (target, options) => {
    choose(options?.intent ? 'recap' : options?.threadExpanded ? 'thread' : target.startMs === session.currentPositionMs ? 'continue' : 'earlier')
    openStudyNow(target, options)
  }
  const setResume = (next: null) => {
    choose('later')
    setResumeNow(next)
  }
  const target = { videoId: video.id, sourceId: video.sourceId, title: video.title }

  useEffect(() => {
    continueRef.current?.focus()
    track('session.resume_offered', { sessionId: session.id, videoId: video.id })
  }, [session.id, video.id])
  useEscape(() => setResume(null))

  // What we were thinking about, in order of how much mental state it carries.
  const context = thread?.summary
    ? thread.summary
    : lastUserMessage
      ? `Sua última pergunta foi: “${lastUserMessage.text}”`
      : localTranscript.length > 0
        ? `O vídeo dizia: “${tail(localTranscript.map((s) => s.text).join(' '), 220)}”`
        : null

  // A light floating card (§12.2): the timestamp leads, the line of thought follows.
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/35 p-8 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-labelledby="resume-title">
      <div className="glass relative w-full max-w-lg overflow-hidden rounded-[18px] float">
        {video.thumbnailUrl && (
          <img src={video.thumbnailUrl} alt="" aria-hidden className="absolute inset-0 h-full w-full object-cover opacity-[0.1] blur-2xl" />
        )}
        <div className="relative px-7 pb-6 pt-6">
          <p className="truncate text-caption text-tertiary">{video.title}</p>
          <p className="mt-3 text-ui text-secondary">Você parou em</p>
          <h2 id="resume-title" className="tabular font-display text-[40px] font-medium leading-none tracking-tight text-label">
            {position}
          </h2>
          {context && <p className="selectable mt-4 line-clamp-3 max-w-[52ch] text-ui text-secondary">{context}</p>}
          {bundle.hypothesis && (
            <p className="selectable mt-2 line-clamp-2 max-w-[52ch] text-ui text-secondary">
              Hipótese em jogo: <span className="text-label">“{bundle.hypothesis.statement}”</span>
            </p>
          )}

          {/* The ways back in, on one line; the quieter choices in a footer of their own. */}
          <div className="mt-6 flex flex-wrap items-center gap-1.5">
            <button
              ref={continueRef}
              type="button"
              onClick={() => openStudy({ ...target, startMs: session.currentPositionMs })}
              className="h-8 rounded-full bg-label px-4 text-ui font-medium text-window transition-opacity duration-150 hover:opacity-90"
            >
              Continuar
            </button>
            <CardButton onClick={() => openStudy({ ...target, startMs: session.currentPositionMs }, { intent: { kind: 'recap' } })}>
              Recapitular antes
            </CardButton>
            {thread && (
              <CardButton onClick={() => openStudy({ ...target, startMs: session.currentPositionMs }, { threadExpanded: true })}>
                Abrir a conversa
              </CardButton>
            )}
          </div>
          <div className="mt-5 flex items-center justify-between border-t border-hairline pt-3">
            {bundle.earlierStartMs < session.currentPositionMs ? (
              <button
                type="button"
                onClick={() => openStudy({ ...target, startMs: bundle.earlierStartMs })}
                className="tabular h-7 text-ui text-secondary transition-colors hover:text-label"
              >
                Começar de {formatTimestamp(bundle.earlierStartMs)}
              </button>
            ) : (
              <span />
            )}
            <button type="button" onClick={() => setResume(null)} className="h-7 text-ui text-tertiary transition-colors hover:text-secondary">
              Agora não
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** The end of a long text, cut at a word boundary. */
function tail(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(-max)
  return `…${cut.slice(cut.indexOf(' ') + 1)}`
}

function CardButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-8 rounded-full bg-raised/70 px-3.5 text-ui text-label transition-colors duration-150 hover:bg-hover"
    >
      {children}
    </button>
  )
}
