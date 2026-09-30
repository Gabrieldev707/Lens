import type { FlowDiagram } from '@lens/schemas'
import { describe, expect, it } from 'vitest'
import { layoutFlow, layoutSequence, wrapLabel } from './layout'

const node = (id: string, label = id, group: string | null = null) => ({ id, label, group })

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

describe('wrapLabel', () => {
  it('wraps words, caps lines and marks truncation', () => {
    expect(wrapLabel('Policy enforcement fora do modelo')).toEqual(['Policy enforcement', 'fora do modelo'])
    expect(wrapLabel('um dois três quatro cinco seis sete oito nove dez onze doze treze', 10, 2)).toHaveLength(2)
    expect(wrapLabel('um dois três quatro cinco seis sete oito nove dez onze doze treze', 10, 2).at(-1)).toMatch(/…$/)
  })
})

describe('layoutFlow', () => {
  const trust: FlowDiagram = {
    kind: 'flow',
    title: 'Trust boundary',
    direction: 'down',
    nodes: [node('user', 'Usuário'), node('model', 'Modelo', 'app'), node('policy', 'Policy engine', 'app'), node('db', 'Banco de dados')],
    edges: [
      { from: 'user', to: 'model', label: 'pedido' },
      { from: 'model', to: 'policy', label: 'ação proposta' },
      { from: 'policy', to: 'db', label: 'permitido' },
      { from: 'policy', to: 'model', label: 'negado' },
    ],
    groups: [{ id: 'app', label: 'Aplicação' }],
  }

  it('layers a chain top to bottom without overlapping nodes', () => {
    const layout = layoutFlow(trust)
    const ys = ['user', 'model', 'policy', 'db'].map((id) => layout.nodes.find((n) => n.id === id)?.y ?? -1)
    expect(ys).toEqual([...ys].sort((a, b) => a - b))
    for (const a of layout.nodes) for (const b of layout.nodes) if (a !== b) expect(overlaps(a, b)).toBe(false)
  })

  it('treats cycle-closing edges as back edges routed around the nodes', () => {
    const layout = layoutFlow(trust)
    expect(layout.edges.filter((e) => e.back).map((e) => `${e.from}>${e.to}`)).toEqual(['policy>model'])
  })

  it('draws a boundary around exactly its members and keeps everything inside the canvas', () => {
    const layout = layoutFlow(trust)
    const group = layout.groups[0]
    expect(group).toBeDefined()
    for (const n of layout.nodes) {
      const inside = group !== undefined && n.x >= group.x && n.x + n.w <= group.x + group.w && n.y >= group.y && n.y + n.h <= group.y + group.h
      expect(inside).toBe(n.group === 'app')
      expect(n.x + n.w).toBeLessThanOrEqual(layout.width)
      expect(n.y + n.h).toBeLessThanOrEqual(layout.height)
    }
  })

  it('lays out left to right when asked', () => {
    const layout = layoutFlow({ ...trust, direction: 'right', groups: [], nodes: trust.nodes.map((n) => ({ ...n, group: null })) })
    const xs = ['user', 'model', 'policy'].map((id) => layout.nodes.find((n) => n.id === id)?.x ?? -1)
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
  })

  it('places branches side by side in the same layer', () => {
    const layout = layoutFlow({
      kind: 'flow',
      title: 'RBAC',
      direction: 'down',
      nodes: [node('role', 'Analista'), node('a', 'ver relatórios'), node('b', 'exportar')],
      edges: [
        { from: 'role', to: 'a', label: null },
        { from: 'role', to: 'b', label: null },
      ],
      groups: [],
    })
    const [a, b] = ['a', 'b'].map((id) => layout.nodes.find((n) => n.id === id))
    expect(a?.y).toBe(b?.y)
    expect(a?.x).not.toBe(b?.x)
  })
})

describe('layoutSequence', () => {
  it('places actors in columns and steps top to bottom, detecting self messages', () => {
    const layout = layoutSequence({
      kind: 'sequence',
      title: 'Kerberos',
      actors: ['Cliente', 'KDC', 'Serviço'],
      steps: [
        { from: 'Cliente', to: 'KDC', label: 'AS-REQ' },
        { from: 'KDC', to: 'KDC', label: 'valida' },
        { from: 'KDC', to: 'Cliente', label: 'TGT' },
      ],
    })
    expect(layout.actors.map((a) => a.x)).toEqual([...layout.actors.map((a) => a.x)].sort((a, b) => a - b))
    expect(layout.steps.map((s) => s.self)).toEqual([false, true, false])
    expect(layout.steps[2]?.y).toBeGreaterThan(layout.steps[0]?.y ?? 0)
    expect(layout.width).toBeGreaterThan(layout.actors.at(-1)?.x ?? 0)
  })
})

describe('layoutFlow label placement', () => {
  it('keeps edge labels off the group title band', () => {
    const layout = layoutFlow({
      kind: 'flow',
      title: 't',
      direction: 'down',
      nodes: [
        { id: 'u', label: 'Usuário', group: null },
        { id: 'm', label: 'Modelo', group: 'app' },
      ],
      edges: [{ from: 'u', to: 'm', label: 'pedido' }],
      groups: [{ id: 'app', label: 'Trust boundary' }],
    })
    const group = layout.groups[0]
    const edge = layout.edges[0]
    expect(group && edge).toBeTruthy()
    // Label box spans labelY ± 9; the group title occupies the first 18 px of the group.
    expect((edge?.labelY ?? 0) + 9).toBeLessThanOrEqual(group?.y ?? 0)
  })
})
