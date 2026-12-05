import { useSyncExternalStore } from 'react'

/** Minimal path router (no dependency). `/` is the dashboard, `/board/:id` a board. */
/** `nodeId` (from `?node=`) asks the board to jump to a node, e.g. from a search result. */
export type Route = { name: 'dashboard' } | { name: 'board'; boardId: string; nodeId?: string } | { name: 'invite'; token: string } | { name: 'profile' }

export function parseRoute(location: string): Route {
  const [path, query = ''] = location.split('?')
  const b = /^\/board\/([^/]+)\/?$/.exec(path)
  if (b) {
    const node = new URLSearchParams(query).get('node')
    return { name: 'board', boardId: decodeURIComponent(b[1]), ...(node ? { nodeId: node } : {}) }
  }
  if (/^\/profile\/?$/.test(path)) return { name: 'profile' }
  const i = /^\/invite\/([^/]+)\/?$/.exec(path)
  return i ? { name: 'invite', token: decodeURIComponent(i[1]) } : { name: 'dashboard' }
}

export const boardPath = (boardId: string, nodeId?: string) => `/board/${encodeURIComponent(boardId)}${nodeId ? `?node=${encodeURIComponent(nodeId)}` : ''}`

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
  if (path === window.location.pathname + window.location.search) return
  window.history[opts.replace ? 'replaceState' : 'pushState'](null, '', path)
  listeners.forEach((cb) => cb())
}

const getPath = () => window.location.pathname + window.location.search

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(subscribe, getPath))
}
