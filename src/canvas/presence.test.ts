import { describe, expect, it } from 'vitest'
import { avatarTooltip, cursorPeers, initials, onlineList, type PresenceInfo } from './presence'

const m = (userId: string, displayName: string, extra: Partial<PresenceInfo> = {}): PresenceInfo => ({
  userId, displayName, color: '#123456', ...extra,
})

describe('onlineList', () => {
  it('puts me first, then sorts the rest by display name', () => {
    const list = onlineList([m('u2', 'Zed'), m('me', 'Me'), m('u1', 'Ada')], 'me')
    expect(list.map((x) => x.userId)).toEqual(['me', 'u1', 'u2'])
  })
})

describe('cursorPeers', () => {
  it('is everyone except me', () => {
    const peers = cursorPeers([m('me', 'Me'), m('u1', 'Ada')], 'me')
    expect(peers.map((x) => x.userId)).toEqual(['u1'])
  })
})

describe('avatarTooltip', () => {
  it('shows name and role', () => {
    expect(avatarTooltip(m('u1', 'Ada Lovelace'), 'student')).toBe('Ada Lovelace · Student')
  })
  it('includes the nickname and falls back for an unknown role', () => {
    expect(avatarTooltip(m('u1', 'Ada', { nickname: 'Addie' }), 'ta')).toBe('Ada (Addie) · ta')
  })
  it('omits the role when none is given', () => {
    expect(avatarTooltip(m('u1', 'Ada'))).toBe('Ada')
  })
})

describe('initials', () => {
  it('uses the nickname first, then the display name', () => {
    expect(initials(m('u1', 'Ada', { nickname: 'bo' }))).toBe('B')
    expect(initials(m('u1', 'ada'))).toBe('A')
  })
})
