import { describe, expect, it } from 'vitest'
import type { KanvasApi } from '../shared/api'
import { describeApiContract, type ApiContractHarness, type ContractUser } from '../shared/api.contract'
import { createMockApi } from './mockApi'

/**
 * The C-2 contract suite (B0.8) against the mock. The real client runs the same suite against the
 * server in server/src/contract/api.contract.test.ts.
 *
 * The mock keeps one session per instance (signing in replaces it), so each contract user gets a
 * view of the shared instance that signs in as them before every call.
 */

const ASYNC_NAMESPACES = ['workspaces', 'folders', 'projects', 'boards', 'sharing', 'files'] as const

function mockHarness(): ApiContractHarness {
  const mock = createMockApi()
  const users = new Map<string, ContractUser>()
  const emailOf = (label: string) => `${label}@contract.test`
  let current: string | null = null

  function as(email: string): KanvasApi {
    // Already signed in as this user: call straight through, so a write starts synchronously (the status case checks that).
    const asMe = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => (...a: A): Promise<R> =>
      current === email ? fn(...a) : mock.auth.signInWithEmail(email).then(() => ((current = email), fn(...a)))
    const view = { ...mock } as Record<string, unknown>
    for (const ns of ASYNC_NAMESPACES) {
      const methods = mock[ns] as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
      view[ns] = Object.fromEntries(Object.entries(methods).map(([k, fn]) => [k, asMe(fn)]))
    }
    view.auth = { ...mock.auth, getSession: asMe(mock.auth.getSession) }
    view.ai = { ...mock.ai, reportOutcome: asMe(mock.ai.reportOutcome) }
    return view as unknown as KanvasApi
  }

  return {
    emailOf,
    async user(label) {
      let u = users.get(label)
      if (!u) {
        const email = emailOf(label)
        await mock.auth.signInWithEmail(email)
        current = email
        const session = await mock.auth.getSession()
        u = { api: as(email), id: session!.user.id, email }
        users.set(label, u)
      }
      return u
    },
    signedOut: () => createMockApi(),
  }
}

// Where the mock and the server disagree. Track A owns the mock, so these stay skipped here (and
// listed in the B0.8 PR) until Track A decides; the real client passes them.
describeApiContract('mock', async () => mockHarness(), { describe, it, expect }, {
  skip: {
    'projects: pinned is per user, and viewers can pin': 'mock pins the project for every member and needs editor to pin',
    'boards: submitOps rejects a malformed baseVersion with invalid_batch': "mock answers invalid_input for a negative baseVersion",
    'ai: reportOutcome on an unknown job is not_found': 'mock accepts an outcome for any job id',
  },
})
