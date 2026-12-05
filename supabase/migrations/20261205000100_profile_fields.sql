-- U17 (PRD-final K5): richer profiles for collaboration (photo cursors) and the marketplace later.
-- Adds nickname, student/worker role, institution or company. Profiles stay auto-created at sign-up.

alter table public.profiles
  add column if not exists nickname text check (nickname is null or length(nickname) between 1 and 40),
  add column if not exists role text check (role is null or role in ('student', 'worker', 'other')),
  add column if not exists institution text check (institution is null or length(institution) between 1 and 120),
  add column if not exists company text check (company is null or length(company) between 1 and 120),
  add column if not exists updated_at timestamptz not null default now();

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at before update on public.profiles
  for each row execute function public.touch_updated_at();

-- Users may change only their own presentation fields, never their email (invites match on it) or id.
revoke update on public.profiles from authenticated, anon;
grant update (name, nickname, avatar_url, role, institution, company) on public.profiles to authenticated;

-- Google puts the name in full_name and the photo in picture; take those too.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ws uuid;
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  display_name text := coalesce(nullif(meta ->> 'name', ''), nullif(meta ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1));
begin
  insert into public.profiles (id, email, name, avatar_url)
  values (new.id, coalesce(new.email, ''), display_name, coalesce(nullif(meta ->> 'avatar_url', ''), nullif(meta ->> 'picture', '')));

  insert into public.workspaces (name, created_by) values ('Personal', new.id) returning id into ws;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, new.id, 'owner');
  return new;
end
$$;
