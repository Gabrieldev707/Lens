import type {
  ComparisonDiagram,
  DiagramSpec,
  FlowDiagram,
  MatrixDiagram,
  SequenceDiagram,
  TimelineDiagram,
} from '@lens/schemas'
import { Check, Maximize2, Minus, X } from 'lucide-react'
import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { useEscape } from '../../lib/escape-stack'
import { layoutFlow, layoutSequence, NO, YES } from './layout'

/**
 * Lightweight visual explanation (spec §19 level 1): typed spec → controlled SVG/HTML.
 * Each diagram has a text alternative (§66) and can be enlarged over the video.
 */
export function Diagram({ diagram }: { diagram: DiagramSpec }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <figure className="mt-3 rounded-surface border border-separator bg-window/60 p-3">
      <figcaption className="mb-2 flex items-center gap-2 text-caption text-secondary">
        <span className="min-w-0 flex-1 truncate font-medium text-label">{diagram.title}</span>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-label={`Ampliar diagrama: ${diagram.title}`}
          className="rounded-control p-1 text-secondary hover:bg-hover hover:text-label"
        >
          <Maximize2 size={13} />
        </button>
      </figcaption>
      <DiagramBody diagram={diagram} />
      {expanded && <DiagramOverlay diagram={diagram} onClose={() => setExpanded(false)} />}
    </figure>
  )
}

function DiagramOverlay({ diagram, onClose }: { diagram: DiagramSpec; onClose: () => void }) {
  useEscape(onClose)
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-10" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={diagram.title}
        onClick={(event) => event.stopPropagation()}
        className="glass max-h-full w-full max-w-5xl overflow-auto rounded-[14px] p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-title font-semibold">{diagram.title}</h3>
          <button type="button" onClick={onClose} aria-label="Fechar" className="rounded-control p-1.5 text-secondary hover:bg-hover hover:text-label">
            <X size={16} />
          </button>
        </div>
        <div className="text-body">
          <DiagramBody diagram={diagram} large />
        </div>
      </div>
    </div>,
    document.body,
  )
}

function DiagramBody({ diagram, large = false }: { diagram: DiagramSpec; large?: boolean }) {
  switch (diagram.kind) {
    case 'flow':
      return <Flow diagram={diagram} large={large} />
    case 'sequence':
      return <Sequence diagram={diagram} large={large} />
    case 'timeline':
      return <Timeline diagram={diagram} />
    case 'matrix':
      return <Matrix diagram={diagram} />
    case 'comparison':
      return <Comparison diagram={diagram} />
  }
}

function Arrowhead({ id }: { id: string }) {
  return (
    <defs>
      <marker id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" fill="var(--color-secondary)" />
      </marker>
    </defs>
  )
}

function Flow({ diagram, large }: { diagram: FlowDiagram; large: boolean }) {
  const layout = layoutFlow(diagram)
  const marker = useId().replace(/:/g, '')
  const description = [
    ...diagram.edges.map((e) => {
      const from = diagram.nodes.find((n) => n.id === e.from)?.label ?? e.from
      const to = diagram.nodes.find((n) => n.id === e.to)?.label ?? e.to
      return `${from} → ${to}${e.label ? ` (${e.label})` : ''}`
    }),
    ...diagram.groups.map((g) => `${g.label}: ${diagram.nodes.filter((n) => n.group === g.id).map((n) => n.label).join(', ')}`),
  ].join('; ')
  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width="100%"
      style={large ? { maxHeight: '70vh' } : { maxHeight: 420 }}
      role="img"
      aria-label={`${diagram.title}. ${description}`}
      className="block"
    >
      <Arrowhead id={marker} />
      {layout.groups.map((group) => (
        <g key={group.id}>
          <rect x={group.x} y={group.y} width={group.w} height={group.h} rx={10} fill="var(--color-focus-dim)" fillOpacity={0.35} stroke="var(--color-focus)" strokeOpacity={0.6} strokeDasharray="5 4" />
          <text x={group.x + 10} y={group.y + 13} fontSize={11} fill="var(--color-focus)">
            {group.label}
          </text>
        </g>
      ))}
      {layout.edges.map((edge, i) => (
        <g key={i}>
          <path d={edge.path} fill="none" stroke="var(--color-secondary)" strokeWidth={1.3} strokeDasharray={edge.back ? '4 3' : undefined} markerEnd={`url(#${marker})`} />
          {edge.label && (
            <g>
              <rect x={edge.labelX - edge.label.length * 3.2 - 5} y={edge.labelY - 9} width={edge.label.length * 6.4 + 10} height={17} rx={4} fill="var(--color-window)" />
              <text x={edge.labelX} y={edge.labelY + 4} fontSize={10.5} textAnchor="middle" fill="var(--color-secondary)">
                {edge.label}
              </text>
            </g>
          )}
        </g>
      ))}
      {layout.nodes.map((node) => (
        <g key={node.id}>
          <rect x={node.x} y={node.y} width={node.w} height={node.h} rx={8} fill="var(--color-raised)" stroke="var(--color-separator)" />
          {node.lines.map((line, i) => (
            <text key={i} x={node.x + node.w / 2} y={node.y + 21 + i * 15} fontSize={12} textAnchor="middle" fill="var(--color-label)">
              {line}
            </text>
          ))}
        </g>
      ))}
    </svg>
  )
}

function Sequence({ diagram, large }: { diagram: SequenceDiagram; large: boolean }) {
  const layout = layoutSequence(diagram)
  const marker = useId().replace(/:/g, '')
  const description = diagram.steps.map((s, i) => `${i + 1}. ${s.from} → ${s.to}: ${s.label}`).join('; ')
  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width="100%"
      style={large ? { maxHeight: '70vh' } : { maxHeight: 460 }}
      role="img"
      aria-label={`${diagram.title}. ${description}`}
      className="block"
    >
      <Arrowhead id={marker} />
      {layout.actors.map((actor) => (
        <g key={actor.label}>
          <line x1={actor.x} x2={actor.x} y1={16 + layout.headerH} y2={layout.height - 12} stroke="var(--color-separator)" strokeDasharray="3 4" />
          <rect x={actor.x - layout.colW / 2 + 4} y={16} width={layout.colW - 8} height={layout.headerH} rx={8} fill="var(--color-raised)" stroke="var(--color-separator)" />
          {actor.lines.map((line, i) => (
            <text key={i} x={actor.x} y={16 + 21 + i * 15} fontSize={12} textAnchor="middle" fill="var(--color-label)">
              {line}
            </text>
          ))}
        </g>
      ))}
      {layout.steps.map((step, i) =>
        step.self ? (
          <g key={i}>
            <path d={`M${step.fromX},${step.y - 8} h28 v16 h-26`} fill="none" stroke="var(--color-focus)" strokeWidth={1.3} markerEnd={`url(#${marker})`} />
            <text x={step.fromX + 34} y={step.y + 4} fontSize={10.5} fill="var(--color-secondary)">
              {i + 1}. {step.label}
            </text>
          </g>
        ) : (
          <g key={i}>
            <line x1={step.fromX} x2={step.toX} y1={step.y} y2={step.y} stroke="var(--color-focus)" strokeWidth={1.3} markerEnd={`url(#${marker})`} />
            {/* Labels can cross other lifelines: give them a background to stay legible. */}
            <rect
              x={(step.fromX + step.toX) / 2 - (`${i + 1}. ${step.label}`.length * 5.6) / 2 - 4}
              y={step.y - 18}
              width={`${i + 1}. ${step.label}`.length * 5.6 + 8}
              height={15}
              rx={3}
              fill="var(--color-panel)"
            />
            <text x={(step.fromX + step.toX) / 2} y={step.y - 6} fontSize={10.5} textAnchor="middle" fill="var(--color-secondary)">
              {i + 1}. {step.label}
            </text>
          </g>
        ),
      )}
    </svg>
  )
}

function Timeline({ diagram }: { diagram: TimelineDiagram }) {
  return (
    <ol className="relative ml-1 space-y-3 border-l border-separator pl-4">
      {diagram.events.map((event, i) => (
        <li key={i} className="relative">
          <span aria-hidden className="absolute -left-[21px] top-1.5 size-2 rounded-full bg-focus ring-4 ring-window" />
          <p className="tabular text-caption text-secondary">{event.when}</p>
          <p className="text-ui text-label">{event.label}</p>
          {event.detail && <p className="text-caption text-secondary">{event.detail}</p>}
        </li>
      ))}
    </ol>
  )
}

function Cell({ value }: { value: string }) {
  if (YES.test(value)) {
    return (
      <>
        <Check size={14} className="inline text-marker-insight" aria-hidden />
        <span className="sr-only">sim</span>
      </>
    )
  }
  if (NO.test(value) || value === '') {
    return (
      <>
        <Minus size={14} className="inline text-tertiary" aria-hidden />
        <span className="sr-only">não</span>
      </>
    )
  }
  return <>{value}</>
}

function Matrix({ diagram }: { diagram: MatrixDiagram }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-caption">
        <thead>
          <tr>
            <th scope="col" className="sr-only">
              Linha
            </th>
            {diagram.columns.map((column) => (
              <th key={column} scope="col" className="border-b border-separator px-2 py-1.5 text-left font-medium text-secondary">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {diagram.rows.map((row, r) => (
            <tr key={row} className="border-b border-hairline last:border-0">
              <th scope="row" className="py-1.5 pr-3 text-left font-medium text-label">
                {row}
              </th>
              {diagram.columns.map((column, c) => (
                <td key={column} className="px-2 py-1.5 text-label">
                  <Cell value={diagram.cells[r]?.[c] ?? ''} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Comparison({ diagram }: { diagram: ComparisonDiagram }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-caption">
        <thead>
          <tr>
            <th scope="col" className="sr-only">
              Aspecto
            </th>
            {diagram.items.map((item) => (
              <th key={item} scope="col" className="border-b border-separator px-2 py-1.5 text-left font-semibold text-label">
                {item}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {diagram.dimensions.map((dimension) => (
            <tr key={dimension.name} className="border-b border-hairline align-top last:border-0">
              <th scope="row" className="py-1.5 pr-3 text-left font-medium text-secondary">
                {dimension.name}
              </th>
              {diagram.items.map((item, i) => (
                <td key={item} className="px-2 py-1.5 text-label">
                  {dimension.values[i] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
