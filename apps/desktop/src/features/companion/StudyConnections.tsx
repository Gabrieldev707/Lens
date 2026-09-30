import { formatTimestamp } from '@lens/domain'
import type { MessageAction, StudyConnection } from '@lens/schemas'
import { CircleCheck, Link2 } from 'lucide-react'

/**
 * The connections to other videos an answer drew on (Etapa 3.2), one per video. A connection the
 * answer did not use is never shown, and a video the companion already offered to reopen is not
 * repeated. What the reflection did with another study (Etapa 3.3) is shown on its own line.
 */
export function shownConnections(connections: readonly StudyConnection[], actions: readonly MessageAction[]): StudyConnection[] {
  const offered = new Set(actions.flatMap((a) => (a.type === 'open_video' ? [a.videoId] : [])))
  const inReflection = new Set(reflectionConnections(connections).map((c) => c.videoId))
  const shown = new Map<string, StudyConnection>()
  for (const connection of connections) {
    if (!connection.used || offered.has(connection.videoId) || inReflection.has(connection.videoId) || shown.has(connection.videoId)) continue
    shown.set(connection.videoId, connection)
  }
  return [...shown.values()]
}

/**
 * connection_used_in_reflection (Etapa 3.3): an open question of another study resolved here, or
 * one of its hypotheses supported or challenged here, even if the answer did not mention it.
 */
export function reflectionConnections(connections: readonly StudyConnection[]): StudyConnection[] {
  return connections.filter((c) => c.usedInReflection && c.outcome)
}

const OUTCOME_TEXT: Record<NonNullable<StudyConnection['outcome']>, string> = {
  question_resolved: 'Uma dúvida de outro estudo foi resolvida',
  hypothesis_supported: 'Uma hipótese de outro estudo ganhou apoio',
  hypothesis_challenged: 'Uma hipótese de outro estudo foi contestada',
}

/** Discreet lines under the answer: where a connection comes from, and a way back to it. */
export function StudyConnections({
  connections,
  actions,
  onOpen,
}: {
  connections: readonly StudyConnection[]
  actions: readonly MessageAction[]
  onOpen: (connection: StudyConnection) => void
}) {
  const reflected = reflectionConnections(connections)
  const shown = shownConnections(connections, actions)
  if (reflected.length === 0 && shown.length === 0) return null
  return (
    <ul className="mt-2.5 space-y-1.5">
      {reflected.map((connection) => {
        const at = connection.startMs !== null ? formatTimestamp(connection.startMs) : null
        const outcome = connection.outcome ? OUTCOME_TEXT[connection.outcome] : ''
        return (
          <li key={`${connection.kind}:${connection.itemId ?? connection.videoId}`}>
            <button
              type="button"
              onClick={() => onOpen(connection)}
              aria-label={`${outcome}: abrir “${connection.title}”${at ? ` em ${at}` : ''}`}
              className="group block w-full text-left text-caption"
            >
              <span className="flex items-center gap-1.5 text-secondary transition-colors group-hover:text-label">
                <CircleCheck aria-hidden className="size-3.5 shrink-0 text-focus" strokeWidth={1.75} />
                {outcome}
              </span>
              {connection.text && <span className="ml-5 mt-0.5 line-clamp-2 text-tertiary">“{connection.text}”</span>}
              <span className="ml-5 mt-0.5 flex min-w-0 gap-1.5 text-tertiary transition-colors group-hover:text-secondary">
                <span className="truncate">{connection.title}</span>
                {at && <span className="tabular shrink-0">{at}</span>}
              </span>
            </button>
          </li>
        )
      })}
      {shown.map((connection) => {
        const at = connection.startMs !== null ? formatTimestamp(connection.startMs) : null
        return (
          <li key={connection.videoId}>
            <button
              type="button"
              onClick={() => onOpen(connection)}
              aria-label={`De outro estudo: abrir “${connection.title}”${at ? ` em ${at}` : ''}`}
              className="flex max-w-full items-center gap-1.5 text-left text-caption text-tertiary transition-colors hover:text-secondary"
            >
              <Link2 aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="shrink-0">De outro estudo</span>
              <span className="truncate text-secondary">{connection.title}</span>
              {at && <span className="tabular shrink-0">{at}</span>}
            </button>
          </li>
        )
      })}
    </ul>
  )
}
