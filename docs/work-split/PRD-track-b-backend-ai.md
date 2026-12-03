# PRD: Track B, Backend & Platform

Status: draft. Parent: [PRD v0.2](../PRD.md) · Split overview: [README](./README.md)
Owner: Nathanael Joshua · Reviewers: timothydhh (Track A), Track C owner (for C-4)

> This file used to be "Backend & AI". With the three-track split, the AI side moved to [Track C](./PRD-track-c-ai-friend.md). The file name stays so existing links keep working. Old IDs that moved are listed in §7.

## 1. Mission

Make work **persistent, shared, and safe**. Track B owns the server and its data: accounts, the database and its access rules, saving edits, sharing, files and storage, the background job queue, real-time sync, comments, the search index, exports, and deployment. It also provides the ports the AI module runs on (C-4).

**Success for this track:** edits survive refresh and sync between people (PRD G2); no user can read or write anything their role doesn't allow (RLS + server checks, tested); Track C's AI module runs on top of this without touching the database directly.

## 2. Owns / consumes

| | Item |
| --- | --- |
| **Owns (author)** | C-2 `src/shared/api.ts` + the real client (`src/api/real/`, except its `ai.ts`, which is C's), C-4 `server/src/ai/ports.ts` and its implementation, `server/` (except `server/src/ai/`), `supabase/migrations/`, Storage buckets, deployment and secrets |
| **Consumes** | C-1 graph types + ops (Track A), C-3 job and stream types (Track C) to mount `/ai/*` |
| **Reviews** | C-1 changes (with C), C-3 changes (with A), every migration (including ones Track C asks for) |
| **Must not** | Decide prompts, models, or ranking; let any client write board content except through `append_op_batch` after `checkBatch`; store API keys anywhere but encrypted server-side |

## 3. Status

| ID | | State |
| --- | --- | --- |
| B0.1 | Server scaffold, health, errors, CI | **Merged** (#8) |
| B0.2 | Verify Supabase sign-in on every request | **Merged** (#13) |
| B0.3 | Schema + RLS, invites, owner rules | In review (#12) |
| B0.4 / B0.5 | Op persistence (`submitOps`, idempotency, conflicts) | **Merged** (#11); HTTP routes + Postgres repo next (B1.2) |
| C-2 | Calendar dates, `null` clears | In review (#40) |

## 4. Requirements by phase

### Phase 0: Foundation

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| B0.1 | Server scaffold: Hono + Zod, config, errors (C-2 `ApiError`), CORS, body cap, CI | Done |
| B0.2 (F1) | Auth: verify Supabase access tokens; only `authenticated` sessions | Done |
| B0.3 (F2) | Schema with RLS on every table, invites, roles, owner-only lifecycle | Tested against PGlite with Supabase's default grants |
| B0.4 (F3) | Op persistence with the shared validator, op log, snapshot | Done (logic); HTTP in B1.2 |
| B0.5 (F5) | Idempotent, retry-safe saves; reused batch ids rejected | Done |
| B0.6 (D1, D8) | Projects, folders (nested, order, archive, trash, restore cascade), settings API; atomic `folders.reorder` | Same behaviour as Track A's mock; contract tests pass on both |
| B0.7 (C1) | Sharing: email + link invites, roles, leave project, `claim_email_invites` on sign-in | Viewer's op batch is rejected; unverified emails claim nothing |
| B0.8 | C-2 contract tests that run against the mock and the real API | Both green in CI |
| B0.9 | Staging deploy (Fly.io or Railway) with secrets; `main` auto-deploys | `GET /health` on staging reports the commit |
| B0.10 | **C-4 ports** (`server/src/ai/ports.ts`) agreed with Track C, with an in-memory fake | C's tests run on the fake; B's implementation passes the same tests on PGlite |

### Phase 1: Make maps fast (platform for the AI work)

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| B1.1 | **Real C-2 client** (`src/api/real/`): fetch wrapper, Supabase sign-in (magic link, Google, `emailRedirectTo` = current URL), drops the `INITIAL_SESSION` event, `status` = in-flight calls only | App runs against staging by flipping `VITE_API` |
| B1.2 (F3) | **Board routes**: `GET /boards/:id` (snapshot + caller's private progress), `POST /boards/:id/ops` (role check → `submitOps` → `append_op_batch`) over a Postgres `BoardRepo` | Same results as the in-memory repo tests; non-members get `not_found` |
| B1.3 (§8.3 step 1, storage half) | **Files**: upload to Supabase Storage via the server, signed URLs, size and type limits, `files` rows | 50 MB PDF uploads without blocking; viewers can read, editors can upload |
| B1.4 | **Job queue** (pg-boss on the same Postgres) for long work; Track C registers its handlers | Jobs retry with backoff; a crashed worker's job is picked up again |
| B1.5 | **AI tables for Track C**: `ai_jobs` (exists), `conversations`, `messages` (Friend §8.4), outline cache by file hash; migrations written to C's spec | RLS: users see only their own jobs and conversations |
| B1.6 | **Mount `/ai/*`**: auth, per-user quota hook, request size limits, NDJSON streaming response plumbing | C's routes run behind the same auth and error shape |
| B1.7 | **Thumbnails**: render 400×240, transparent background, theme-neutral colours, after saves; `Project.thumbnailUrl` as a signed URL | Dashboard needs no board fetch per card |

### Phase 2: Work together

| ID | Requirement |
| --- | --- |
| B2.1 (C2) | Yjs documents per board on **Hocuspocus**, auth hooks, periodic snapshot to Postgres; Yjs-backed `BoardStore` provider for Track A |
| B2.2 (C3) | Presence / awareness channel for cursors and follow mode |
| B2.3 (C4) | Comments, threads, @mentions, resolve; notification records |
| B2.4 (§9.1, storage half) | BYOK key storage: envelope encryption (Supabase Vault / KMS), only decrypted through the `providerKey` port |
| B2.5 (D7) | **Search**: index + `search.query` endpoint over projects, nodes, files, comments; embeddings come from Track C through a port |
| B2.6 (D5) | Today queries: due reviews, tasks due, unread mentions |
| B2.7 (C6) | Team layer: aggregate of members' private progress; `boards.getTeamProgress` in C-2 |

### Phase 3: Plan and track

| ID | Requirement |
| --- | --- |
| B3.1 (PM1–PM3) | Task fields in schema, dependency edge rules, migrations |
| B3.2 (D4) | Timeline data endpoints |
| B3.3 (D6) | Template storage (`templates.list / create / delete`), "save as template" |
| B3.4 | Spaced-repetition scheduling (`next_review_at`) from quiz results Track C produces |

### Phase 4: Open up

Public read-only links, version snapshots + restore from the op log (C5), Anki / CSV / ICS export endpoints, weekly digest email, OAuth with per-board scopes for Track C's MCP server.

## 5. Non-functional requirements

- **Security:** RLS on every table with Supabase's default grants revoked; server-side role checks; keys encrypted at rest; the AI module reaches data only through C-4.
- **Reliability:** saves idempotent; jobs retry with backoff; migrations are forward-only.
- **Quality gate per PR:** server type-check, unit tests, DB tests on PGlite, C-2 contract tests.

## 6. Out of scope for Track B

Canvas and UI (Track A). Prompts, models, providers, pipeline logic, Friend behaviour, embeddings, MCP tools, eval sets (Track C). If Track C needs a table, endpoint plumbing, or a new port, it opens a `handoff` and B builds it.

## 7. Moved to Track C

| Old ID | What | New ID |
| --- | --- | --- |
| B1.1 | AI gateway | C1.1 |
| B1.2 (extraction half) | Text extraction, OCR, chunking with page refs | C1.2 (storage half stays as B1.3) |
| B1.3 | Outline → connect → validate | C1.3 |
| B1.4 | Layout (ELK, `src/shared/layout.ts`) | C1.4 |
| B1.5 | Streaming ops | C1.5 |
| B1.6 | Grounding | C1.6 |
| B1.7 | Expand node | C1.7 |
| B1.8 | Markdown import | C1.8 |
| B1.9 | `ai_jobs` logging and outline caching (logic) | C1.9 (tables stay as B1.5) |
| B1.10 | Eval set v1 | C1.10 |
| B2.4 | Chat with op tools | C1.11 (Friend engine) |
| B2.5 (provider half) | Second provider, routing, test-connection | C2.1 (key storage stays as B2.4) |
| B3.4 (generation half) | Quiz generation | C3.1 (scheduling stays as B3.4) |
| B3.5 | Tasks from notes | C3.2 |
| Phase 4 | MCP server tools, conversation import | C4.1, C4.2 (OAuth stays with B) |
