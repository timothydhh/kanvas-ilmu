import type { Profile, ProfilePatch } from '../../../src/shared/api'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)

interface Row {
  id: string
  name: string
  nickname: string | null
  avatar_url: string | null
  role: Profile['role'] | null
  institution: string | null
  company: string | null
}

const COLS = 'id, name, nickname, avatar_url, role, institution, company'

export function toProfile(r: Row): Profile {
  const p: Profile = { userId: r.id, displayName: r.name }
  if (r.nickname) p.nickname = r.nickname
  if (r.avatar_url) p.avatarUrl = r.avatar_url
  if (r.role) p.role = r.role
  if (r.institution) p.institution = r.institution
  if (r.company) p.company = r.company
  return p
}

/** Your profile, or someone's you share a project with (the same rule as the profiles RLS policy). */
export async function getProfile(sql: Sql, me: string, userId: string): Promise<Profile> {
  if (!isUuid(userId)) throw new HttpError('not_found', 'profile not found')
  const { rows } = await sql.query<Row>(
    `select ${COLS} from profiles p
      where p.id = $2
        and ($1::uuid = $2::uuid or exists (
          select 1 from project_members a join project_members b on a.project_id = b.project_id
           where a.user_id = $1 and b.user_id = $2))`,
    [me, userId],
  )
  if (!rows[0]) throw new HttpError('not_found', 'profile not found')
  return toProfile(rows[0])
}

const FIELDS: Record<keyof ProfilePatch, string> = {
  displayName: 'name',
  nickname: 'nickname',
  role: 'role',
  institution: 'institution',
  company: 'company',
}

export async function updateProfile(sql: Sql, me: string, patch: ProfilePatch): Promise<Profile> {
  const sets: string[] = []
  const params: unknown[] = [me]
  for (const [key, col] of Object.entries(FIELDS) as [keyof ProfilePatch, string][]) {
    if (patch[key] === undefined) continue
    params.push(patch[key])
    sets.push(`${col} = $${params.length}`)
  }
  if (sets.length === 0) return getProfile(sql, me, me)
  const { rows } = await sql.query<Row>(`update profiles set ${sets.join(', ')} where id = $1 returning ${COLS}`, params)
  if (!rows[0]) throw new HttpError('not_found', 'profile not found')
  return toProfile(rows[0])
}

export async function setAvatar(sql: Sql, me: string, url: string): Promise<Profile> {
  const { rows } = await sql.query<Row>(`update profiles set avatar_url = $2 where id = $1 returning ${COLS}`, [me, url])
  if (!rows[0]) throw new HttpError('not_found', 'profile not found')
  return toProfile(rows[0])
}
