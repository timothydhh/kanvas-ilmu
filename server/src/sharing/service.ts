/**
 * Sharing (Track B, B0.7): members, invites, roles, leaving. Same rules as the schema (#12)
 * and Track A's mock (#24):
 * - everyone in a project sees its members; only the owner invites, changes roles, or removes others;
 * - anyone but the owner can leave; the owner's row is never changed or removed;
 * - pending email invites show up as members with `pending: true` and `userId: "invite_<id>"`;
 * - accepting goes through the database functions `accept_invite` / `claim_email_invites`,
 *   which check the verified sign-in email.
 */
import { randomBytes } from 'node:crypto'
import type { InviteLink, Member, Role } from '../../../src/shared/api'
import type { Sql } from '../db/sql'
import { isDbError } from '../db/sql'
import { HttpError } from '../errors'
import { getProject } from '../projects/service'

const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PENDING = /^invite_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
/** Invite links stay valid for 7 days, like the mock. */
const LINK_DAYS = 7

export type AssignableRole = Exclude<Role, 'owner'>

const notFound = (what: string) => new HttpError('not_found', `${what} not found`)

async function requireProject(sql: Sql, projectId: unknown, userId: string, min: Role): Promise<{ id: string; role: Role }> {
  if (typeof projectId !== 'string' || !UUID.test(projectId)) throw notFound('project')
  const { rows } = await sql.query<{ role: Role }>(`select role from project_members where project_id = $1 and user_id = $2`, [projectId, userId])
  const role = rows[0]?.role
  if (!role) throw notFound('project')
  if (RANK[role] < RANK[min]) throw new HttpError('forbidden', min === 'owner' ? 'only the owner can manage sharing' : `this needs the ${min} role`)
  return { id: projectId, role }
}

/**
 * Wrap `call` so `auth.uid()` = $1 (the user id) for that one statement only (`set_config(..., true)` is
 * transaction-local, and a single statement is its own transaction). Lets the server call the
 * SECURITY DEFINER functions from #12 on the user's behalf over a pooled owner connection.
 */
function asUser(call: string): string {
  return `with who as (select set_config('request.jwt.claim.sub', $1, true)) select ${call} from who`
}

export async function listMembers(sql: Sql, userId: string, projectId: unknown): Promise<Member[]> {
  const { id } = await requireProject(sql, projectId, userId, 'viewer')
  const members = await sql.query<{ user_id: string; email: string; name: string; avatar_url: string | null; role: Role }>(
    `select pm.user_id, pr.email, pr.name, pr.avatar_url, pm.role
       from project_members pm join profiles pr on pr.id = pm.user_id
      where pm.project_id = $1 order by public.role_rank(pm.role) desc, pm.created_at`,
    [id],
  )
  const pending = await sql.query<{ id: string; email: string; role: Role }>(
    `select id, email, role from invites
      where project_id = $1 and email is not null and accepted_at is null and (expires_at is null or expires_at > now())
      order by created_at`,
    [id],
  )
  return [
    ...members.rows.map((m) => ({ userId: m.user_id, email: m.email, name: m.name, ...(m.avatar_url ? { avatarUrl: m.avatar_url } : {}), role: m.role, pending: false })),
    ...pending.rows.map((p) => ({ userId: `invite_${p.id}`, email: p.email, name: p.email.split('@')[0], role: p.role, pending: true })),
  ]
}

/** A random token for a link; only its hash is stored (see `invite_token_hash` in #12). */
const newToken = () => randomBytes(24).toString('base64url')

export async function invite(sql: Sql, userId: string, projectId: unknown, email: string, role: AssignableRole): Promise<Member> {
  const { id } = await requireProject(sql, projectId, userId, 'owner')
  const clean = email.trim().toLowerCase()
  const taken = await sql.query(`select 1 from project_members pm join profiles pr on pr.id = pm.user_id where pm.project_id = $1 and lower(pr.email) = $2`, [id, clean])
  if (taken.rows.length) throw new HttpError('conflict', 'already invited or a member', undefined, undefined, false)
  // An expired pending invite no longer counts. The unique index covers the rest, even under concurrency.
  await sql.query(`delete from invites where project_id = $1 and lower(email) = $2 and accepted_at is null and expires_at <= now()`, [id, clean])
  // Email invites also get a token, so the invitation email can carry a link.
  const { rows } = await sql.query<{ id: string }>(
    `insert into invites (project_id, email, role, token_hash, created_by) values ($1, $2, $3, public.invite_token_hash($4), $5)
     on conflict (project_id, lower(email)) where email is not null and accepted_at is null do nothing
     returning id`,
    [id, clean, role, newToken(), userId],
  )
  if (!rows[0]) throw new HttpError('conflict', 'already invited or a member', undefined, undefined, false)
  return { userId: `invite_${rows[0].id}`, email: clean, name: clean.split('@')[0], role, pending: true }
}

export async function createInviteLink(sql: Sql, userId: string, projectId: unknown, role: AssignableRole, appOrigin: string): Promise<InviteLink> {
  const { id } = await requireProject(sql, projectId, userId, 'owner')
  const token = newToken()
  const { rows } = await sql.query<{ expires_at: Date | string }>(
    `insert into invites (project_id, role, token_hash, created_by, expires_at)
     values ($1, $2, public.invite_token_hash($3), $4, now() + make_interval(days => $5)) returning expires_at`,
    [id, role, token, userId, LINK_DAYS],
  )
  return { url: `${appOrigin.replace(/\/+$/, '')}/invite/${token}`, role, expiresAt: new Date(rows[0].expires_at).toISOString() }
}

/** Accept by the raw token from the link. Wrong or expired token → not_found; an email invite for someone else → forbidden. */
export async function acceptInvite(sql: Sql, userId: string, token: string) {
  let projectId: string
  try {
    const { rows } = await sql.query<{ p: string }>(asUser('public.accept_invite($2) as p'), [userId, token])
    projectId = rows[0].p
  } catch (e) {
    if (isDbError(e) && /invite_invalid/.test(e.message)) throw new HttpError('not_found', 'this invite link is invalid or expired')
    if (isDbError(e) && /invite_wrong_user/.test(e.message)) throw new HttpError('forbidden', 'this invite was sent to a different email address')
    throw e
  }
  return getProject(sql, userId, projectId)
}

/** Called once after sign-in: joins every project with a pending email invite for the verified address. */
export async function claimEmailInvites(sql: Sql, userId: string): Promise<string[]> {
  const { rows } = await sql.query<{ p: string }>(asUser('public.claim_email_invites() as p'), [userId])
  return rows.map((r) => r.p)
}

export async function updateRole(sql: Sql, userId: string, projectId: unknown, memberId: string, role: AssignableRole): Promise<Member> {
  const { id } = await requireProject(sql, projectId, userId, 'owner')
  const pending = PENDING.exec(memberId)
  if (pending) {
    const { rows } = await sql.query(`update invites set role = $3 where id = $1 and project_id = $2 and accepted_at is null returning id`, [pending[1], id, role])
    if (!rows[0]) throw notFound('member')
  } else {
    if (!UUID.test(memberId)) throw notFound('member')
    const { rows } = await sql.query<{ role: Role }>(`select role from project_members where project_id = $1 and user_id = $2`, [id, memberId])
    if (!rows[0]) throw notFound('member')
    if (rows[0].role === 'owner') throw new HttpError('invalid_input', "the owner's role can't be changed")
    await sql.query(`update project_members set role = $3 where project_id = $1 and user_id = $2`, [id, memberId, role])
    // A demotion must stick: open links could otherwise be reused. The owner makes a new link if needed.
    if (RANK[role] < RANK[rows[0].role]) await revokeOpenLinks(sql, id)
  }
  const member = (await listMembers(sql, userId, id)).find((m) => m.userId === memberId)
  if (!member) throw notFound('member')
  return member
}

/** The owner removes anyone else (or cancels a pending invite); any other member can remove themselves (leave). */
export async function removeMember(sql: Sql, userId: string, projectId: unknown, memberId: string): Promise<void> {
  const { id, role } = await requireProject(sql, projectId, userId, 'viewer')
  const pending = PENDING.exec(memberId)
  if (pending) {
    if (role !== 'owner') throw new HttpError('forbidden', 'only the owner can cancel invites')
    const { rows } = await sql.query(`delete from invites where id = $1 and project_id = $2 and accepted_at is null returning id`, [pending[1], id])
    if (!rows[0]) throw notFound('member')
    return
  }
  if (!UUID.test(memberId)) throw notFound('member')
  const { rows } = await sql.query<{ role: Role }>(`select role from project_members where project_id = $1 and user_id = $2`, [id, memberId])
  if (!rows[0]) throw notFound('member')
  if (rows[0].role === 'owner') throw new HttpError('invalid_input', "the owner can't be removed")
  if (memberId !== userId && role !== 'owner') throw new HttpError('forbidden', 'only the owner can remove other members')
  await sql.query(`delete from project_members where project_id = $1 and user_id = $2`, [id, memberId])
  if (memberId !== userId) {
    // A removal must stick: drop open links and any pending email invite for that person.
    await revokeOpenLinks(sql, id)
    await sql.query(
      `delete from invites where project_id = $1 and accepted_at is null and lower(email) = (select lower(email) from auth.users where id = $2)`,
      [id, memberId],
    )
  }
}

/** Delete a project's open link invites (email is null), so a removed or demoted member can't reuse one. */
async function revokeOpenLinks(sql: Sql, projectId: string) {
  await sql.query(`delete from invites where project_id = $1 and email is null and accepted_at is null`, [projectId])
}
