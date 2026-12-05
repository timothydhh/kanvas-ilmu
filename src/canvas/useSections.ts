import { useCallback, useEffect, useState } from 'react'
import { loadSections, newSectionId, saveSections, type Section } from './sections'

/** Per-board section list, persisted to localStorage. Sections are a local navigation aid. */
export function useSections(boardId: string) {
  const [sections, setSections] = useState<Section[]>(() => loadSections(boardId))

  // Reload when the board changes.
  useEffect(() => { setSections(loadSections(boardId)) }, [boardId])
  // Persist on every change.
  useEffect(() => { saveSections(boardId, sections) }, [boardId, sections])

  const addSection = useCallback((rect: { x: number; y: number; w: number; h: number }, name?: string): Section => {
    const section: Section = { id: newSectionId(), name: name?.trim() || `Section ${Date.now() % 1000}`, ...rect }
    setSections((s) => [...s, section])
    return section
  }, [])

  const renameSection = useCallback((id: string, name: string) => {
    const n = name.trim()
    if (!n) return
    setSections((s) => s.map((x) => (x.id === id ? { ...x, name: n } : x)))
  }, [])

  const removeSection = useCallback((id: string) => {
    setSections((s) => s.filter((x) => x.id !== id))
  }, [])

  return { sections, addSection, renameSection, removeSection }
}
