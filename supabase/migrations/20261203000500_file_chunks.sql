-- Extracted file text (#94, for C1.2 extraction, C1.6 grounding, C1.9 the map pipeline).
--   file_extractions  one row per extracted file: which extractor made its chunks
--   file_chunks       the file's text in page-referenced pieces, in index order
-- Both go when the file goes. Whoever can read the file can read them; only the server writes,
-- through replace_file_chunks(), which swaps all of a file's chunks in one statement.

create table public.file_extractions (
  file_id uuid primary key references public.files (id) on delete cascade,
  -- Kept apart from the chunks so a file with no text still records that it was extracted.
  extractor_version text not null check (length(extractor_version) between 1 and 100),
  extracted_at timestamptz not null default now()
);

create table public.file_chunks (
  file_id uuid not null references public.file_extractions (file_id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0),
  -- 1-based page or slide; null for formats without pages.
  page integer check (page is null or page >= 1),
  text text not null check (length(text) <= 10000),
  primary key (file_id, chunk_index)
);

-- One statement, so it runs all at once or not at all: readers see the old chunks or the new ones.
-- Upserting the extraction row first locks it, so two replaces of one file take turns.
create or replace function public.replace_file_chunks(p_file uuid, p_extractor_version text, p_chunks jsonb)
returns void
language plpgsql
set search_path = public
as $$
begin
  insert into public.file_extractions (file_id, extractor_version)
  values (p_file, p_extractor_version)
  on conflict (file_id) do update set extractor_version = excluded.extractor_version, extracted_at = now();

  delete from public.file_chunks where file_id = p_file;

  insert into public.file_chunks (file_id, chunk_index, page, text)
  select p_file, c.index, c.page, c.text
    from jsonb_to_recordset(p_chunks) as c(index integer, page integer, text text);
end
$$;

-- ---------------------------------------------------------------- row-level security

alter table public.file_extractions enable row level security;
alter table public.file_chunks enable row level security;

create policy file_extractions_select on public.file_extractions for select to authenticated
  using (exists (select 1 from public.files f where f.id = file_id and public.has_project_role(f.project_id, 'viewer')));

create policy file_chunks_select on public.file_chunks for select to authenticated
  using (exists (select 1 from public.files f where f.id = file_id and public.has_project_role(f.project_id, 'viewer')));

-- ---------------------------------------------------------------- privileges
-- The init migration already closes new objects to clients; revoked again here so these tables
-- stay closed even where Supabase's default grants were restored.

revoke all on public.file_extractions, public.file_chunks from anon, authenticated;
revoke all on function public.replace_file_chunks(uuid, text, jsonb) from anon, authenticated, public;

grant select on public.file_extractions, public.file_chunks to authenticated;

grant all on public.file_extractions, public.file_chunks to service_role;
grant execute on function public.replace_file_chunks(uuid, text, jsonb) to service_role;
