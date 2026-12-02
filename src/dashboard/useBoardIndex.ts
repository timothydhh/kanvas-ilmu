import { useCallback, useMemo, useRef, useState } from 'react'
import type { KanvasApi, Project } from '../shared/api'
import { buildDocs, type IndexedBoard, type SearchDoc } from './search'

const PARALLEL = 4

/**
 * Loads the boards of the given projects on demand (search needs their text) and keeps them until a
 * project changes (`updatedAt`). Nothing is fetched until `ensure()` is called, e.g. on the first keystroke.
 * A project whose boards fail to load is left out of the index.
 */
export function useBoardIndex(api: KanvasApi, projects: readonly Project[]) {
  const cache = useRef(new Map<string, IndexedBoard[]>())
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(false)
  const running = useRef(false)

  const ensure = useCallback(async () => {
    if (running.current) return
    const todo = projects.filter((p) => !cache.current.has(`${p.id}:${p.updatedAt}`))
    if (!todo.length) return
    running.current = true
    setLoading(true)
    try {
      for (let i = 0; i < todo.length; i += PARALLEL) {
        await Promise.all(todo.slice(i, i + PARALLEL).map(async (p) => {
          try {
            const list = await api.boards.list(p.id)
            const loaded = await Promise.all(list.map((b) => api.boards.get(b.id)))
            cache.current.set(`${p.id}:${p.updatedAt}`, loaded.map((b) => ({ projectId: p.id, projectName: p.name, boardId: b.id, snapshot: b.snapshot })))
          } catch {
            cache.current.set(`${p.id}:${p.updatedAt}`, []) // don't retry a broken project on every keystroke
          }
        }))
        setVersion((v) => v + 1)
      }
    } finally {
      running.current = false
      setLoading(false)
    }
  }, [api, projects])

  const docs: SearchDoc[] = useMemo(() => {
    const boards = projects.flatMap((p) => cache.current.get(`${p.id}:${p.updatedAt}`) ?? [])
    return buildDocs(projects, boards)
    // `version` changes as boards arrive; the cache itself is a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, version])

  return { docs, loading, ensure }
}
