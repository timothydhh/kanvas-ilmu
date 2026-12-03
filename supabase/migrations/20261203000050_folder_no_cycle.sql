-- A folder can't end up inside itself, even when two moves race (A into B while B moves into
-- A, each checked before the other committed). Review on #53.
-- The trigger locks the workspace row, so moves in one workspace run one at a time, and then
-- checks the new parent's ancestors with a fresh snapshot.

create or replace function public.folders_no_cycle()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.parent_id is null or new.parent_id is not distinct from old.parent_id then
    return new;
  end if;
  perform 1 from public.workspaces where id = new.workspace_id for update;
  if exists (
    with recursive up as (
      select id, parent_id from public.folders where id = new.parent_id
      union
      select f.id, f.parent_id from public.folders f join up on f.id = up.parent_id
    )
    select 1 from up where id = new.id
  ) then
    raise exception 'folder_cycle' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger folders_no_cycle
  before update of parent_id on public.folders
  for each row execute function public.folders_no_cycle();
