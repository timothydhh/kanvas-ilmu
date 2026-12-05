import { describe, expect, it } from 'vitest'
import { selectAllAction } from './selectAll'

describe('selectAllAction', () => {
  it('selects all on the first press', () => {
    expect(selectAllAction({ allIds: ['a', 'b', 'c'], selected: [], canEdit: true })).toBe('select-all')
    expect(selectAllAction({ allIds: ['a', 'b', 'c'], selected: ['a'], canEdit: true })).toBe('select-all')
  })

  it('deletes all when everything is already selected and the viewer can edit', () => {
    expect(selectAllAction({ allIds: ['a', 'b', 'c'], selected: ['a', 'b', 'c'], canEdit: true })).toBe('delete-all')
    // order of the selection does not matter
    expect(selectAllAction({ allIds: ['a', 'b'], selected: ['b', 'a'], canEdit: true })).toBe('delete-all')
  })

  it('never deletes for a viewer who cannot edit — just re-selects', () => {
    expect(selectAllAction({ allIds: ['a', 'b'], selected: ['a', 'b'], canEdit: false })).toBe('select-all')
  })

  it('does nothing on an empty board', () => {
    expect(selectAllAction({ allIds: [], selected: [], canEdit: true })).toBe('noop')
  })

  it('a partial selection of the same size is still just select-all (ids must match)', () => {
    // two selected, two on board, but one id differs → not "all selected"
    expect(selectAllAction({ allIds: ['a', 'b'], selected: ['a', 'x'], canEdit: true })).toBe('select-all')
  })
})
