/**
 * The real C-2 client (Track B, B1.1): every `KanvasApi` call over HTTP to Track B's server.
 * The AI half is Track C's `createRealAi` (./ai.ts), wired in here with the same auth.
 *
 * Errors: every method rejects with a C-2 `ApiError`. The server's error body is passed through;
 * a network failure becomes `offline` (retryable); anything else without a body is mapped by status.
 *
 * Save status (`status`): 'saving' while a write is in flight, 'error' after a write failed (in a
 * way a retry could fix) until a write succeeds, 'offline' after a network failure, a 503 or a
 * token refresh that couldn't reach Supabase, until a call gets through.
 */
import { isApiError, type ApiError, type ApiErrorCode, type Board, type BoardWithContent, type FilePage, type FileRef, type Folder, type InviteLink, type KanvasApi, type Member, type NodeCommentRecord, type Profile, type Project, type SaveStatus, type Session, type SubmitOpsResult, type Workspace } from '../../shared/api'
import { createRealAi } from './ai'
import type { AuthAdapter } from './auth'

export interface RealApiOptions {
  /** Server origin, e.g. https://api.kanvas.app. */
  baseUrl: string
  auth: AuthAdapter
  fetch?: typeof fetch
  /** For upload progress. Defaults to the browser's XMLHttpRequest. */
  xhr?: () => XMLHttpRequest
}

const RETRYABLE = new Set<ApiErrorCode>(['conflict', 'rate_limited', 'offline', 'internal'])
const CODE_BY_STATUS: Record<number, ApiErrorCode> = { 400: 'invalid_input', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 413: 'invalid_input', 415: 'invalid_input', 422: 'invalid_batch', 429: 'rate_limited', 503: 'offline' }

function apiError(code: ApiErrorCode, message: string): ApiError {
  return { kind: 'api_error', code, message, retryable: RETRYABLE.has(code) }
}

async function errorFrom(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => null)
  if (isApiError(body)) return body
  const code = CODE_BY_STATUS[res.status] ?? 'internal'
  return apiError(code, res.status >= 500 ? 'Something went wrong on the server. Try again.' : `Request failed (${res.status})`)
}

const q = (params: Record<string, string | number | boolean | null | undefined>) => {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) s.set(k, v === null ? 'null' : String(v))
  const out = s.toString()
  return out ? `?${out}` : ''
}
const enc = encodeURIComponent

export function createRealApi(options: RealApiOptions): KanvasApi {
  const root = options.baseUrl.replace(/\/+$/, '')
  const fetchImpl = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const { auth } = options

  // ---- save status
  let pendingWrites = 0
  let failed = false
  let offline = false
  let status: SaveStatus = 'saved'
  const listeners = new Set<(s: SaveStatus) => void>()
  const update = () => {
    const next: SaveStatus = offline ? 'offline' : pendingWrites > 0 ? 'saving' : failed ? 'error' : 'saved'
    if (next === status) return
    status = next
    for (const l of [...listeners]) l(status)
  }

  /** `offline` errors (network, 503, a token refresh that couldn't reach Supabase) set the offline flag. */
  const markOffline = (e: unknown) => {
    if (isApiError(e) && e.code === 'offline') offline = true
  }

  /**
   * How a write ended, for the save status: 'ok' clears an earlier failure, 'failed' (a retry could
   * fix it: network, server, conflict) sets it, 'refused' (bad input, no permission) leaves it as is.
   */
  type Outcome = 'ok' | 'failed' | 'refused'
  const outcomeOf = (e: unknown): Outcome => (!isApiError(e) || e.retryable ? 'failed' : 'refused')
  const settleWrite = (outcome: Outcome) => {
    pendingWrites--
    if (outcome === 'ok') failed = false
    else if (outcome === 'failed') failed = true
    update()
  }

  async function token(): Promise<string> {
    let t: string | null
    try {
      t = await auth.accessToken()
    } catch (e) {
      markOffline(e)
      throw e
    }
    if (!t) throw apiError('unauthorized', 'Sign in to continue.')
    return t
  }

  /** One JSON call. `write` calls count toward the save status. */
  async function call<T>(method: string, path: string, body?: unknown, write = method !== 'GET'): Promise<T> {
    if (write) {
      pendingWrites++
      update()
    }
    let outcome: Outcome = 'ok'
    try {
      const t = await token()
      let res: Response
      try {
        res = await fetchImpl(`${root}${path}`, {
          method,
          headers: { Authorization: `Bearer ${t}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        })
      } catch {
        offline = true
        throw apiError('offline', "Can't reach the server. Check your connection.")
      }
      offline = false
      if (!res.ok) {
        const err = await errorFrom(res)
        markOffline(err)
        throw err
      }
      return (res.status === 204 ? undefined : await res.json()) as T
    } catch (e) {
      // A rejected request (bad input, no permission) is the caller's to show. The indicator only
      // reports failures to save that a retry could fix: network, server errors, conflicts.
      outcome = outcomeOf(e)
      throw e
    } finally {
      if (write) settleWrite(outcome)
    }
  }

  function upload(projectId: string, file: File, onProgress?: (fraction: number) => void): Promise<FileRef> {
    return new Promise((resolve, reject) => {
      pendingWrites++
      update()
      const done = settleWrite
      token().then((t) => {
        const xhr = (options.xhr ?? (() => new XMLHttpRequest()))()
        xhr.open('POST', `${root}/projects/${enc(projectId)}/files`)
        xhr.setRequestHeader('Authorization', `Bearer ${t}`)
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) onProgress?.(e.loaded / e.total)
        }
        xhr.onerror = () => {
          offline = true
          done('failed')
          reject(apiError('offline', "Can't reach the server. Check your connection."))
        }
        xhr.onload = () => {
          offline = false
          let body: unknown = null
          try {
            body = JSON.parse(xhr.responseText)
          } catch {
            /* not JSON */
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            onProgress?.(1)
            done('ok')
            resolve(body as FileRef)
          } else {
            const err = isApiError(body) ? body : apiError(CODE_BY_STATUS[xhr.status] ?? 'internal', `Upload failed (${xhr.status})`)
            markOffline(err)
            done(outcomeOf(err))
            reject(err)
          }
        }
        const form = new FormData()
        form.append('file', file)
        xhr.send(form)
      }, (e) => {
        done(outcomeOf(e))
        reject(e)
      })
    })
  }

  // Joining projects someone invited this address to (verified email only, checked server-side).
  // Once per user per page load: Supabase repeats SIGNED_IN on tab refocus and in other tabs.
  // A failed claim is forgotten so the next SIGNED_IN tries again.
  const claimed = new Set<string>()
  const claimInvites = (userId: string) => {
    if (claimed.has(userId)) return
    claimed.add(userId)
    call('POST', '/me/claim-invites', undefined, false).catch(() => claimed.delete(userId))
  }

  const ai = createRealAi({ baseUrl: root, getToken: () => auth.accessToken(), fetch: options.fetch })

  return {
    auth: {
      getSession: () => auth.getSession(),
      signInWithEmail: (email) => auth.signInWithEmail(email),
      signInWithGoogle: () => auth.signInWithGoogle(),
      signOut: () => auth.signOut(),
      onSessionChange(cb) {
        return auth.onSessionChange((session: Session | null, event) => {
          if (event === 'SIGNED_IN' && session) claimInvites(session.user.id)
          cb(session)
        })
      },
    },
    workspaces: {
      list: () => call<Workspace[]>('GET', '/workspaces'),
    },
    folders: {
      list: (workspaceId, include) => call<Folder[]>('GET', `/workspaces/${enc(workspaceId)}/folders${q({ include })}`),
      create: (input) => call<Folder>('POST', '/folders', input),
      update: (id, patch) => call<Folder>('PATCH', `/folders/${enc(id)}`, patch),
      archive: (id) => call<void>('POST', `/folders/${enc(id)}/archive`),
      trash: (id) => call<void>('POST', `/folders/${enc(id)}/trash`),
      restore: (id) => call<void>('POST', `/folders/${enc(id)}/restore`),
    },
    projects: {
      list: (workspaceId, query = {}) => call<Project[]>('GET', `/workspaces/${enc(workspaceId)}/projects${q({ ...query })}`),
      get: (id) => call<Project>('GET', `/projects/${enc(id)}`),
      create: (input) => call<Project>('POST', '/projects', input),
      update: (id, patch) => call<Project>('PATCH', `/projects/${enc(id)}`, patch),
      archive: (id) => call<void>('POST', `/projects/${enc(id)}/archive`),
      trash: (id) => call<void>('POST', `/projects/${enc(id)}/trash`),
      restore: (id) => call<void>('POST', `/projects/${enc(id)}/restore`),
    },
    boards: {
      list: (projectId) => call<Board[]>('GET', `/projects/${enc(projectId)}/boards`),
      get: (boardId) => call<BoardWithContent>('GET', `/boards/${enc(boardId)}`),
      create: (projectId, name) => call<Board>('POST', `/projects/${enc(projectId)}/boards`, { name }),
      rename: (boardId, name) => call<Board>('PATCH', `/boards/${enc(boardId)}`, { name }),
      submitOps: (batch) => call<SubmitOpsResult>('POST', `/boards/${enc(batch.boardId)}/ops`, batch),
      setProgress: (boardId, nodeId, status) => call<void>('PUT', `/boards/${enc(boardId)}/progress/${enc(nodeId)}`, { status }),
    },
    sharing: {
      listMembers: (projectId) => call<Member[]>('GET', `/projects/${enc(projectId)}/members`),
      invite: (projectId, email, role) => call<Member>('POST', `/projects/${enc(projectId)}/invites`, { email, role }),
      createInviteLink: (projectId, role) => call<InviteLink>('POST', `/projects/${enc(projectId)}/invite-links`, { role }),
      acceptInvite: (token) => call<Project>('POST', '/invites/accept', { token }),
      updateRole: (projectId, userId, role) => call<Member>('PATCH', `/projects/${enc(projectId)}/members/${enc(userId)}`, { role }),
      removeMember: (projectId, userId) => call<void>('DELETE', `/projects/${enc(projectId)}/members/${enc(userId)}`),
    },
    files: {
      upload,
      get: (fileId) => call<FileRef>('GET', `/files/${enc(fileId)}`),
      // The server answers 202 with [] while it is still drawing a new file's pages; ask again for up to 3 minutes.
      async pages(fileId) {
        const deadline = Date.now() + 180_000
        for (;;) {
          const t = await token()
          let res: Response
          try {
            res = await fetchImpl(`${root}/files/${enc(fileId)}/pages`, { headers: { Authorization: `Bearer ${t}` } })
          } catch {
            throw apiError('offline', "Can't reach the server. Check your connection.")
          }
          if (!res.ok) throw await errorFrom(res)
          if (res.status !== 202 || Date.now() > deadline) return (await res.json()) as FilePage[]
          await new Promise((r) => setTimeout(r, 4000))
        }
      },
    },
    ai,
    realtime: auth.realtime,
    comments: {
      list: (boardId) => call<NodeCommentRecord[]>('GET', `/boards/${enc(boardId)}/comments`),
      add: (boardId, comment) => call<NodeCommentRecord>('POST', `/boards/${enc(boardId)}/comments`, comment),
      resolve: (commentId, resolved) => call<NodeCommentRecord>('PATCH', `/comments/${enc(commentId)}`, { resolved }),
      edit: (commentId, text) => call<NodeCommentRecord>('PATCH', `/comments/${enc(commentId)}`, { text }),
      remove: (commentId) => call<void>('DELETE', `/comments/${enc(commentId)}`),
    },
    profiles: {
      me: () => call<Profile>('GET', '/profiles/me'),
      get: (userId) => call<Profile>('GET', `/profiles/${enc(userId)}`),
      update: (patch) => call<Profile>('PATCH', '/profiles/me', patch),
      async uploadAvatar(file) {
        const t = await token()
        let res: Response
        try {
          res = await fetchImpl(`${root}/profiles/me/avatar`, { method: 'PUT', headers: { Authorization: `Bearer ${t}`, 'Content-Type': file.type || 'application/octet-stream' }, body: file })
        } catch {
          throw apiError('offline', "Can't reach the server. Check your connection.")
        }
        if (!res.ok) throw await errorFrom(res)
        return (await res.json()) as Profile
      },
    },
    status: {
      get: () => status,
      subscribe(cb) {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    },
  }
}
