import { describe, expect, it } from 'vitest'
import { filterCommands, type Command } from './CommandPalette'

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
