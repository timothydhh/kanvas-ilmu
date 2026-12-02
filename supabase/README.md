# Database (Supabase)

Schema and access rules for Kanvas Ilmu. Why Supabase, and how we use it: [`docs/decisions/0001-supabase-behind-our-server.md`](../docs/decisions/0001-supabase-behind-our-server.md).

## Migrations

`migrations/` holds plain SQL, applied in filename order. Never edit a migration that has been applied to a shared database; add a new one.

| File | What |
| --- | --- |
| `20261202000000_init.sql` | All phase-0 tables, row-level security, sign-up trigger, `append_op_batch`, `accept_invite` |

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
