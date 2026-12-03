# 0001: Supabase for database, auth, and storage, behind our own server
Date: 2026-12-02 · Decided by: @nathanaeljs23 (Track B owner; answers PRD v0.2 §14 Q6 "for now")

## Context
Phase 0 needs auth, Postgres with row-level security, and file storage. Two part-time developers. Options were Supabase or self-hosting Postgres + an auth library + S3-compatible storage.

## Decision
Use Supabase (Postgres, Auth, Storage), but keep it behind our Hono server so we can leave later:
- The browser uses Supabase **only for sign-in** (magic link, Google). All data goes through the server (`KanvasApi`, C-2).
- Schema lives in plain SQL migrations in `supabase/migrations/`, standard Postgres plus Supabase's `auth.users` / `auth.uid()`.
- Board content changes only through `append_op_batch()`, which only the server (service role) can call, after validating with the shared `checkBatch`.
- Every table has row-level security, as defense in depth.
- Files are read and written through server endpoints.

## Consequences
- Fast phase 0: no auth or storage to build or operate.
- Free-tier limits (database size, pausing after inactivity, auth email rate limits) need watching before launch.
- Moving to self-hosted later means replacing `auth.uid()` / `auth.users` and Storage calls in one place each; the schema and server stay.
- Real-time sync is still our own Hocuspocus server in phase 2; Supabase Realtime is not used.
