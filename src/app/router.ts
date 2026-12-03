import { useSyncExternalStore } from 'react'

/** Minimal path router (no dependency). `/` is the dashboard, `/board/:id` a board. */
export type Route = { name: 'dashboard' } | { name: 'board'; boardId: string } | { name: 'invite'; token: string }

export function parseRoute(path: string): Route {
  const b = /^\/board\/([^/]+)\/?$/.exec(path)
  if (b) return { name: 'board', boardId: decodeURIComponent(b[1]) }
  const i = /^\/invite\/([^/]+)\/?$/.exec(path)
  return i ? { name: 'invite', token: decodeURIComponent(i[1]) } : { name: 'dashboard' }
}

export const boardPath = (boardId: string) => `/board/${encodeURIComponent(boardId)}`

const listeners = new Set<() => void>()
const onPop = () => listeners.forEach((cb) => cb())

function subscribe(cb: () => void) {
  if (!listeners.size) window.addEventListener('popstate', onPop)
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
    if (!listeners.size) window.removeEventListener('popstate', onPop)
  }
}

export function navigate(path: string, opts: { replace?: boolean } = {}) {
  if (path === window.location.pathname) return
  window.history[opts.replace ? 'replaceState' : 'pushState'](null, '', path)
  listeners.forEach((cb) => cb())
}

const getPath = () => window.location.pathname

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(subscribe, getPath))
}
