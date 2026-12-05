-- U19 (PRD-final): the first AI job a user runs in a project is free (it doesn't count toward the
-- monthly allowance) when its input stays within the starter limit. Set by the server when the job starts.
alter table public.ai_jobs add column if not exists discounted boolean not null default false;
