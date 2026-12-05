/**
 * Figma/Canva-style Cmd/Ctrl+A behaviour, as a pure decision so it can be
 * tested without the DOM.
 *
 * First press selects every node. Pressing it again while everything is already
 * selected deletes all nodes (reversible with Ctrl+Z). This keeps the familiar
 * "select all" muscle memory while giving the one-key "clear the board" the user
 * asked for — behind a two-step guard so a single stray Cmd+A never wipes work.
 */
export type SelectAllAction = 'select-all' | 'delete-all' | 'noop'

export function selectAllAction(opts: {
  /** Ids of every node on the board. */
  allIds: readonly string[]
  /** Ids currently selected. */
  selected: readonly string[]
  /** Whether the viewer may edit (delete) the board. */
  canEdit: boolean
}): SelectAllAction {
  const { allIds, selected, canEdit } = opts
  if (allIds.length === 0) return 'noop'
  const allSelected = selected.length === allIds.length && allIds.every((id) => selected.includes(id))
  if (allSelected && canEdit) return 'delete-all'
  return 'select-all'
}
