import { formatTimestamp } from '@lens/domain'
import type { MarkerType, TimelineMarker } from '@lens/schemas'
import { CircleHelp, Flag, Lightbulb, PenLine, Shapes, type LucideIcon } from 'lucide-react'
import { useCompanionStore } from '../../stores/companion'
import { useMarkersStore } from '../../stores/markers'
import { player, usePlayerStore } from '../../stores/player'

/** Each marker type pairs a hue with a glyph and a label: never color alone (§66). */
export const MARKER_STYLE: Record<MarkerType, { label: string; icon: LucideIcon; color: string; tint: string }> = {
  question: { label: 'Dúvida', icon: CircleHelp, color: 'text-marker-question', tint: 'bg-marker-question/15' },
  note: { label: 'Nota', icon: PenLine, color: 'text-marker-note', tint: 'bg-marker-note/15' },
  concept: { label: 'Conceito', icon: Shapes, color: 'text-marker-concept', tint: 'bg-marker-concept/15' },
  important: { label: 'Importante', icon: Flag, color: 'text-marker-important', tint: 'bg-marker-important/15' },
  insight: { label: 'Insight', icon: Lightbulb, color: 'text-marker-insight', tint: 'bg-marker-insight/15' },
}

/**
 * Pins on the track and "reasoning moments" (where questions were asked) as faint dots
 * (spec §5.1 "Timeline / markers / reasoning moments").
 */
export function TimelineMarkers() {
  const durationMs = usePlayerStore((s) => s.durationMs)
  const markers = useMarkersStore((s) => s.markers)
  const messages = useCompanionStore((s) => s.messages)
  if (durationMs <= 0) return null
  const pct = (ms: number) => `${Math.min(100, (ms / durationMs) * 100)}%`
  const moments = messages.filter((m) => m.role === 'user' && m.videoTimestampMs !== null)

  return (
    <>
      {moments.map((message) => (
        <span
          key={message.id}
          aria-hidden
          className="pointer-events-none absolute top-1/2 size-1 -translate-x-1/2 translate-y-[5px] rounded-full bg-secondary/50"
          style={{ left: pct(message.videoTimestampMs ?? 0) }}
        />
      ))}
      {markers.map((marker) => (
        <MarkerPin key={marker.id} marker={marker} left={pct(marker.timestampMs)} />
      ))}
    </>
  )
}

function MarkerPin({ marker, left }: { marker: TimelineMarker; left: string }) {
  const style = MARKER_STYLE[marker.type]
  const Icon = style.icon
  return (
    <button
      type="button"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        player()?.seekTo(marker.timestampMs)
      }}
      aria-label={`${style.label} em ${formatTimestamp(marker.timestampMs)}: ${marker.title}`}
      className={`group/pin absolute top-1/2 z-10 flex size-[18px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-panel shadow-[0_0_0_1.5px_var(--color-panel)] ${style.color} transition-transform duration-150 hover:scale-[1.18]`}
      style={{ left }}
    >
      <span aria-hidden className={`absolute inset-0 rounded-full ${style.tint}`} />
      <Icon size={10} strokeWidth={2.2} className="relative" />
      <span className="pointer-events-none absolute bottom-full mb-2 hidden w-max max-w-64 rounded-[8px] bg-raised px-2.5 py-1.5 text-left text-caption text-label float group-hover/pin:block group-focus-visible/pin:block">
        <span className={`tabular ${style.color}`}>
          {style.label} · {formatTimestamp(marker.timestampMs)}
        </span>
        <span className="block truncate">{marker.title}</span>
      </span>
    </button>
  )
}

/** The study moments as a readable row: icon, timestamp and a short label (§30). */
export function MarkerChips() {
  const markers = useMarkersStore((s) => s.markers)
  if (markers.length === 0) {
    return <p className="px-1 text-caption text-tertiary">Marque momentos para revê-los aqui: dúvida, nota, conceito, importante, insight.</p>
  }
  const sorted = [...markers].sort((a, b) => a.timestampMs - b.timestampMs)
  return (
    <ul aria-label="Momentos marcados" className="flex min-w-0 gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
      {sorted.map((marker) => {
        const style = MARKER_STYLE[marker.type]
        const Icon = style.icon
        return (
          <li key={marker.id} className="shrink-0">
            <button
              type="button"
              onClick={() => player()?.seekTo(marker.timestampMs)}
              title={marker.title}
              className="flex h-7 max-w-56 items-center gap-1.5 rounded-full bg-panel px-2.5 text-caption text-secondary transition-colors duration-150 hover:bg-raised hover:text-label"
            >
              <Icon size={12} strokeWidth={2} className={`shrink-0 ${style.color}`} aria-label={style.label} />
              <span className="tabular shrink-0 text-tertiary">{formatTimestamp(marker.timestampMs)}</span>
              <span className="truncate">{marker.title}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
