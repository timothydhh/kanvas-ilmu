import { describe, expect, it } from 'vitest'
import type { KanvasApi } from '../shared/api'
import { joinAndFindCanvas } from './InviteAccept'

type Api = Pick<KanvasApi, 'sharing' | 'boards'>
const fake = (boards: () => Promise<{ id: string }[]>, accept: () => Promise<{ id: string }> = async () => ({ id: 'p1' })) =>
  ({ sharing: { acceptInvite: accept }, boards: { list: boards } }) as unknown as Api

describe('joinAndFindCanvas (invite link)', () => {
  it("opens the shared project's canvas, not the dashboard", async () => {
    expect(await joinAndFindCanvas(fake(async () => [{ id: 'b 1' }, { id: 'b2' }]), 't')).toBe('/board/b%201')
  })
  it('falls back to the dashboard when the project has no board or its boards cannot be listed', async () => {
    expect(await joinAndFindCanvas(fake(async () => []), 't')).toBe('/')
    expect(await joinAndFindCanvas(fake(async () => { throw new Error('offline') }), 't')).toBe('/')
  })
  it('rejects when the invite is refused', async () => {
    await expect(joinAndFindCanvas(fake(async () => [], async () => { throw new Error('expired') }), 't')).rejects.toThrow('expired')
  })
})
