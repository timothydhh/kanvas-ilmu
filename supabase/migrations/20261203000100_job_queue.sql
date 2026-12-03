-- Background job queue (Track B, B1.4). Server-only; used by Track C for text extraction and
-- Friend's memory summaries through the C-4 `queue` port (#57). Workers claim jobs with
-- FOR UPDATE SKIP LOCKED, so two workers never run the same job.

create table public.queue_jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (length(kind) between 1 and 100),
  payload jsonb not null default '{}'::jsonb,
  -- Optional: at most one queued or running job per (kind, dedupe_key).
  dedupe_key text check (dedupe_key is null or length(dedupe_key) <= 200),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 5 check (max_attempts between 1 and 50),
  run_at timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create unique index queue_jobs_dedupe on public.queue_jobs (kind, dedupe_key)
  where dedupe_key is not null and status in ('queued', 'running');
create index queue_jobs_ready on public.queue_jobs (run_at) where status = 'queued';
create index queue_jobs_running on public.queue_jobs (locked_at) where status = 'running';

alter table public.queue_jobs enable row level security;
-- No policies and no client grants: server only.
grant all on public.queue_jobs to service_role;
