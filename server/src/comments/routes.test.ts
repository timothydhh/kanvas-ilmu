import { beforeAll, describe, expect, it } from 'vitest'
import type { Board, NodeCommentRecord, Project, Workspace } from '../../../src/shared/api'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { HttpError } from '../errors'
import { createTestDb, type TestDb } from '../db/testDb'

const OWNER = '00000000-0000-0000-0000-0000000000a1'
const COMMENTER = '00000000-0000-0000-0000-0000000000b1'
const VIEWER = '00000000-0000-0000-0000-0000000000c1'
const OUTSIDER = '00000000-0000-0000-0000-0000000000d1'

let t: TestDb
let boardId: string
const verifyToken: VerifyToken = async (token) => {
  if (![OWNER, COMMENTER, VIEWER, OUTSIDER].includes(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}
const app = () => createApp(loadConfig({ NODE_ENV: 'test' }), { verifyToken, sql: t.sql, storage: null })
const req = (user: string, method: string, path: string, body?: unknown) =>
  app().request(path, { method, headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

beforeAll(async () => {
  t = await createTestDb()
  await t.addUser(OWNER, 'owner@x.co')
  await t.addUser(COMMENTER, 'commenter@x.co')
  await t.addUser(VIEWER, 'viewer@x.co')
  await t.addUser(OUTSIDER, 'outsider@x.co')
  const ws = ((await (await req(OWNER, 'GET', '/workspaces')).json()) as Workspace[])[0].id
  const project = (await (await req(OWNER, 'POST', '/projects', { workspaceId: ws, folderId: null, name: 'Bio', type: 'study' })).json()) as Project
  boardId = ((await (await req(OWNER, 'GET', `/projects/${project.id}/boards`)).json()) as Board[])[0].id
  await t.sql.query(`insert into project_members (project_id, user_id, role) values ($1, $2, 'commenter'), ($1, $3, 'viewer')`, [project.id, COMMENTER, VIEWER])
})

describe('comments pinned to nodes (U26, K7, #141)', () => {
  it('threads, resolves, edits and deletes with the right roles', async () => {
    const res = await req(COMMENTER, 'POST', `/boards/${boardId}/comments`, { nodeId: 'n1', text: 'Is this right, @owner?' })
    expect(res.status).toBe(201)
    const root = (await res.json()) as NodeCommentRecord
    expect(root).toMatchObject({ boardId, nodeId: 'n1', text: 'Is this right, @owner?', resolved: false, author: { userId: COMMENTER } })
    expect(root.parentId).toBeUndefined()

    // A reply to a reply joins the top comment's thread.
    const reply = (await (await req(OWNER, 'POST', `/boards/${boardId}/comments`, { nodeId: 'n1', text: 'Yes', parentId: root.id })).json()) as NodeCommentRecord
    const nested = (await (await req(COMMENTER, 'POST', `/boards/${boardId}/comments`, { nodeId: 'n1', text: 'Thanks', parentId: reply.id })).json()) as NodeCommentRecord
    expect(reply.parentId).toBe(root.id)
    expect(nested.parentId).toBe(root.id)
    // A parent on another node is refused.
    expect((await req(OWNER, 'POST', `/boards/${boardId}/comments`, { nodeId: 'n2', text: 'x', parentId: root.id })).status).toBe(400)

    // Viewers read but can't write; outsiders see nothing.
    const list = (await (await req(VIEWER, 'GET', `/boards/${boardId}/comments`)).json()) as NodeCommentRecord[]
    expect(list.map((c) => c.text)).toEqual(['Is this right, @owner?', 'Yes', 'Thanks'])
    expect((await req(VIEWER, 'POST', `/boards/${boardId}/comments`, { nodeId: 'n1', text: 'hi' })).status).toBe(403)
    expect((await req(VIEWER, 'PATCH', `/comments/${root.id}`, { resolved: true })).status).toBe(403)
    expect((await req(OUTSIDER, 'GET', `/boards/${boardId}/comments`)).status).toBe(404)
    expect((await req(OUTSIDER, 'PATCH', `/comments/${root.id}`, { resolved: true })).status).toBe(404)

    // Resolve and reopen.
    expect(((await (await req(OWNER, 'PATCH', `/comments/${root.id}`, { resolved: true })).json()) as NodeCommentRecord).resolved).toBe(true)
    expect(((await (await req(COMMENTER, 'PATCH', `/comments/${root.id}`, { resolved: false })).json()) as NodeCommentRecord).resolved).toBe(false)

    // Only the author edits; the owner may delete anyone's; deleting a top comment removes its thread.
    expect((await req(OWNER, 'PATCH', `/comments/${root.id}`, { text: 'changed' })).status).toBe(403)
    expect(((await (await req(COMMENTER, 'PATCH', `/comments/${root.id}`, { text: 'Is this right?' })).json()) as NodeCommentRecord).text).toBe('Is this right?')
    expect((await req(COMMENTER, 'DELETE', `/comments/${reply.id}`)).status).toBe(403)
    expect((await req(OWNER, 'DELETE', `/comments/${root.id}`)).status).toBe(204)
    expect(await (await req(OWNER, 'GET', `/boards/${boardId}/comments`)).json()).toEqual([])
  })

  it('validates input', async () => {
    for (const body of [{ nodeId: 'n1', text: '' }, { nodeId: 'n1', text: 'x'.repeat(4001) }, { text: 'no node' }, { nodeId: 'n1', text: 'x', extra: 1 }]) {
      expect((await req(OWNER, 'POST', `/boards/${boardId}/comments`, body)).status).toBe(400)
    }
    expect((await req(OWNER, 'GET', '/boards/not-a-uuid/comments')).status).toBe(404)
  })
})
