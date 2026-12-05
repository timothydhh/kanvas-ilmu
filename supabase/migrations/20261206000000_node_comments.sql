-- U26 / K7 (#141): threaded comments pinned to nodes. Comments stay off the shared GraphNode (AGENTS.md §4);
-- they reference a node id. Written by the server only (it checks the commenter role); members can read them.

create table public.node_comments (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.boards (id) on delete cascade,
  node_id text not null check (length(node_id) between 1 and 200),
  -- A reply points at its thread's top-level comment; replies to replies join the same thread.
  parent_id uuid references public.node_comments (id) on delete cascade,
  author_id uuid not null references auth.users (id) on delete cascade,
  text text not null check (length(text) between 1 and 4000),
  resolved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index node_comments_board_idx on public.node_comments (board_id, created_at);
create index node_comments_parent_idx on public.node_comments (parent_id);

create trigger node_comments_touch before update on public.node_comments
  for each row execute function public.touch_updated_at();

alter table public.node_comments enable row level security;

create policy node_comments_read on public.node_comments for select to authenticated
  using (public.has_project_role(public.board_project(board_id), 'viewer'));

revoke insert, update, delete on public.node_comments from authenticated, anon;
