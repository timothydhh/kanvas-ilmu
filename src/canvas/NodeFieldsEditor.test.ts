import { describe, expect, it } from 'vitest'
import {
  addAssignee,
  addChecklistItem,
  checklistPatch,
  fieldsForKind,
  togglePick,
  toggleChecklistItem,
} from './NodeFieldsEditor'
import type { ChecklistItem } from '../shared/types'

describe('fieldsForKind (PM1: kind decides which fields show)', () => {
  it('shows task fields for task and milestone', () => {
    expect(fieldsForKind('task')).toEqual(['task'])
    expect(fieldsForKind('milestone')).toEqual(['task'])
  })
  it('shows file/link fields for those kinds', () => {
    expect(fieldsForKind('file')).toEqual(['file'])
    expect(fieldsForKind('link')).toEqual(['link'])
  })
  it('shows no extra fields for concept and note', () => {
    expect(fieldsForKind('concept')).toEqual([])
    expect(fieldsForKind('note')).toEqual([])
  })
})

describe('togglePick', () => {
  it('selects a new value', () => {
    expect(togglePick<'todo' | 'done'>('todo', 'done')).toBe('done')
    expect(togglePick<'todo' | 'done'>(undefined, 'todo')).toBe('todo')
  })
  it('clears to null when the active value is clicked again', () => {
    expect(togglePick('done', 'done')).toBeNull()
  })
})

describe('checklist helpers', () => {
  const base: ChecklistItem[] = [{ id: 'a', text: 'read chapter', done: false }]

  it('adds a trimmed item with a given id', () => {
    const next = addChecklistItem(base, '  do exercises  ', 'b')
    expect(next).toHaveLength(2)
    expect(next[1]).toEqual({ id: 'b', text: 'do exercises', done: false })
  })
  it('ignores blank text (returns the same list reference)', () => {
    expect(addChecklistItem(base, '   ', 'b')).toBe(base)
  })
  it('toggles done by id without touching others', () => {
    const two = addChecklistItem(base, 'two', 'b')
    const toggled = toggleChecklistItem(two, 'a')
    expect(toggled[0].done).toBe(true)
    expect(toggled[1].done).toBe(false)
  })
  it('patch keeps the list, or removes the field (null) when empty', () => {
    expect(checklistPatch(base)).toEqual({ checklist: base })
    expect(checklistPatch([])).toEqual({ checklist: null })
  })
})

describe('addAssignee', () => {
  it('appends a unique, trimmed name', () => {
    expect(addAssignee(['me'], '  you ')).toEqual(['me', 'you'])
  })
  it('returns null for a duplicate or blank', () => {
    expect(addAssignee(['me'], 'me')).toBeNull()
    expect(addAssignee(['me'], '  ')).toBeNull()
  })
})
