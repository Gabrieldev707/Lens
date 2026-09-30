import { describe, expect, it } from 'vitest'
import { EVALUATION_SCHEMA, QUIZ_SCHEMA, WEAKNESS_SCHEMA } from '../quizzes/service'
import { SUMMARY_SCHEMA } from '../sessions/summary'
import { REFLECTION_SCHEMA } from './reflection'
import { CREATE_MARKER_TOOL, interpretDiagram, OFFER_REOPEN_TOOL, RENDER_DIAGRAM_TOOL, SEEK_VIDEO_TOOL } from './tools'

/**
 * Keywords accepted by OpenAI strict structured outputs (2026-09 docs: strings support
 * pattern/format only; numbers min/max/multipleOf; arrays minItems/maxItems). Anything
 * else makes the provider reject the request, and tools are sent on every turn.
 */
const ALLOWED = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'anyOf', 'description',
  'pattern', 'format', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'minItems', 'maxItems', '$defs', '$ref', 'const',
])

function unsupportedKeywords(schema: unknown, path = '$'): string[] {
  if (Array.isArray(schema)) return schema.flatMap((item, i) => unsupportedKeywords(item, `${path}[${i}]`))
  if (schema === null || typeof schema !== 'object') return []
  const problems: string[] = []
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'properties' || key === '$defs') {
      for (const [name, child] of Object.entries(value as object)) problems.push(...unsupportedKeywords(child, `${path}.${name}`))
      continue
    }
    if (!ALLOWED.has(key)) problems.push(`${path}: ${key}`)
    if (typeof value === 'object') problems.push(...unsupportedKeywords(value, `${path}.${key}`))
  }
  return problems
}

function strictShapeProblems(schema: unknown, path = '$'): string[] {
  if (schema === null || typeof schema !== 'object') return []
  const node = schema as Record<string, unknown>
  const problems: string[] = []
  if (node.type === 'object') {
    const keys = Object.keys((node.properties as object | undefined) ?? {})
    if (node.additionalProperties !== false) problems.push(`${path}: additionalProperties must be false`)
    const required = new Set((node.required as string[] | undefined) ?? [])
    for (const key of keys) if (!required.has(key)) problems.push(`${path}: ${key} must be required`)
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'properties') {
      for (const [name, child] of Object.entries(value as object)) problems.push(...strictShapeProblems(child, `${path}.${name}`))
    } else if (typeof value === 'object') {
      problems.push(...strictShapeProblems(value, `${path}.${key}`))
    }
  }
  return problems
}

describe('schemas sent to the model are valid for strict mode', () => {
  it.each([
    ['seek_video', SEEK_VIDEO_TOOL.parameters],
    ['create_marker', CREATE_MARKER_TOOL.parameters],
    ['render_diagram', RENDER_DIAGRAM_TOOL.parameters],
    ['offer_reopen', OFFER_REOPEN_TOOL.parameters],
    ['thread_reflection', REFLECTION_SCHEMA],
    ['quiz', QUIZ_SCHEMA],
    ['quiz_evaluation', EVALUATION_SCHEMA],
    ['quiz_weakness', WEAKNESS_SCHEMA],
    ['session_summary', SUMMARY_SCHEMA],
  ])('%s', (_name, schema) => {
    expect(unsupportedKeywords(schema)).toEqual([])
    expect(strictShapeProblems(schema)).toEqual([])
  })
})

describe('interpretDiagram', () => {
  const call = (diagram: unknown) => ({ callId: 'd1', name: 'render_diagram', arguments: JSON.stringify({ diagram }) })

  it('accepts a trust-boundary flow and clips over-long labels instead of rejecting', () => {
    const result = interpretDiagram(
      call({
        kind: 'flow',
        title: 'Policy enforcement fora do modelo',
        direction: 'down',
        nodes: [
          { id: 'u', label: 'Usuário', group: null },
          { id: 'm', label: 'Modelo', group: 'app' },
          { id: 'p', label: 'x'.repeat(200), group: 'app' },
        ],
        edges: [
          { from: 'u', to: 'm', label: 'pedido' },
          { from: 'm', to: 'p', label: null },
        ],
        groups: [{ id: 'app', label: 'Trust boundary' }],
      }),
    )
    expect(result.ok).toBe(true)
    if (result.ok && result.action.type === 'diagram' && result.action.diagram.kind === 'flow') {
      expect(result.action.diagram.nodes[2]?.label.length).toBe(90)
    }
  })

  it('drops diagrams whose references do not resolve', () => {
    const broken = interpretDiagram(
      call({ kind: 'flow', title: 't', direction: 'down', nodes: [{ id: 'a', label: 'A', group: null }, { id: 'b', label: 'B', group: 'nope' }], edges: [{ from: 'a', to: 'z', label: null }], groups: [] }),
    )
    expect(broken).toMatchObject({ ok: false })
    expect(interpretDiagram(call({ kind: 'matrix', title: 't', rows: ['Ana'], columns: ['ler', 'editar'], cells: [['sim']] }))).toMatchObject({ ok: false })
    expect(interpretDiagram({ callId: 'x', name: 'render_diagram', arguments: '{nope' })).toMatchObject({ ok: false })
  })
})
