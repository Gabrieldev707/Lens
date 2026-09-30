import { extractTimestampRefs, formatTimestamp } from '@lens/domain'
import { Fragment, type ReactNode } from 'react'
import { player } from '../../stores/player'

/**
 * Renders companion text safely (no HTML injection): paragraphs, simple lists, **bold**,
 * `code`, and [m:ss] or [m:ss–m:ss] references as buttons that seek the video (spec §41,
 * §39 references). The model's text is shown as written; a range seeks to its start.
 */
export function MessageText({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/)
  return (
    <>
      {blocks.map((block, i) => {
        const lines = block.split('\n')
        const isList = lines.every((line) => /^\s*([-*•]|\d+[.)])\s+/.test(line))
        if (isList) {
          const ordered = /^\s*\d/.test(lines[0] ?? '')
          const items = lines.map((line, j) => <li key={j}>{inline(line.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))}</li>)
          return ordered ? (
            <ol key={i} className="my-2 list-decimal space-y-1 pl-5">
              {items}
            </ol>
          ) : (
            <ul key={i} className="my-2 list-disc space-y-1 pl-5 marker:text-tertiary">
              {items}
            </ul>
          )
        }
        return (
          <p key={i} className="my-2 first:mt-0 last:mb-0">
            {lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(line)}
              </Fragment>
            ))}
          </p>
        )
      })}
    </>
  )
}

const TOKEN = /(\[(?:\d{1,2}:\d{2}:\d{2}|\d{1,3}:\d{2})(?:\s*[–—-]\s*(?:\d{1,2}:\d{2}:\d{2}|\d{1,3}:\d{2}))?\]|\*\*[^*]+\*\*|`[^`]+`)/g

/** A whole `[m:ss]` or `[m:ss–m:ss]` token as the moment it points at, or null. */
export function timestampToken(part: string): { ms: number; endMs: number | null } | null {
  const [ref] = extractTimestampRefs(part)
  return ref && ref.raw === part ? { ms: ref.ms, endMs: ref.endMs } : null
}

function inline(text: string): ReactNode[] {
  return text.split(TOKEN).map((part, i) => {
    const moment = timestampToken(part)
    if (moment) return <TimestampChip key={i} ms={moment.ms} endMs={moment.endMs} />
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-label">
          {part.slice(2, -2)}
        </strong>
      )
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={i} className="rounded bg-raised px-1 py-px text-[0.92em]">
          {part.slice(1, -1)}
        </code>
      )
    }
    return <Fragment key={i}>{part}</Fragment>
  })
}

export function TimestampChip({ ms, endMs = null }: { ms: number; endMs?: number | null }) {
  const start = formatTimestamp(ms)
  const label = endMs === null ? start : `${start}–${formatTimestamp(endMs)}`
  return (
    <button
      type="button"
      onClick={() => player()?.seekTo(ms)}
      aria-label={endMs === null ? `Ir para ${start} no vídeo` : `Ir para ${start} no vídeo (trecho ${label})`}
      className="tabular mx-0.5 inline-flex h-[1.35em] items-center rounded-[5px] bg-focus-dim px-1.5 align-baseline text-[0.86em] font-medium text-focus transition-colors hover:bg-focus hover:text-window"
    >
      {label}
    </button>
  )
}
