import { z } from 'zod'

/**
 * Lightweight visual explanations (spec §19 level 1, §45). The model never produces
 * markup: it fills one of these typed specs and the app renders controlled SVG/HTML.
 * Limits keep diagrams small enough to read in the companion panel.
 */
/** Models cannot be held to string lengths (strict mode has no maxLength): clip, never reject. */
const clipped = (max: number) => z.string().trim().min(1).transform((value) => (value.length > max ? `${value.slice(0, max - 1)}…` : value))
const Label = clipped(90)
const Id = z.string().trim().min(1).max(60)

export const FlowDiagramSchema = z.object({
  kind: z.literal('flow'),
  title: Label,
  direction: z.enum(['down', 'right']),
  nodes: z.array(z.object({ id: Id, label: Label, group: Id.nullable() })).min(2).max(14),
  edges: z.array(z.object({ from: Id, to: Id, label: clipped(48).nullable() })).max(20),
  /** Boundaries (trust boundaries, systems, phases) drawn around their nodes. */
  groups: z.array(z.object({ id: Id, label: Label })).max(4),
})

export const SequenceDiagramSchema = z.object({
  kind: z.literal('sequence'),
  title: Label,
  actors: z.array(Label).min(2).max(5),
  steps: z.array(z.object({ from: Label, to: Label, label: clipped(70) })).min(1).max(12),
})

export const TimelineDiagramSchema = z.object({
  kind: z.literal('timeline'),
  title: Label,
  events: z.array(z.object({ when: clipped(32), label: Label, detail: clipped(180).nullable() })).min(2).max(10),
})

/** Role × permission style (spec §18 RBAC example). */
export const MatrixDiagramSchema = z.object({
  kind: z.literal('matrix'),
  title: Label,
  rows: z.array(Label).min(1).max(8),
  columns: z.array(Label).min(1).max(6),
  /** cells[row][column]: "yes" / "no" or a short value. */
  cells: z.array(z.array(z.string().transform((v) => v.trim().slice(0, 40)))).max(8),
})

export const ComparisonDiagramSchema = z.object({
  kind: z.literal('comparison'),
  title: Label,
  items: z.array(Label).min(2).max(3),
  dimensions: z.array(z.object({ name: Label, values: z.array(clipped(160)) })).min(1).max(7),
})

export const DiagramSpecSchema = z.discriminatedUnion('kind', [
  FlowDiagramSchema,
  SequenceDiagramSchema,
  TimelineDiagramSchema,
  MatrixDiagramSchema,
  ComparisonDiagramSchema,
])
export type DiagramSpec = z.infer<typeof DiagramSpecSchema>
export type FlowDiagram = z.infer<typeof FlowDiagramSchema>
export type SequenceDiagram = z.infer<typeof SequenceDiagramSchema>
export type TimelineDiagram = z.infer<typeof TimelineDiagramSchema>
export type MatrixDiagram = z.infer<typeof MatrixDiagramSchema>
export type ComparisonDiagram = z.infer<typeof ComparisonDiagramSchema>

/** Structural checks zod cannot express: references resolve, shapes line up. */
export function diagramProblems(diagram: DiagramSpec): string[] {
  const problems: string[] = []
  if (diagram.kind === 'flow') {
    const ids = new Set(diagram.nodes.map((n) => n.id))
    if (ids.size !== diagram.nodes.length) problems.push('duplicate node ids')
    const groups = new Set(diagram.groups.map((g) => g.id))
    for (const node of diagram.nodes) if (node.group !== null && !groups.has(node.group)) problems.push(`unknown group ${node.group}`)
    for (const edge of diagram.edges) {
      if (!ids.has(edge.from) || !ids.has(edge.to)) problems.push(`edge ${edge.from}→${edge.to} references a missing node`)
    }
  } else if (diagram.kind === 'sequence') {
    const actors = new Set(diagram.actors)
    for (const step of diagram.steps) {
      if (!actors.has(step.from) || !actors.has(step.to)) problems.push(`step "${step.label}" uses an unknown actor`)
    }
  } else if (diagram.kind === 'matrix') {
    if (diagram.cells.length !== diagram.rows.length) problems.push('cells must have one row per row label')
    for (const row of diagram.cells) if (row.length !== diagram.columns.length) problems.push('each cell row needs one value per column')
  } else if (diagram.kind === 'comparison') {
    for (const dim of diagram.dimensions) if (dim.values.length !== diagram.items.length) problems.push(`dimension ${dim.name} needs one value per item`)
  }
  return problems
}
