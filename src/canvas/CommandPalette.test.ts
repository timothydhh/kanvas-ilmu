import { describe, expect, it } from 'vitest'
import { filterCommands, filterWithScope, type Command } from './CommandPalette'

const c = (id: string, label: string, group: Command['group']): Command => ({ id, label, group, run: () => {} })
const items = [c('n1', 'Go to: Attention', 'Node'), c('n2', 'Go to: Transformer', 'Node'), c('b1', 'Zoom to box: Models', 'Box'), c('a1', 'Auto-layout board', 'Action'), c('a2', 'Tool: Node', 'Action')]

describe('filterCommands', () => {
  it('matches every word, in any order, ignoring case', () => {
    expect(filterCommands(items, 'attention go').map((x) => x.id)).toEqual(['n1'])
    expect(filterCommands(items, 'LAYOUT').map((x) => x.id)).toEqual(['a1'])
  })
  it('returns everything for an empty query, actions first, then boxes, then nodes', () => {
    expect(filterCommands(items, '').map((x) => x.group)).toEqual(['Action', 'Action', 'Box', 'Node', 'Node'])
  })
  it('puts a label that starts with the query ahead of one that only contains it', () => {
    expect(filterCommands(items, 'tool')[0].id).toBe('a2')
    expect(filterCommands([c('x', 'Open the tool', 'Action'), c('y', 'Tool: Box', 'Action')], 'tool').map((v) => v.id)).toEqual(['y', 'x'])
  })
  it('finds nothing for words that are not there, and caps the list', () => {
    expect(filterCommands(items, 'zzz')).toEqual([])
    expect(filterCommands(Array.from({ length: 100 }, (_, i) => c(`i${i}`, `Go to: ${i}`, 'Node')), '', 40)).toHaveLength(40)
  })
})

describe('filterWithScope (U3)', () => {
  // box-m owns n1; box-other owns n2.
  const scoped = [
    c('box-m', 'Zoom to box: Models', 'Box'),
    c('box-other', 'Zoom to box: Other', 'Box'),
    c('node-n1', 'Go to: Attention', 'Node'),
    c('node-n2', 'Go to: Transformer', 'Node'),
    c('a1', 'Auto-layout board', 'Action'),
  ]
  const boxOf = (id: string) => (id === 'node-n1' ? 'box-m' : id === 'node-n2' ? 'box-other' : null)

  it('with no scope, behaves like filterCommands', () => {
    expect(filterWithScope(scoped, '', null, boxOf).length).toBe(scoped.length)
  })
  it('with a box scope, keeps that box, its nodes, and actions only', () => {
    const ids = filterWithScope(scoped, '', 'box-m', boxOf).map((x) => x.id).sort()
    expect(ids).toEqual(['a1', 'box-m', 'node-n1'])
  })
  it('a query still narrows within the scope', () => {
    expect(filterWithScope(scoped, 'attention', 'box-m', boxOf).map((x) => x.id)).toEqual(['node-n1'])
    expect(filterWithScope(scoped, 'transformer', 'box-m', boxOf)).toEqual([])
  })
})
