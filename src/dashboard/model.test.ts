import { describe, expect, it, vi } from 'vitest'
import type { Folder, Project } from '../shared/api'
import { sampleBoard } from '../shared/fixtures/sampleBoard'
import { buildFolderTree, dropZone, folderOptions, folderPath, formatCalendarDay, initials, needsSnapshot, pinnedProjects, planFolderDrop, recentProjects, relativeTime, thumbnail, upcomingDates } from './model'

const f = (id: string, parentId: string | null, order: number): Folder => ({ id, workspaceId: 'w', parentId, name: id, order })
const folders = [f('a', null, 0), f('b', null, 1), f('c', null, 2), f('a1', 'a', 0), f('a2', 'a', 1)]

describe('folder tree', () => {
  it('nests and sorts', () => {
    const tree = buildFolderTree([f('b', null, 1), f('a', null, 0), f('a1', 'a', 0)])
    expect(tree.map((n) => n.folder.id)).toEqual(['a', 'b'])
    expect(tree[0].children.map((n) => [n.folder.id, n.depth])).toEqual([['a1', 1]])
  })
  it('shows orphans at the top and builds paths', () => {
    expect(buildFolderTree([f('x', 'gone', 0)]).map((n) => n.folder.id)).toEqual(['x'])
    expect(folderPath(folders, 'a2').map((k) => k.id)).toEqual(['a', 'a2'])
    expect(folderPath(folders, null)).toEqual([])
  })
})

describe('folderOptions', () => {
  it('lists top level then folders in tree order', () => {
    expect(folderOptions(folders, 'Top').map((o) => [o.id, o.depth])).toEqual([[null, 0], ['a', 1], ['a1', 2], ['a2', 2], ['b', 1], ['c', 1]])
  })
  it('disables the moved folder and its subtree', () => {
    const dis = folderOptions(folders, 'Top', 'a').filter((o) => o.disabled).map((o) => o.id)
    expect(dis).toEqual(['a', 'a1', 'a2'])
  })
})

describe('planFolderDrop', () => {
  it('reorders among siblings', () => {
    const plan = planFolderDrop(folders, 'c', 'a', 'before')!
    expect(plan.sort((x, y) => x.order - y.order).map((u) => u.id)).toEqual(['c', 'a', 'b'])
    expect(plan.every((u) => u.parentId === null)).toBe(true)
  })
  it('after the last sibling, and a no-op drop returns nothing to change', () => {
    expect(planFolderDrop(folders, 'a', 'c', 'after')!.map((u) => [u.id, u.order]).sort()).toEqual([['a', 2], ['b', 0], ['c', 1]])
    expect(planFolderDrop(folders, 'a', 'b', 'before')).toEqual([])
  })
  it('moves inside another folder, appended', () => {
    expect(planFolderDrop(folders, 'c', 'a', 'inside')).toEqual([{ id: 'c', parentId: 'a', order: 2 }])
  })
  it('refuses a folder onto itself or into its own subtree', () => {
    expect(planFolderDrop(folders, 'a', 'a', 'inside')).toBeNull()
    expect(planFolderDrop(folders, 'a', 'a1', 'inside')).toBeNull()
    expect(planFolderDrop(folders, 'a', 'a2', 'before')).toBeNull()
  })
  it('picks the zone by position', () => {
    expect([dropZone(2, 30), dropZone(15, 30), dropZone(28, 30)]).toEqual(['before', 'inside', 'after'])
  })
})

describe('thumbnail', () => {
  it('scales everything into the frame', () => {
    const t = thumbnail(sampleBoard, 200, 120)
    expect(t.boxes.length).toBe(2)
    expect(t.dots.length).toBe(3)
    for (const b of t.boxes) {
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.x + b.w).toBeLessThanOrEqual(200.001)
      expect(b.y + b.h).toBeLessThanOrEqual(120.001)
    }
  })
  it('handles an empty board', () => {
    expect(thumbnail({ clusters: [], nodes: [], edges: [] }).boxes).toEqual([])
  })
})

describe('needsSnapshot', () => {
  it('skips the board fetch when the server provides a thumbnail', () => {
    expect(needsSnapshot('https://x/t.png', null)).toBe(false)
  })
  it('fetches when there is no url, or that url failed to load', () => {
    expect(needsSnapshot(undefined, null)).toBe(true)
    expect(needsSnapshot('https://x/t.png', 'https://x/t.png')).toBe(true)
  })
  it('tries a new url after an old one failed', () => {
    expect(needsSnapshot('https://x/new.png', 'https://x/old.png')).toBe(false)
  })
})

describe('labels', () => {
  it('makes initials', () => {
    expect(initials('Ana Lopez')).toBe('AL')
    expect(initials('ana')).toBe('A')
    expect(initials('')).toBe('?')
  })
  it('buckets relative time', () => {
    const now = Date.parse('2026-12-02T12:00:00Z')
    const ago = (s: number) => relativeTime(new Date(now - s * 1000).toISOString(), now)
    expect(ago(10).unit).toBe('now')
    expect(ago(300)).toEqual({ unit: 'minute', count: 5 })
    expect(ago(7200)).toEqual({ unit: 'hour', count: 2 })
    expect(ago(86400 * 3)).toEqual({ unit: 'day', count: 3 })
    expect(ago(86400 * 90).unit).toBe('date')
  })
})

describe('formatCalendarDay', () => {
  it.each(['UTC', 'Asia/Jakarta', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])('shows the stored day itself in %s', (tz) => {
    vi.stubEnv('TZ', tz)
    expect(formatCalendarDay('2026-12-10', 'en-US')).toBe('Dec 10, 2026')
    vi.unstubAllEnvs()
  })
  it('passes through anything that is not a day', () => {
    expect(formatCalendarDay('soon')).toBe('soon')
  })
})

const proj = (id: string, extra: Partial<Project> = {}): Project => ({
  id, workspaceId: 'w', folderId: null, name: id, type: 'study', pinned: false, progress: 0, members: [], role: 'owner', updatedAt: '2026-12-01T00:00:00.000Z', ...extra,
})

describe('pinned and recent', () => {
  const ps = [proj('a', { updatedAt: '2026-12-01T10:00:00Z' }), proj('b', { pinned: true, updatedAt: '2026-11-01T10:00:00Z' }), proj('c', { updatedAt: '2026-12-02T10:00:00Z' }), proj('d', { pinned: true, updatedAt: '2026-12-02T09:00:00Z' })]
  it('pinned newest first', () => expect(pinnedProjects(ps).map((p) => p.id)).toEqual(['d', 'b']))
  it('recent skips excluded and respects the limit', () => {
    expect(recentProjects(ps, 2).map((p) => p.id)).toEqual(['c', 'd'])
    expect(recentProjects(ps, 5, pinnedProjects(ps)).map((p) => p.id)).toEqual(['c', 'a'])
  })
})

describe('upcomingDates', () => {
  const now = new Date(2026, 11, 2, 15, 30).getTime() // 2 Dec 2026, afternoon, local time
  const ids = (list: ReturnType<typeof upcomingDates>) => list.map((u) => `${u.project.id}:${u.kind}:${u.days}`)

  it('counts calendar days and puts upcoming first, then overdue deadlines nearest-first', () => {
    const list = upcomingDates([
      proj('far', { examDate: '2027-03-01' }),
      proj('soon', { examDate: '2026-12-05' }),
      proj('today', { type: 'project', deadline: '2026-12-02' }),
      proj('late', { type: 'project', deadline: '2026-12-01' }),
      proj('later', { type: 'project', deadline: '2026-11-28' }),
      proj('none'),
    ], now)
    expect(ids(list)).toEqual(['today:deadline:0', 'soon:exam:3', 'late:deadline:-1', 'later:deadline:-4'])
  })
  it('never shows a finished exam, and last semester cannot push next week out of the first five rows', () => {
    const old = ['2026-05-10', '2026-05-20', '2026-06-01', '2026-06-15', '2026-06-20'].map((d, i) => proj(`old${i}`, { examDate: d }))
    const list = upcomingDates([...old, proj('NEXT-WEEK', { examDate: '2026-12-09' })], now)
    expect(ids(list)).toEqual(['NEXT-WEEK:exam:7'])
    expect(ids(list.slice(0, 5))).toContain('NEXT-WEEK:exam:7')
  })
  it('yesterday\'s exam is gone, but a deadline missed within a week still shows', () => {
    expect(upcomingDates([proj('e', { examDate: '2026-12-01' })], now)).toEqual([])
    expect(ids(upcomingDates([proj('d', { type: 'project', deadline: '2026-11-25' })], now))).toEqual(['d:deadline:-7'])
    expect(upcomingDates([proj('d', { type: 'project', deadline: '2026-11-24' })], now)).toEqual([])
  })
  it('ignores bad dates and reads older timestamp data by its day', () => {
    expect(upcomingDates([proj('x', { examDate: 'nope' })], now)).toEqual([])
    expect(upcomingDates([proj('y', { examDate: '2026-12-05T00:00:00.000Z' })], now)[0].days).toBe(3)
  })
  // The same calendar day must mean the same number of days everywhere, in any time zone.
  it.each(['UTC', 'Asia/Jakarta', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])('is the same in %s', (tz) => {
    vi.stubEnv('TZ', tz)
    const localNow = new Date(2026, 11, 8, 12).getTime() // 8 Dec, noon where the user is
    expect(upcomingDates([proj('e', { examDate: '2026-12-10' })], localNow)[0].days).toBe(2)
    expect(upcomingDates([proj('e', { examDate: '2026-12-08' })], new Date(2026, 11, 8, 23, 59).getTime())[0].days).toBe(0)
    vi.unstubAllEnvs()
  })
})
