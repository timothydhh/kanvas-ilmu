-- Kanvas Ilmu: initial schema (Track B, B0.3).
--
-- Plain Postgres plus Supabase's `auth` schema (auth.users, auth.uid()) and its
-- roles (anon, authenticated, service_role). Every table has row-level security.
--
-- Access model:
--   * A project is shared through project_members (owner > editor > commenter > viewer).
--   * Board content changes only through append_op_batch(), which also writes the op log.
--   * Mastery is private: user_node_progress rows are visible to their owner only.
--   * ai_jobs and provider_connections are written by the server (service_role) only.

-- ---------------------------------------------------------------- roles

create or replace function public.role_rank(r text)
returns int
language sql
immutable
as $$
  select case r when 'viewer' then 1 when 'commenter' then 2 when 'editor' then 3 when 'owner' then 4 else 0 end
$$;

-- ---------------------------------------------------------------- tables

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text not null default '',
  avatar_url text,
  created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'commenter', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create table public.folders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  parent_id uuid references public.folders (id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  sort_order double precision not null default 0,
  archived_at timestamptz,
  trashed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (parent_id is null or parent_id <> id)
);
create index folders_workspace_idx on public.folders (workspace_id);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  folder_id uuid references public.folders (id) on delete set null,
  name text not null check (length(name) between 1 and 200),
  type text not null check (type in ('study', 'project')),
  exam_date date,
  deadline date,
  thumbnail_path text,
  created_by uuid references auth.users (id) on delete set null,
  archived_at timestamptz,
  trashed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index projects_workspace_idx on public.projects (workspace_id);

create table public.project_members (
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'commenter', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index project_members_user_idx on public.project_members (user_id);

-- Pinned is per user, not per project.
create table public.project_pins (
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, project_id)
);

create table public.invites (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  -- null = shareable link; otherwise only this email can accept.
  email text,
  role text not null check (role in ('editor', 'commenter', 'viewer')),
  -- sha256 hex of the token (see invite_token_hash). The token itself is only ever shown once, in the link.
  token_hash text not null unique,
  created_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.boards (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  -- Increments by one per applied op batch. Matches StoredBoard.version on the server.
  version integer not null default 0 check (version >= 0),
  -- BoardSnapshot (src/shared/types.ts) after `version` batches.
  snapshot jsonb not null default '{"clusters": [], "nodes": [], "edges": []}'::jsonb,
  -- Reserved for Yjs (phase 2).
  yjs_doc_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index boards_project_idx on public.boards (project_id);

-- Op log: one row per applied OpBatch (src/shared/ops.ts). Source for undo history and version history.
create table public.op_batches (
  board_id uuid not null references public.boards (id) on delete cascade,
  batch_id text not null check (length(batch_id) between 1 and 100),
  -- Board version this batch produced.
  version integer not null check (version >= 1),
  author_type text not null check (author_type in ('user', 'ai', 'import')),
  author_id text not null,
  schema_version integer not null,
  ops jsonb not null,
  -- sha256 of author type + ops (server/src/boards/submitOps.ts). A re-send with the
  -- same batch_id must match it; a different one is rejected as a reused id.
  fingerprint text not null,
  created_at timestamptz not null default now(),
  primary key (board_id, batch_id),
  unique (board_id, version)
);

-- Private mastery (PRD v0.2 §7.2). Never visible to other members.
create table public.user_node_progress (
  user_id uuid not null references auth.users (id) on delete cascade,
  board_id uuid not null references public.boards (id) on delete cascade,
  node_id text not null,
  status text not null check (status in ('new', 'learning', 'mastered', 'review')),
  next_review_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, board_id, node_id)
);

create table public.files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  page_count integer,
  status text not null default 'uploading' check (status in ('uploading', 'processing', 'ready', 'failed')),
  storage_path text not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index files_project_idx on public.files (project_id);

create table public.ai_jobs (
  id uuid primary key default gen_random_uuid(),
  board_id uuid references public.boards (id) on delete set null,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  status text not null default 'running' check (status in ('running', 'done', 'error', 'cancelled')),
  input_ref jsonb,
  provider text,
  model text,
  tokens_in integer,
  tokens_out integer,
  cost_usd numeric(12, 6),
  latency_ms integer,
  -- AiJobOutcome (src/shared/ai.ts): drives the acceptance-rate metric.
  outcome jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index ai_jobs_user_idx on public.ai_jobs (user_id, created_at desc);

-- Foreign keys used by policies, joins, and cascades.
create index workspace_members_user_idx on public.workspace_members (user_id);
create index folders_parent_idx on public.folders (parent_id);
create index projects_folder_idx on public.projects (folder_id);
create index project_pins_project_idx on public.project_pins (project_id);
create index invites_project_idx on public.invites (project_id);
create index progress_board_idx on public.user_node_progress (board_id);
create index ai_jobs_board_idx on public.ai_jobs (board_id);

-- BYOK keys (PRD v0.2 §9.1). Server-only; encrypted before they reach this table.
create table public.provider_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('anthropic', 'openai', 'gemini', 'openrouter', 'ollama')),
  encrypted_key text not null,
  -- Last 4 characters, for display only.
  key_hint text,
  created_at timestamptz not null default now(),
  unique (user_id, provider)
);

-- ---------------------------------------------------------------- access helpers
-- SECURITY DEFINER so policies can check membership without recursing into
-- project_members' own policies. search_path is pinned for safety.

create or replace function public.project_role_of(p_project uuid, p_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.project_members where project_id = p_project and user_id = p_user
$$;

create or replace function public.project_role(p_project uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.project_role_of(p_project, auth.uid())
$$;

create or replace function public.has_project_role(p_project uuid, p_min text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.role_rank(public.project_role(p_project)) >= public.role_rank(p_min), false)
$$;

create or replace function public.has_workspace_role(p_workspace uuid, p_min text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select public.role_rank(role) >= public.role_rank(p_min)
       from public.workspace_members where workspace_id = p_workspace and user_id = auth.uid()),
    false)
$$;

create or replace function public.board_project(p_board uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select project_id from public.boards where id = p_board
$$;

-- Users who share at least one project with the caller (for showing names and avatars).
create or replace function public.shares_project_with(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.project_members a
    join public.project_members b on a.project_id = b.project_id
    where a.user_id = auth.uid() and b.user_id = p_user
  )
$$;

-- ---------------------------------------------------------------- triggers

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create trigger folders_touch before update on public.folders for each row execute function public.touch_updated_at();
create trigger projects_touch before update on public.projects for each row execute function public.touch_updated_at();
create trigger boards_touch before update on public.boards for each row execute function public.touch_updated_at();

-- New sign-up: profile + a personal workspace they own.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ws uuid;
  display_name text := coalesce(new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1));
begin
  insert into public.profiles (id, email, name, avatar_url)
  values (new.id, coalesce(new.email, ''), display_name, new.raw_user_meta_data ->> 'avatar_url');

  insert into public.workspaces (name, created_by) values ('Personal', new.id) returning id into ws;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, new.id, 'owner');
  return new;
end
$$;

create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- Whoever creates a project owns it.
create or replace function public.handle_new_project()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.project_members (project_id, user_id, role) values (new.id, new.created_by, 'owner');
  return new;
end
$$;

create trigger on_project_created after insert on public.projects for each row execute function public.handle_new_project();

-- A project's folder, and a folder's parent, must be in the same workspace.
create or replace function public.check_same_workspace()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ref uuid := (to_jsonb(new) ->> (case tg_table_name when 'projects' then 'folder_id' else 'parent_id' end))::uuid;
begin
  if ref is not null and not exists (select 1 from public.folders f where f.id = ref and f.workspace_id = new.workspace_id) then
    raise exception 'folder % is not in workspace %', ref, new.workspace_id using errcode = '23514';
  end if;
  return new;
end
$$;

create trigger projects_same_workspace before insert or update of folder_id, workspace_id on public.projects
  for each row execute function public.check_same_workspace();
create trigger folders_same_workspace before insert or update of parent_id, workspace_id on public.folders
  for each row execute function public.check_same_workspace();

-- The op log is append-only, for every role including service_role. Rows only go
-- away together with their board (ON DELETE CASCADE runs after the board row is gone).
create or replace function public.op_batches_append_only()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'op_batches is append-only' using errcode = '42501';
  end if;
  if exists (select 1 from public.boards b where b.id = old.board_id) then
    raise exception 'op_batches is append-only; delete the board instead' using errcode = '42501';
  end if;
  return old;
end
$$;

create trigger op_batches_append_only before update or delete on public.op_batches
  for each row execute function public.op_batches_append_only();

-- Archiving, trashing, and restoring a project is for owners. Editors may update other
-- details, so this is a trigger rather than a column grant. The server (service_role,
-- no auth.uid()) enforces its own rules.
create or replace function public.check_project_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null
     and (new.archived_at is distinct from old.archived_at or new.trashed_at is distinct from old.trashed_at)
     and not public.has_project_role(old.id, 'owner') then
    raise exception 'only the owner can archive, trash, or restore a project' using errcode = '42501';
  end if;
  return new;
end
$$;

create trigger projects_lifecycle_owner before update of archived_at, trashed_at on public.projects
  for each row execute function public.check_project_lifecycle();

-- ---------------------------------------------------------------- functions called by the server

-- Atomically append one op batch: bump the version (optimistic lock), store the
-- snapshot, write the op log. Mirrors BoardRepo.append in server/src/boards/repo.ts.
-- Errors: 'version_conflict' (P0001) and unique_violation (23505) for a duplicate batch id.
--
-- Server-only (service_role): the server validates the batch with the shared
-- checkBatch and computes the snapshot first. Browsers must not be able to call
-- this directly through the Supabase API and skip that validation. p_user is the
-- user the server authenticated; their role is still checked here.
create or replace function public.append_op_batch(
  p_user uuid,
  p_board uuid,
  p_expected_version integer,
  p_batch jsonb,
  p_fingerprint text,
  p_snapshot jsonb
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  new_version integer;
  author_type text := p_batch -> 'author' ->> 'type';
  author_id text := p_batch -> 'author' ->> 'id';
begin
  if public.role_rank(public.project_role_of(public.board_project(p_board), p_user)) < public.role_rank('editor') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- A user author is always the authenticated user.
  if author_type = 'user' then
    author_id := p_user::text;
  end if;

  update public.boards
     set version = version + 1, snapshot = p_snapshot
   where id = p_board and version = p_expected_version
  returning version into new_version;

  if new_version is null then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;

  insert into public.op_batches (board_id, batch_id, version, author_type, author_id, schema_version, ops, fingerprint)
  values (p_board, p_batch ->> 'batchId', new_version, author_type, author_id,
          (p_batch ->> 'schemaVersion')::integer, p_batch -> 'ops', p_fingerprint);

  return new_version;
end
$$;

-- Accept every pending email invite addressed to the caller's verified sign-in
-- email. The server calls this after sign-in, so an invited person sees the
-- project without opening the link. Returns the project ids joined.
-- Unverified addresses (auth.users.email_confirmed_at is null) claim nothing.
create or replace function public.claim_email_invites()
returns setof uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  my_email text;
  inv public.invites;
begin
  if me is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  select email into my_email from auth.users where id = me and email_confirmed_at is not null;
  if my_email is null then
    return;
  end if;
  for inv in
    select * from public.invites
     where email is not null and lower(email) = lower(my_email)
       and accepted_at is null and (expires_at is null or expires_at > now())
     for update
  loop
    insert into public.project_members (project_id, user_id, role)
    values (inv.project_id, me, inv.role)
    on conflict (project_id, user_id) do update
      set role = case when public.role_rank(excluded.role) > public.role_rank(project_members.role)
                      then excluded.role else project_members.role end;
    update public.invites set accepted_by = me, accepted_at = now() where id = inv.id;
    return next inv.project_id;
  end loop;
end
$$;

-- How invite tokens are stored. The server creates invites with this hash;
-- clients send the raw token to accept_invite, never the hash.
create or replace function public.invite_token_hash(p_token text)
returns text
language sql
immutable
as $$
  select encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
$$;

-- Accept an invite by its raw token (from the link). Returns the project id.
create or replace function public.accept_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.invites;
  me uuid := auth.uid();
  my_email text;
begin
  if me is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  select * into inv from public.invites where token_hash = public.invite_token_hash(p_token) for update;
  if inv.id is null or inv.accepted_at is not null or (inv.expires_at is not null and inv.expires_at < now()) then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  -- auth.users.email is the verified sign-in address. profiles.email is display data.
  select email into my_email from auth.users where id = me;
  if inv.email is not null and lower(inv.email) <> lower(coalesce(my_email, '')) then
    raise exception 'invite_wrong_user' using errcode = '42501';
  end if;

  insert into public.project_members (project_id, user_id, role)
  values (inv.project_id, me, inv.role)
  on conflict (project_id, user_id) do update
    set role = case when public.role_rank(excluded.role) > public.role_rank(project_members.role)
                    then excluded.role else project_members.role end;

  -- Email invites are single use; link invites stay open until they expire or are deleted.
  if inv.email is not null then
    update public.invites set accepted_by = me, accepted_at = now() where id = inv.id;
  end if;
  return inv.project_id;
end
$$;

-- ---------------------------------------------------------------- row-level security

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.folders enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.project_pins enable row level security;
alter table public.invites enable row level security;
alter table public.boards enable row level security;
alter table public.op_batches enable row level security;
alter table public.user_node_progress enable row level security;
alter table public.files enable row level security;
alter table public.ai_jobs enable row level security;
alter table public.provider_connections enable row level security;

-- profiles
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_project_with(id));
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- workspaces
create policy workspaces_select on public.workspaces for select to authenticated
  using (public.has_workspace_role(id, 'viewer'));
create policy workspaces_update on public.workspaces for update to authenticated
  using (public.has_workspace_role(id, 'owner'));

-- workspace_members
create policy workspace_members_select on public.workspace_members for select to authenticated
  using (public.has_workspace_role(workspace_id, 'viewer'));
create policy workspace_members_write on public.workspace_members for all to authenticated
  using (public.has_workspace_role(workspace_id, 'owner'))
  with check (public.has_workspace_role(workspace_id, 'owner'));

-- folders
create policy folders_select on public.folders for select to authenticated
  using (public.has_workspace_role(workspace_id, 'viewer'));
create policy folders_write on public.folders for all to authenticated
  using (public.has_workspace_role(workspace_id, 'editor'))
  with check (public.has_workspace_role(workspace_id, 'editor'));

-- projects
-- created_by is included because INSERT ... RETURNING checks this policy before
-- the on_project_created trigger has added the owner row.
create policy projects_select on public.projects for select to authenticated
  using (created_by = auth.uid() or public.has_project_role(id, 'viewer'));
create policy projects_insert on public.projects for insert to authenticated
  with check (created_by = auth.uid() and public.has_workspace_role(workspace_id, 'editor'));
create policy projects_update on public.projects for update to authenticated
  using (public.has_project_role(id, 'editor'))
  with check (public.has_project_role(id, 'editor'));
create policy projects_delete on public.projects for delete to authenticated
  using (public.has_project_role(id, 'owner'));

-- project_members: everyone in a project sees the member list; only owners change it.
create policy project_members_select on public.project_members for select to authenticated
  using (public.has_project_role(project_id, 'viewer'));
-- Owners manage everyone else. Owner rows can't be changed or removed by clients, so
-- a project can never lose its owner (ownership transfer would be a server function).
create policy project_members_write on public.project_members for all to authenticated
  using (public.has_project_role(project_id, 'owner') and role <> 'owner')
  with check (public.has_project_role(project_id, 'owner') and role <> 'owner');
-- Anyone but the owner can leave a project (remove their own membership).
create policy project_members_leave on public.project_members for delete to authenticated
  using (user_id = auth.uid() and role <> 'owner');

-- project_pins
create policy project_pins_own on public.project_pins for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.has_project_role(project_id, 'viewer'));

-- invites: owners manage them; accepting goes through accept_invite().
create policy invites_owner on public.invites for all to authenticated
  using (public.has_project_role(project_id, 'owner'))
  with check (public.has_project_role(project_id, 'owner') and created_by = auth.uid());

-- boards: content (version, snapshot) changes only through append_op_batch().
create policy boards_select on public.boards for select to authenticated
  using (public.has_project_role(project_id, 'viewer'));
create policy boards_insert on public.boards for insert to authenticated
  with check (public.has_project_role(project_id, 'editor'));
create policy boards_update on public.boards for update to authenticated
  using (public.has_project_role(project_id, 'editor'))
  with check (public.has_project_role(project_id, 'editor'));
create policy boards_delete on public.boards for delete to authenticated
  using (public.has_project_role(project_id, 'owner'));

-- op_batches: readable by project members, written only by append_op_batch().
create policy op_batches_select on public.op_batches for select to authenticated
  using (public.has_project_role(public.board_project(board_id), 'viewer'));

-- user_node_progress: strictly your own rows, on boards you can see.
create policy progress_own on public.user_node_progress for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.has_project_role(public.board_project(board_id), 'viewer'));

-- files
create policy files_select on public.files for select to authenticated
  using (public.has_project_role(project_id, 'viewer'));
create policy files_insert on public.files for insert to authenticated
  with check (created_by = auth.uid() and public.has_project_role(project_id, 'editor'));

-- ai_jobs: users can read their own; only the server writes.
create policy ai_jobs_select_own on public.ai_jobs for select to authenticated
  using (user_id = auth.uid());

-- provider_connections: no policies, so no access for anon/authenticated. Server (service_role) only.

-- ---------------------------------------------------------------- privileges
-- Supabase grants ALL on new objects in public to anon, authenticated, and
-- service_role by default, and Postgres grants EXECUTE on functions to PUBLIC.
-- Start from nothing for clients, then grant back exactly what each table needs.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;

-- Objects created by later migrations start closed too; each must grant explicitly.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;

-- profiles: email mirrors the sign-in address and is not editable.
grant select on public.profiles to authenticated;
grant update (name, avatar_url) on public.profiles to authenticated;

grant select on public.workspaces to authenticated;
grant update (name) on public.workspaces to authenticated;
grant select, insert, update, delete on public.workspace_members to authenticated;

grant select, delete on public.folders to authenticated;
grant insert (workspace_id, parent_id, name, sort_order) on public.folders to authenticated;
grant update (parent_id, name, sort_order, archived_at, trashed_at) on public.folders to authenticated;

-- projects: workspace_id and created_by are fixed after creation.
grant select, delete on public.projects to authenticated;
grant insert (workspace_id, folder_id, name, type, exam_date, deadline, created_by) on public.projects to authenticated;
grant update (folder_id, name, exam_date, deadline, thumbnail_path, archived_at, trashed_at) on public.projects to authenticated;

grant select, insert, update, delete on public.project_members to authenticated;
grant select, insert, delete on public.project_pins to authenticated;

grant select, delete on public.invites to authenticated;
grant insert (project_id, email, role, token_hash, created_by, expires_at) on public.invites to authenticated;

-- boards: content (version, snapshot) only changes through append_op_batch().
grant select, delete on public.boards to authenticated;
grant insert (project_id, name) on public.boards to authenticated;
grant update (name) on public.boards to authenticated;

grant select on public.op_batches, public.ai_jobs to authenticated;
grant select, insert, update, delete on public.user_node_progress to authenticated;
grant select on public.files to authenticated;
grant insert (project_id, name, mime_type, size_bytes, page_count, storage_path, created_by) on public.files to authenticated;
-- provider_connections: nothing for clients.

grant execute on function
  public.role_rank(text), public.project_role(uuid), public.has_project_role(uuid, text),
  public.has_workspace_role(uuid, text), public.board_project(uuid), public.shares_project_with(uuid),
  public.invite_token_hash(text), public.accept_invite(text), public.claim_email_invites()
  to authenticated;
-- Not granted to clients: append_op_batch (server-only, see above) and
-- project_role_of (would reveal other users' roles).

grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
