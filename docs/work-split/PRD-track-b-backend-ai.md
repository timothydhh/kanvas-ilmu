# PRD: Track B, Backend & AI

Status: draft. Parent: [PRD v0.2](../PRD.md) · Split overview: [README](./README.md)
Owner: Nathanael Joshua · Reviewer: timothydhh

## 1. Mission

Make work persistent, shared, and AI-powered. Track B owns everything behind the API: accounts, the database, the sync server, the AI gateway and map generation pipeline, file ingest and imports, provider connectors (BYOK), and the MCP server.

**Success for this track:** edits survive refresh and sync between people (PRD G2); a student's uploaded slides become a valid, grounded map proposal that streams in within a minute, with > 70% of nodes accepted (G1, G4, §12); users can bring their own model and key (G5).

## 2. Owns / consumes

| | Item |
| --- | --- |
| **Owns (author)** | C-2 `src/shared/api.ts` (API interface + real client), C-3 `src/shared/ai.ts` (AI request/stream types), `src/shared/layout.ts` (ELK), the `server/` directory, Supabase schema + migrations + RLS, deployment |
| **Consumes** | C-1 graph types and ops (`applyOps`, `validateBatch`), authored by Track A. The server uses the same validator, so client and server can't disagree on what a valid batch is |
| **Must not** | Store keys in the browser by default; let the AI write to a board without a `proposed` batch; let the model decide coordinates |

## 3. Requirements by phase

Feature IDs are from PRD §5, §8, §9. Each row is one issue.

### Phase 0: Foundation

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| B0.1 | **Repo + infra**: `server/` (Node + Fastify or Hono + Zod), Supabase project, staging deploy (Fly.io or Railway), env/secrets setup, CI job for the server | `main` auto-deploys to staging. Server type-checks in CI |
| B0.2 (F1) | **Auth**: email magic link + Google via Supabase Auth | Session usable from the C-2 client; server verifies JWT on every request |
| B0.3 (F2) | **Schema**: users, workspaces, workspace_members(role), folders, projects, boards, user_node_progress, ai_jobs, provider_connections (PRD §7.2) with row-level security | RLS tests: a non-member can't read or write a project |
| B0.4 (F3) | **Op persistence**: `POST /boards/:id/ops` accepts an `OpBatch`, validates with the shared validator, appends to an op log, updates the board snapshot | Invalid batches rejected with a readable error. Snapshot = `applyOps` over the log |
| B0.5 (F5) | Autosave semantics: idempotent batch IDs, retry-safe, returns the saved version | Re-sending the same batch doesn't double-apply |
| B0.6 (D1, D8) | Projects, folders (nested, order, archive, trash with 30-day restore), project settings API | Matches C-2; Track A's mock and the real API pass the same contract tests |
| B0.7 (C1) | Sharing: invite by email or link; roles owner / editor / commenter / viewer, enforced server-side | Viewer's op batch is rejected |
| B0.8 | Contract tests for C-2 that run against both the mock and the real API | Both green in CI |

### Phase 1: Make maps fast

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| B1.1 (§8.2) | **AI gateway**: auth + quota check, context builder, router, one provider adapter behind `ModelAdapter`, Zod-validated structured output | Swapping providers is a config change. Keys never reach the browser |
| B1.2 (§8.3 steps 1) | **Ingest**: file upload to Supabase Storage, text extraction (pdf.js; OCR later), chunking with page refs. Long work runs on pg-boss | 50-page PDF ingested without blocking the request |
| B1.3 (§8.3 steps 2–4) | **Outline → connect → validate**: hierarchical outline, typed edges from the fixed vocabulary, Zod check, drop bad edges, break prerequisite cycles, dedupe by embedding similarity, one retry with errors fed back | Output always passes `validateBatch` |
| B1.4 (§8.3 step 5) | **Layout** with ELK (`src/shared/layout.ts`): layered inside each box, then pack boxes | Same input → same positions. No overlapping nodes |
| B1.5 (§8.3 step 6) | **Streaming**: NDJSON or tool calls turned into ops on the fly, sent per C-3 as a `proposed` batch | First node visible in < 10 s on the sample PDF |
| B1.6 (§8.3 step 7) | **Grounding**: every node carries `sources: [{fileId, page}]` | 100% of generated nodes have at least one source when input is a file |
| B1.7 (§8.4) | **Expand node** endpoints (explain deeper, example, analogy) with subgraph context | Result arrives as a proposal |
| B1.8 | Markdown import (headings → boxes, bullets → nodes) | Produces a valid proposed batch |
| B1.9 (§8.5) | `ai_jobs` logging: model, tokens, cost, latency, accepted/rejected; caching outlines by file hash + prompt version | Regenerating the same PDF is free |
| B1.10 (§8.5) | **Eval set v1**: ~20 real syllabi/decks/briefs, scored on schema validity, node count, duplicate rate, edge sanity | Runs with one command; used to pick the first provider (§14 Q3) |

### Phase 2: Work together

| ID | Requirement |
| --- | --- |
| B2.1 (C2) | Yjs documents per board on **Hocuspocus**, with auth hooks and periodic snapshot to Postgres (for search, dashboard, timeline). Provide the Yjs-backed `BoardStore` provider to Track A |
| B2.2 (C3) | Presence / awareness channel for cursors and follow mode |
| B2.3 (C4) | Comments, threads, @mentions, resolve; notification records |
| B2.4 | Chat endpoint scoped to a node or box, with op tools (`add_node`, `connect`, …) returning proposals; history stored per node/box |
| B2.5 (§9.1) | **BYOK**: encrypted key storage (envelope encryption via Supabase Vault/KMS), test-connection endpoint, per-task model routing, second provider adapter |
| B2.6 (D5, D7) | Today queries (due reviews, tasks due, unread mentions); search index + embeddings across projects |
| B2.7 (C6) | Team layer = aggregate of members' private progress |

### Phase 3: Plan and track

| ID | Requirement |
| --- | --- |
| B3.1 (PM1–PM3) | Node kind fields + task fields (assignees, task status, dates, priority, checklist) in the schema and validator; dependency edge rules |
| B3.2 (D4) | Timeline data endpoints (node dates, project dates, exam markers) |
| B3.3 (D6) | Templates storage, built-in templates, "save as template" |
| B3.4 | Spaced repetition scheduling from quiz results (`next_review_at`); quiz generation endpoint |
| B3.5 | "Tasks from notes" AI: extract tasks, owners, dates as task nodes |

### Phase 4: Open up

MCP server (§9.2: `list_projects`, `list_boards`, `get_board_outline`, `get_node`, `search_nodes`, `propose_changes`, `add_comment`; OAuth with per-board scopes), conversation import (§9.3), public read-only links, version snapshots + restore from the op log (C5), Anki/CSV/ICS export endpoints, weekly digest email.

## 4. Non-functional requirements

- **Security:** RLS on every table; role checks server-side; keys encrypted at rest and decrypted only in the gateway; uploaded files treated as data (AI can only act through op tools, AI deletes need explicit confirmation).
- **Cost:** per-user quotas, outline cache, provider prompt caching, small models for small tasks (routing table PRD §8.2). Dashboard of cost per active user from `ai_jobs`.
- **Reliability:** op endpoint is idempotent; background jobs retry with backoff; streaming failures send an error event and keep what was already sent.
- **Quality gate per PR:** server type-checks, contract tests pass, eval set runs on any prompt or model change with results in the PR body.

## 5. Out of scope for Track B

Canvas rendering, editing interactions, views, dashboard layout, preview UI. If the client needs a new field or endpoint, extend C-2/C-3 in a `src/shared` PR that Track A reviews.

## 6. Open items for Track B

- Supabase vs self-hosted (§14 Q6). This PRD assumes Supabase.
- Fastify vs Hono: pick in B0.1.
- Phase-0 persistence is plain op log + snapshot; Yjs comes in phase 2. Keep the op log so version history (C5) can be built from it later.
