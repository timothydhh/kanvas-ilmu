/**
 * Workspaces, folders, and projects (Track B, B0.6). Same rules as Track A's mock (#24) so the
 * dashboard behaves identically on the real server:
 * - folders belong to a workspace; organizing them needs the workspace editor role;
 * - archiving or trashing a folder cascades to its sub-folders and their projects, and restore
 *   undoes exactly that set (items archived or trashed separately stay that way);
 * - archive / trash / restore a project is owner-only; other project details need the editor role;
 * - non-members get `not_found`, so ids don't leak;
 * - `pinned` and `progress` are per caller.
 * The server connects as the database owner, so every function checks the caller's role itself.
 */
import type { Folder, MemberPreview, Project, ProjectQuery, ProjectType, Role, Workspace } from '../../../src/shared/api'
import { isDbError, type Sql } from '../db/sql'
import { HttpError } from '../errors'

const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export type Include = NonNullable<ProjectQuery['include']>

const iso = (v: unknown): string | undefined => (v == null ? undefined : new Date(v as string).toISOString())
const notFound = (what: string) => new HttpError('not_found', `${what} not found`)
const atLeast = (role: Role | null | undefined, min: Role) => !!role && RANK[role] >= RANK[min]

function checkId(id: unknown, what: string): string {
  if (typeof id !== 'string' || !UUID.test(id)) throw notFound(what)
  return id
}

/** SQL filter for `include`: active = neither flag; archived = archived but not trashed; trashed = trashed. */
const lifecycle = (alias: string, include: Include = 'active') =>
  include === 'trashed' ? `${alias}.trashed_at is not null` : include === 'archived' ? `${alias}.archived_at is not null and ${alias}.trashed_at is null` : `${alias}.archived_at is null and ${alias}.trashed_at is null`

// ---------------------------------------------------------------- roles

async function workspaceRole(sql: Sql, workspaceId: string, userId: string): Promise<Role | null> {
  const { rows } = await sql.query<{ role: Role }>(`select role from workspace_members where workspace_id = $1 and user_id = $2`, [workspaceId, userId])
  return rows[0]?.role ?? null
}

async function projectRole(sql: Sql, projectId: string, userId: string): Promise<Role | null> {
  const { rows } = await sql.query<{ role: Role }>(`select role from project_members where project_id = $1 and user_id = $2`, [projectId, userId])
  return rows[0]?.role ?? null
}

/** Throws not_found for non-members (or missing workspaces), forbidden below `min`. */
async function requireWorkspace(sql: Sql, workspaceId: unknown, userId: string, min: Role): Promise<string> {
  const id = checkId(workspaceId, 'workspace')
  const role = await workspaceRole(sql, id, userId)
  if (!role) throw notFound('workspace')
  if (!atLeast(role, min)) throw new HttpError('forbidden', `this needs the ${min} role in this workspace`)
  return id
}

async function requireProject(sql: Sql, projectId: unknown, userId: string, min: Role): Promise<{ id: string; role: Role }> {
  const id = checkId(projectId, 'project')
  const role = await projectRole(sql, id, userId)
  if (!role) throw notFound('project')
  if (!atLeast(role, min)) throw new HttpError('forbidden', `this needs the ${min} role`)
  return { id, role }
}

/** A folder and the caller's role in its workspace. */
async function requireFolder(sql: Sql, folderId: unknown, userId: string, min: Role): Promise<{ id: string; workspaceId: string }> {
  const id = checkId(folderId, 'folder')
  const { rows } = await sql.query<{ workspace_id: string }>(`select workspace_id from folders where id = $1`, [id])
  if (!rows[0]) throw notFound('folder')
  await requireWorkspace(sql, rows[0].workspace_id, userId, min).catch((e) => {
    throw e instanceof HttpError && e.code === 'not_found' ? notFound('folder') : e
  })
  return { id, workspaceId: rows[0].workspace_id }
}

// ---------------------------------------------------------------- workspaces

/** Workspaces you're a member of, plus other people's that hold a project shared with you (highest role). */
export async function listWorkspaces(sql: Sql, userId: string): Promise<Workspace[]> {
  const { rows } = await sql.query<{ id: string; name: string; role: Role }>(
    `select w.id, w.name, wm.role from workspaces w join workspace_members wm on wm.workspace_id = w.id and wm.user_id = $1
     union all
     select w.id, w.name, (array_agg(pm.role order by public.role_rank(pm.role) desc))[1]
       from workspaces w join projects p on p.workspace_id = w.id join project_members pm on pm.project_id = p.id and pm.user_id = $1
      where not exists (select 1 from workspace_members x where x.workspace_id = w.id and x.user_id = $1)
      group by w.id, w.name
     order by 2`,
    [userId],
  )
  return rows
}

// ---------------------------------------------------------------- folders

type FolderRow = { id: string; workspace_id: string; parent_id: string | null; name: string; sort_order: number; archived_at: unknown; trashed_at: unknown }

const toFolder = (r: FolderRow): Folder => ({
  id: r.id,
  workspaceId: r.workspace_id,
  parentId: r.parent_id,
  name: r.name,
  order: Number(r.sort_order),
  ...(r.archived_at ? { archivedAt: iso(r.archived_at) } : {}),
  ...(r.trashed_at ? { trashedAt: iso(r.trashed_at) } : {}),
})

const FOLDER_COLS = 'id, workspace_id, parent_id, name, sort_order, archived_at, trashed_at'

/** Members of a workspace see its folders; anyone else gets [] for a workspace they only see through a shared project. */
export async function listFolders(sql: Sql, userId: string, workspaceId: unknown, include: Include = 'active'): Promise<Folder[]> {
  const id = checkId(workspaceId, 'workspace')
  if (!(await workspaceRole(sql, id, userId))) {
    const visible = await listWorkspaces(sql, userId)
    if (visible.some((w) => w.id === id)) return []
    throw notFound('workspace')
  }
  const { rows } = await sql.query<FolderRow>(`select ${FOLDER_COLS} from folders f where workspace_id = $1 and ${lifecycle('f', include)} order by sort_order, name`, [id])
  return rows.map(toFolder)
}

export async function createFolder(sql: Sql, userId: string, input: { workspaceId: string; parentId: string | null; name: string }): Promise<Folder> {
  const workspaceId = await requireWorkspace(sql, input.workspaceId, userId, 'editor')
  if (input.parentId !== null) await assertFolderIn(sql, input.parentId, workspaceId)
  const { rows } = await sql.query<FolderRow>(
    `insert into folders (workspace_id, parent_id, name, sort_order)
     values ($1, $2, $3, coalesce((select max(sort_order) + 1 from folders where workspace_id = $1 and parent_id is not distinct from $2), 0))
     returning ${FOLDER_COLS}`,
    [workspaceId, input.parentId, input.name],
  )
  return toFolder(rows[0])
}

async function assertFolderIn(sql: Sql, folderId: unknown, workspaceId: string) {
  const id = checkId(folderId, 'folder')
  const { rows } = await sql.query(`select 1 from folders where id = $1 and workspace_id = $2`, [id, workspaceId])
  if (!rows[0]) throw notFound('folder')
}

export async function updateFolder(sql: Sql, userId: string, folderId: unknown, patch: { name?: string; parentId?: string | null; order?: number }): Promise<Folder> {
  const f = await requireFolder(sql, folderId, userId, 'editor')
  if (patch.parentId !== undefined && patch.parentId !== null) {
    await assertFolderIn(sql, patch.parentId, f.workspaceId)
    const { rows } = await sql.query(
      `with recursive sub as (select id from folders where id = $1 union select c.id from folders c join sub on c.parent_id = sub.id)
       select 1 from sub where id = $2`,
      [f.id, patch.parentId],
    )
    if (rows[0]) throw new HttpError('invalid_input', "a folder can't move into itself")
  }
  // The check above gives a friendly error; the folders_no_cycle trigger is what makes it hold
  // when two moves race (A into B while B moves into A).
  const { rows } = await sql
    .query<FolderRow>(
      `update folders set
         name = coalesce($2, name),
         parent_id = case when $3::boolean then $4::uuid else parent_id end,
         sort_order = coalesce($5, sort_order)
       where id = $1 returning ${FOLDER_COLS}`,
      [f.id, patch.name ?? null, patch.parentId !== undefined, patch.parentId ?? null, patch.order ?? null],
    )
    .catch((e) => {
      if (isDbError(e) && /folder_cycle/.test(e.message)) throw new HttpError('invalid_input', "a folder can't move into itself")
      throw e
    })
  return toFolder(rows[0])
}

/**
 * Archive, trash and restore are owner-only for projects, so a folder cascade may only touch
 * projects the caller owns. If the subtree holds anyone else's project, the whole action is
 * refused rather than half-applied (review on #53).
 */
async function assertOwnsSubtreeProjects(sql: Sql, folderId: string, userId: string) {
  const { rows } = await sql.query<{ n: number }>(
    `with recursive sub as (select id from folders where id = $1 union select c.id from folders c join sub on c.parent_id = sub.id)
     select count(*)::int as n from projects p
      where p.folder_id in (select id from sub)
        and not exists (select 1 from project_members pm where pm.project_id = p.id and pm.user_id = $2 and pm.role = 'owner')`,
    [folderId, userId],
  )
  if (rows[0].n > 0) {
    throw new HttpError('forbidden', `this folder holds ${rows[0].n} project(s) you don't own; only their owners can archive, trash, or restore them`)
  }
}

/** Archive or trash a folder with its sub-folders and their projects, all with one timestamp (so restore can undo exactly that set). */
export async function setFolderLifecycle(sql: Sql, userId: string, folderId: unknown, key: 'archived_at' | 'trashed_at'): Promise<void> {
  const f = await requireFolder(sql, folderId, userId, 'editor')
  await assertOwnsSubtreeProjects(sql, f.id, userId)
  await sql.query(
    `with recursive sub as (select id from folders where id = $1 union select c.id from folders c join sub on c.parent_id = sub.id),
          stamp as (select now() as t),
          fs as (update folders set ${key} = (select t from stamp) where id in (select id from sub) and ${key} is null returning 1)
     update projects set ${key} = (select t from stamp) where folder_id in (select id from sub) and ${key} is null`,
    [f.id],
  )
}

export async function restoreFolder(sql: Sql, userId: string, folderId: unknown): Promise<void> {
  const f = await requireFolder(sql, folderId, userId, 'editor')
  await assertOwnsSubtreeProjects(sql, f.id, userId)
  await sql.query(
    `with recursive root as (select coalesce(trashed_at, archived_at) as t from folders where id = $1),
          sub as (select id from folders where id = $1 union select c.id from folders c join sub on c.parent_id = sub.id),
          fs as (update folders set
                   trashed_at = case when trashed_at = (select t from root) then null else trashed_at end,
                   archived_at = case when archived_at = (select t from root) then null else archived_at end
                 where id in (select id from sub) returning 1)
     update projects set
       trashed_at = case when trashed_at = (select t from root) then null else trashed_at end,
       archived_at = case when archived_at = (select t from root) then null else archived_at end
     where folder_id in (select id from sub)`,
    [f.id],
  )
}

// ---------------------------------------------------------------- projects

type ProjectRow = {
  id: string; workspace_id: string; folder_id: string | null; name: string; type: ProjectType
  exam_date: string | null; deadline: string | null; thumbnail_path: string | null
  updated_at: unknown; archived_at: unknown; trashed_at: unknown
  role: Role; pinned: boolean; total: number; done: number; members: MemberPreview[] | null
}

/**
 * One query for everything a project card needs, for the caller:
 * role, pinned, progress (study: concepts marked mastered; project: tasks and milestones done), members.
 */
const PROJECT_SELECT = `
  select p.id, p.workspace_id, p.folder_id, p.name, p.type, p.exam_date::text as exam_date, p.deadline::text as deadline,
         p.thumbnail_path, p.archived_at, p.trashed_at, me.role,
         -- Board edits count as edits to the project ("Edited X ago", Recent), like the mock.
         greatest(p.updated_at, (select max(b.updated_at) from boards b where b.project_id = p.id)) as updated_at,
         exists (select 1 from project_pins pp where pp.project_id = p.id and pp.user_id = $1) as pinned,
         coalesce(stats.total, 0)::int as total, coalesce(stats.done, 0)::int as done,
         (select json_agg(json_build_object('userId', pr.id, 'name', pr.name, 'avatarUrl', pr.avatar_url) order by pm.created_at)
            from project_members pm join profiles pr on pr.id = pm.user_id where pm.project_id = p.id) as members
    from projects p
    join project_members me on me.project_id = p.id and me.user_id = $1
    left join lateral (
      select count(*) filter (where (p.type = 'study' and n->>'kind' = 'concept') or (p.type = 'project' and n->>'kind' in ('task', 'milestone'))) as total,
             count(*) filter (where (p.type = 'study' and n->>'kind' = 'concept' and unp.status = 'mastered')
                                 or (p.type = 'project' and n->>'kind' in ('task', 'milestone') and n->'fields'->>'taskStatus' = 'done')) as done
        from boards b
        cross join lateral jsonb_array_elements(b.snapshot->'nodes') n
        left join user_node_progress unp on unp.board_id = b.id and unp.user_id = $1 and unp.node_id = n->>'id'
       where b.project_id = p.id
    ) stats on true`

const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  workspaceId: r.workspace_id,
  folderId: r.folder_id,
  name: r.name,
  type: r.type,
  ...(r.exam_date ? { examDate: r.exam_date } : {}),
  ...(r.deadline ? { deadline: r.deadline } : {}),
  pinned: r.pinned,
  progress: r.total ? r.done / r.total : 0,
  members: (r.members ?? []).map((m) => ({ userId: m.userId, name: m.name, ...(m.avatarUrl ? { avatarUrl: m.avatarUrl } : {}) })),
  role: r.role,
  updatedAt: iso(r.updated_at)!,
  ...(r.archived_at ? { archivedAt: iso(r.archived_at) } : {}),
  ...(r.trashed_at ? { trashedAt: iso(r.trashed_at) } : {}),
})

/** Turns a stored `thumbnail_path` into C-2 `thumbnailUrl` (a signed URL), or undefined (B1.7). */
export type SignThumbnail = (projectId: string, path: string | null) => Promise<string | undefined>
const noThumbnail: SignThumbnail = async () => undefined

async function withThumbnail(r: ProjectRow, sign: SignThumbnail): Promise<Project> {
  const thumbnailUrl = await sign(r.id, r.thumbnail_path)
  return { ...toProject(r), ...(thumbnailUrl ? { thumbnailUrl } : {}) }
}

/** Projects in a workspace that the caller is a member of. */
export async function listProjects(sql: Sql, userId: string, workspaceId: unknown, q: ProjectQuery = {}, sign: SignThumbnail = noThumbnail): Promise<Project[]> {
  const id = checkId(workspaceId, 'workspace')
  const params: unknown[] = [userId, id]
  let where = `p.workspace_id = $2 and ${lifecycle('p', q.include)}`
  if (q.folderId !== undefined) {
    params.push(q.folderId)
    where += ` and p.folder_id is not distinct from $${params.length}::uuid`
  }
  if (q.pinned !== undefined) {
    // In SQL, before the limit (filtering after it could drop pinned projects).
    params.push(q.pinned)
    where += ` and exists (select 1 from project_pins pp where pp.project_id = p.id and pp.user_id = $1) = $${params.length}::boolean`
  }
  const limit = q.limit !== undefined ? ` limit ${Math.max(0, Math.floor(q.limit))}` : ''
  const { rows } = await sql.query<ProjectRow>(`${PROJECT_SELECT} where ${where} order by updated_at desc${limit}`, params)
  return Promise.all(rows.map((r) => withThumbnail(r, sign)))
}

export async function getProject(sql: Sql, userId: string, projectId: unknown, sign: SignThumbnail = noThumbnail): Promise<Project> {
  const { id } = await requireProject(sql, projectId, userId, 'viewer')
  const { rows } = await sql.query<ProjectRow>(`${PROJECT_SELECT} where p.id = $2`, [userId, id])
  return withThumbnail(rows[0], sign)
}

/** Creates the project (you become its owner) and its first board, "Main", in one statement. */
export async function createProject(
  sql: Sql,
  userId: string,
  input: { workspaceId: string; folderId: string | null; name: string; type: ProjectType; examDate?: string; deadline?: string },
): Promise<Project> {
  const workspaceId = await requireWorkspace(sql, input.workspaceId, userId, 'editor')
  if (input.folderId !== null) await assertFolderIn(sql, input.folderId, workspaceId)
  const { rows } = await sql.query<{ id: string }>(
    `with p as (insert into projects (workspace_id, folder_id, name, type, exam_date, deadline, created_by)
                values ($1, $2, $3, $4, $5::date, $6::date, $7) returning id),
          b as (insert into boards (project_id, name) select id, 'Main' from p)
     select id from p`,
    [workspaceId, input.folderId, input.name, input.type, input.examDate ?? null, input.deadline ?? null, userId],
  )
  return getProject(sql, userId, rows[0].id)
}

/** Editors change details; pinning is personal, so any member can pin. */
export async function updateProject(
  sql: Sql,
  userId: string,
  projectId: unknown,
  patch: { name?: string; folderId?: string | null; examDate?: string | null; deadline?: string | null; pinned?: boolean },
  sign: SignThumbnail = noThumbnail,
): Promise<Project> {
  const details = patch.name !== undefined || patch.folderId !== undefined || patch.examDate !== undefined || patch.deadline !== undefined
  const { id } = await requireProject(sql, projectId, userId, details ? 'editor' : 'viewer')
  if (patch.folderId !== undefined && patch.folderId !== null) {
    const { rows } = await sql.query<{ workspace_id: string }>(`select workspace_id from projects where id = $1`, [id])
    await assertFolderIn(sql, patch.folderId, rows[0].workspace_id)
  }
  if (details) {
    await sql.query(
      `update projects set
         name = coalesce($2, name),
         folder_id = case when $3::boolean then $4::uuid else folder_id end,
         exam_date = case when $5::boolean then $6::date else exam_date end,
         deadline = case when $7::boolean then $8::date else deadline end
       where id = $1`,
      [id, patch.name ?? null, patch.folderId !== undefined, patch.folderId ?? null, patch.examDate !== undefined, patch.examDate ?? null, patch.deadline !== undefined, patch.deadline ?? null],
    )
  }
  if (patch.pinned === true) await sql.query(`insert into project_pins (user_id, project_id) values ($1, $2) on conflict do nothing`, [userId, id])
  if (patch.pinned === false) await sql.query(`delete from project_pins where user_id = $1 and project_id = $2`, [userId, id])
  return getProject(sql, userId, id, sign)
}

/** Owner-only, like the mock and the RLS trigger in #12. Restore clears both flags. */
export async function setProjectLifecycle(sql: Sql, userId: string, projectId: unknown, action: 'archive' | 'trash' | 'restore'): Promise<void> {
  const { id } = await requireProject(sql, projectId, userId, 'owner')
  const set =
    action === 'archive' ? 'archived_at = coalesce(archived_at, now())' : action === 'trash' ? 'trashed_at = coalesce(trashed_at, now())' : 'archived_at = null, trashed_at = null'
  await sql.query(`update projects set ${set} where id = $1`, [id])
}
