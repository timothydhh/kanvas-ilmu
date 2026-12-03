-- AI tables for Track C (Track B, B1.5), to the shapes agreed in handoff #57:
--   conversations + messages  Friend's memory (Friend PRD §7.4, §8.4), private to their user
--   ai_outline_cache          map-pipeline outlines by file hash + prompt version + model (C1.9)
--
-- The init migration made new objects start closed to clients, so every grant here is explicit.

-- ---------------------------------------------------------------- conversations

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  -- The board Friend was opened on, if any. Kept if the board goes, the chat still makes sense.
  board_id uuid references public.boards (id) on delete set null,
  title text check (title is null or length(title) <= 200),
  -- Rolling summary of older turns, written by Track C's memory job (Friend PRD §7.4).
  summary text check (summary is null or length(summary) <= 20000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversations_user_idx on public.conversations (user_id, updated_at desc);
create index conversations_project_idx on public.conversations (project_id);
create index conversations_board_idx on public.conversations (board_id);

create trigger conversations_touch before update on public.conversations
  for each row execute function public.touch_updated_at();

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  role text not null check (role in ('user', 'friend')),
  text text not null check (length(text) <= 20000),
  -- Friend's actions for this message (focus, highlight, choices…), as sent in the C-3 stream.
  actions jsonb,
  -- The proposed op batch this message produced, if any (links a node back to the chat).
  batch_id text,
  created_at timestamptz not null default now()
);
create index messages_conversation_idx on public.messages (conversation_id, created_at);

-- A new message bumps its conversation, so "recent conversations" sorts by activity.
create or replace function public.touch_conversation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.conversations set updated_at = now() where id = new.conversation_id;
  return new;
end
$$;

create trigger messages_touch_conversation after insert on public.messages
  for each row execute function public.touch_conversation();

-- ---------------------------------------------------------------- outline cache (server only)

create table public.ai_outline_cache (
  file_hash text not null check (length(file_hash) between 16 and 128),
  prompt_version text not null,
  model text not null,
  outline jsonb not null,
  created_at timestamptz not null default now(),
  primary key (file_hash, prompt_version, model)
);

-- ---------------------------------------------------------------- row-level security

alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.ai_outline_cache enable row level security;

-- Conversations are private: only their user, and only while they can see the project.
create policy conversations_own on public.conversations for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.has_project_role(project_id, 'viewer'));

create or replace function public.owns_conversation(p_conversation uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.conversations where id = p_conversation and user_id = auth.uid())
$$;

create policy messages_own on public.messages for all to authenticated
  using (public.owns_conversation(conversation_id))
  with check (public.owns_conversation(conversation_id));

-- ai_outline_cache: no policies, so no client access. Server (service_role / owner) only.

-- ---------------------------------------------------------------- privileges

grant select, delete on public.conversations to authenticated;
grant insert (project_id, board_id, title, user_id) on public.conversations to authenticated;
grant update (title) on public.conversations to authenticated;
-- Messages are written by the Friend engine on the server; clients read and may delete their own.
grant select, delete on public.messages to authenticated;
grant execute on function public.owns_conversation(uuid) to authenticated;

grant all on public.conversations, public.messages, public.ai_outline_cache to service_role;
grant execute on function public.owns_conversation(uuid), public.touch_conversation() to service_role;
