import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KanvasApi, Project } from '../shared/api'
import { buildDocs, type IndexedBoard, type SearchDoc } from './search'

const PARALLEL = 4

/** The cache key for a project's boards: a project that changed (`updatedAt`) is loaded again. */
export const cacheKey = (p: { id: string; updatedAt: string }) => `${p.id}:${p.updatedAt}`

/** Which of these projects still need their boards loaded? Pure, so the "late arrivals" rule is testable. */
export function projectsToLoad<T extends { id: string; updatedAt: string }>(projects: readonly T[], loaded: { has(key: string): boolean }): T[] {
  return projects.filter((p) => !loaded.has(cacheKey(p)))
}

/**
 * Loads the boards of the given projects on demand (search needs their text) and keeps them until a project changes.
 * Nothing is fetched until `ensure()` is first called (the first keystroke). After that, any project that appears
 * later (the list was still loading when the user started typing, or one was added) is loaded too, so results never
 * wait for another keystroke. A project whose boards fail to load is left out and not retried on every change.
 */
export function useBoardIndex(api: KanvasApi, projects: readonly Project[]) {
  const cache = useRef(new Map<string, IndexedBoard[]>())
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(false)
  const running = useRef(false)
  const wanted = useRef(false)
  const latest = useRef(projects)
  latest.current = projects

  const ensure = useCallback(async () => {
    wanted.current = true
    if (running.current) return // the running pass re-checks the latest list when it finishes a batch
    running.current = true
    setLoading(true)
    try {
      for (let todo = projectsToLoad(latest.current, cache.current); todo.length; todo = projectsToLoad(latest.current, cache.current)) {
        for (let i = 0; i < todo.length; i += PARALLEL) {
          await Promise.all(todo.slice(i, i + PARALLEL).map(async (p) => {
            try {
              const list = await api.boards.list(p.id)
              const loaded = await Promise.all(list.map((b) => api.boards.get(b.id)))
              cache.current.set(cacheKey(p), loaded.map((b) => ({ projectId: p.id, projectName: p.name, boardId: b.id, snapshot: b.snapshot })))
            } catch {
              cache.current.set(cacheKey(p), []) // don't retry a broken project forever
            }
          }))
          setVersion((v) => v + 1)
        }
      }
    } finally {
      running.current = false
      setLoading(false)
    }
  }, [api])

  // Once searching has started, pick up projects that arrive or change afterwards.
  useEffect(() => {
    if (wanted.current) void ensure()
  }, [projects, ensure])

  const docs: SearchDoc[] = useMemo(() => {
    const boards = projects.flatMap((p) => cache.current.get(cacheKey(p)) ?? [])
    return buildDocs(projects, boards)
    // `version` changes as boards arrive; the cache itself is a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, version])

  return { docs, loading, ensure }
}
