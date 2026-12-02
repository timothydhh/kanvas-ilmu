import type { BoardSnapshot, GraphNode } from '../types'

/** Small board used by tests on both tracks. Keep it stable; add new fixtures instead of editing. */
export const node = (id: string, clusterId: string | null = 'c1', extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  clusterId,
  kind: 'concept',
  title: `Node ${id}`,
  x: 100,
  y: 100,
  ...extra,
})

export const sampleBoard: BoardSnapshot = {
  clusters: [
    { id: 'c1', name: 'Basics', theme: 'emerald', x: 0, y: 0, w: 800, h: 600 },
    { id: 'c2', name: 'Advanced', theme: 'indigo', x: 1000, y: 0, w: 800, h: 600 },
  ],
  nodes: [
    node('a', 'c1', { x: 50, y: 80, type: 'Core Concept', takeaway: 'Takeaway a', fields: { quiz: [{ q: '?', options: ['x', 'y'], answer: 1 }] } }),
    node('b', 'c1', { x: 350, y: 80 }),
    node('c', 'c2', { x: 1100, y: 80, sources: [{ fileId: 'f1', page: 3 }] }),
  ],
  edges: [
    { id: 'e1', from: 'a', to: 'b', label: 'prerequisite of' },
    { id: 'e2', from: 'b', to: 'c', label: 'prerequisite of' },
  ],
}
