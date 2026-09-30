import { ChevronDown, Waypoints } from 'lucide-react'
import { useSessionStore } from '../../stores/session'
import { useUiStore } from '../../stores/ui'

/**
 * The active line of thought (spec §14), visible but collapsed by default so the
 * conversation stays secondary to the video.
 */
export function ThreadHeader() {
  const thread = useSessionStore((s) => s.thread)
  const stale = useSessionStore((s) => s.threadStale)
  const expanded = useUiStore((s) => s.threadExpanded)
  const setExpanded = useUiStore((s) => s.setThreadExpanded)
  if (!thread) return null

  return (
    <div className="mx-3 mb-1 shrink-0 rounded-[10px] px-2 py-1.5 transition-colors hover:bg-raised/40">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 text-left text-caption text-secondary hover:text-label"
      >
        <Waypoints size={13} strokeWidth={1.75} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {thread.status === 'resolved' && <span className="shrink-0 text-tertiary">resolvida</span>}
        {stale && (
          <span className="shrink-0 text-tertiary" title="A última troca ainda não entrou no resumo; ela entra na próxima resposta.">
            resumo pendente
          </span>
        )}
        <ChevronDown size={13} className={`shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>
      {expanded && <p className="selectable mt-1.5 text-ui text-label">{thread.summary}</p>}
    </div>
  )
}
