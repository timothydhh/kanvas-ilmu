# Database (Supabase)

Schema and access rules for Kanvas Ilmu. Why Supabase, and how we use it: [`docs/decisions/0001-supabase-behind-our-server.md`](../docs/decisions/0001-supabase-behind-our-server.md).

## Migrations

`migrations/` holds plain SQL, applied in filename order. Never edit a migration that has been applied to a shared database; add a new one.

| File | What |
| --- | --- |
| `20261202000000_init.sql` | All phase-0 tables, row-level security, sign-up trigger, `append_op_batch`, `accept_invite` |
| `20261203000000_ai_tables.sql` | Track C's tables (B1.5): `conversations` + `messages` (Friend, private per user), `ai_outline_cache` (server only) |
| `20261203000100_job_queue.sql` | `queue_jobs`: background jobs (B1.4), server only |

## Access model

| Who | Can |
| --- | --- |
| Anonymous | Nothing |
| Project viewer | Read the project, its boards, op log, files, members |
| Commenter | Same as viewer for now (comments come in phase 2) |
| Editor | Edit project details, create boards, rename boards, upload files |
| Owner | Everything, plus members, invites, deleting |
| Everyone | Their own mastery (`user_node_progress`), their own pins |
| Server only (service role) | `append_op_batch` (board content), `ai_jobs` writes, `provider_connections` |

Board content (`boards.snapshot`, `boards.version`, `op_batches`) can't be written directly by any browser, even an editor's. It only changes through `append_op_batch`, which the server calls after validating the batch with the shared `checkBatch`.

Hardening details:

- **Privileges start closed.** Supabase grants everything in `public` to `anon`, `authenticated`, and `service_role` by default. The migration revokes all of it from clients, grants back per table and per column, and changes the default privileges so tables from later migrations also start closed. Every new table needs explicit grants.
- **Column-level grants.** Clients can't set `boards.version` / `snapshot`, `projects.workspace_id` / `created_by` after creation, or `profiles.email`.
- **Invites.** Links carry a random token; only `invite_token_hash(token)` is stored. `accept_invite(token)` hashes it itself and checks email invites against the verified sign-in email (`auth.users.email`), not the editable profile.
- **Op log is append-only** for every role, including the server. Rows disappear only when their board is deleted.
- **Workspace consistency.** A project's folder and a folder's parent must be in the same workspace (trigger).
- Deleting a user keeps what they created (`created_by` becomes null).
- **Owner-only lifecycle.** Archiving, trashing, or restoring a project needs the owner (trigger); editors can still edit other details.
- **Leaving.** Any non-owner can delete their own membership. Owner rows can't be changed or removed by clients, so a project always keeps its owner.
- **Email invites on sign-in.** The server calls `claim_email_invites()` after sign-in; it accepts pending email invites for the caller's **verified** address (`auth.users.email_confirmed_at`).

## Tests

`server/src/db/schema.test.ts` runs every migration against PGlite (Postgres compiled to WASM) with a small stand-in for Supabase's `auth` schema and roles, then checks the rules above by acting as different users. Runs with `cd server && npm test`. No Docker or Supabase account needed.

## Applying to a real project

1. Create a Supabase project (region: Southeast Asia / Singapore).
2. Either paste the migration into **SQL Editor** and run it, or with the [Supabase CLI](https://supabase.com/docs/guides/cli):
   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npx supabase db push
   ```
3. Put the project URL and keys in `server/.env` (see `server/.env.example`). Never commit them.
