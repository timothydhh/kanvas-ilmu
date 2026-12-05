-- U25 (PRD-final K6): the live channel for a board.
-- Clients join the private Supabase Realtime channel `board:<board uuid>` to get teammates' saved op
-- batches (sent by the server with the service role), presence, and cursors. Realtime checks these
-- RLS policies on realtime.messages when a client joins or sends: only members of the board's project
-- (viewer and up) may do either. The server's broadcasts use the service role, which bypasses RLS.

create or replace function public.can_use_board_topic(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_topic ~ '^board:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then coalesce(public.has_project_role(public.board_project(substr(p_topic, 7)::uuid), 'viewer'), false)
    else false
  end
$$;

revoke execute on function public.can_use_board_topic(text) from public, anon;
grant execute on function public.can_use_board_topic(text) to authenticated;

drop policy if exists "board members receive on the board channel" on realtime.messages;
create policy "board members receive on the board channel"
  on realtime.messages for select to authenticated
  using (public.can_use_board_topic(realtime.topic()));

drop policy if exists "board members send on the board channel" on realtime.messages;
create policy "board members send on the board channel"
  on realtime.messages for insert to authenticated
  with check (public.can_use_board_topic(realtime.topic()));
