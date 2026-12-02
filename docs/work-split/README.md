# Work split: two tracks, one contract

Status: draft. Derived from [PRD v0.2](../PRD.md) §11.
Owners: **Track A** = timothydhh · **Track B** = Nathanael Joshua

The product PRD is split into two track PRDs. Each person owns one, ships against it, and reviews the other's PRs.

| Track | PRD | Owns |
| --- | --- | --- |
| **A: Canvas & UX** | [PRD-track-a-canvas-ux.md](./PRD-track-a-canvas-ux.md) | Everything the user sees and touches in the browser: canvas editing, toolbar, undo/redo, views, dashboard UI, AI preview UI |
| **B: Backend & AI** | [PRD-track-b-backend-ai.md](./PRD-track-b-backend-ai.md) | Everything behind the API: auth, database, sync server, AI gateway, map generation, imports, connectors, MCP |

## 1. The rule that makes this work

The two tracks only meet at **three shared contracts**. As long as these are stable, neither person waits for the other.

| Contract | File | What it is | Author | Reviewer |
| --- | --- | --- | --- | --- |
| **C-1 Graph model + ops** | `src/shared/types.ts`, `src/shared/ops.ts` | `Cluster`, `GraphNode`, `GraphEdge`, `NodeKind`, `Op`, `OpBatch`, `applyOps`, `invertOps`, `validateBatch` (PRD §7.1) | A | B |
| **C-2 API client interface** | `src/shared/api.ts` | TypeScript interface for every backend call (projects, boards, ops, files, AI, sharing). A ships a **mock** implementation; B ships the **real** one | B | A |
| **C-3 AI proposal stream** | `src/shared/ai.ts` | Request types for AI jobs and the streamed event format (NDJSON of ops, progress, errors, usage) | B | A |

Change rule:

- Any PR touching `src/shared/` needs approval from **both** people (enforce with `CODEOWNERS`).
- Additive changes (new optional field, new op type) are cheap. Renames or removals need a short note in the PR on how the other side migrates.
- Ops are versioned: `OpBatch.schemaVersion`. Bump it on breaking changes.

## 2. Week 1: joint kickoff (both people)

Nothing else starts until these exist on `main`:

1. Merge PR #1 (current prototype) so all branches start from it.
2. C-1 drafted by A, C-2 and C-3 drafted by B, both reviewed. Merged as `chore/shared-contracts`.
3. `CODEOWNERS` for `src/shared/`.
4. GitHub labels `track:canvas`, `track:backend-ai`, `P0`/`P1`/`P2`; one milestone per phase; one issue per feature ID.
5. Decide: Supabase vs self-hosted (§14 Q6). This blocks phase 0. (Track owners, §14 Q8, are settled above.)

## 3. Phase map: who does what

Feature IDs refer to [PRD v0.2](../PRD.md) §5. "UI" = Track A, "API" = Track B.

| Phase | Track A: Canvas & UX | Track B: Backend & AI | Integration point (end of phase) |
| --- | --- | --- | --- |
| **0 Foundation** | Client op engine (F3), undo/redo (F4), save-state indicator (F5 UI), login screens, dashboard + folders + project cards + settings UI (D1, D2, D8, C1 UI) on the mock API | Auth (F1), Postgres schema + RLS (F2), op batch persistence + board snapshot (F3 server), autosave endpoint (F5), projects/folders/sharing API (D1, D8, C1) | Swap mock → real API. Log in, create project, edit, refresh, nothing lost, share with each other |
| **1 Make maps fast** | Toolbar + editing (T1–T6), AI prompt UI, **proposal preview** (ghost nodes, accept all / per box / reject), upload + import UI, real AI shortcuts in the node brief | AI gateway with one provider, map generation pipeline (ingest → outline → connect → validate → ELK layout → stream), expand-node endpoints, Markdown/PDF import, `ai_jobs` logging, eval set v1 | Upload slides → see map stream in → accept → saved. Under 2 min |
| **2 Work together** | Live cursors + follow mode (C3), comments UI (C4), chat panel, BYOK settings page, recent/pinned (D3), Today panel (D5), search UI (D7), T7–T12 | Yjs + Hocuspocus sync (C2) + presence, comments + mentions API, chat with op tools, BYOK key storage + 2nd provider (§9.1), search index + embeddings (D7), Today queries (D5), team layer aggregation (C6) | Two people edit one board live. BYOK works for 2 providers |
| **3 Plan and track** | Node kinds UI (PM1–PM2), dependency badges (PM3), board + list views (PM4–PM5), canvas filters (PM7), timeline (D4), templates UI (D6), review queue UI | Node kind fields + migrations, templates storage (D6), spaced-repetition scheduling, timeline data endpoints, "tasks from notes" AI | A study group plans an exam and a team plans a project on one canvas |
| **4 Open up** | Exports (PNG/SVG/PDF/MD), public read-only view, tablet touch, offline indicator, version history UI | MCP server (§9.2), conversation import (§9.3), public links, version snapshots (C5), Anki/CSV/ICS export endpoints | Board reachable from Claude/ChatGPT via MCP |

## 4. Dependencies between tracks

A never waits for B because A builds against the mock (C-2). B never waits for A because B tests against the shared validator and fixtures (C-1). The real dependencies are only these handoffs:

| When | B → A | A → B |
| --- | --- | --- |
| Week 1 | C-2, C-3 drafts | C-1 draft (ops + validator) |
| End of phase 0 | Real API deployed to a staging URL | Op engine in `src/shared` (B reuses `applyOps` server-side for snapshots) |
| Mid phase 1 | Map generation streaming on staging with a fixed sample PDF | Proposal preview UI ready to receive the stream |
| Phase 2 start | Hocuspocus server running | Board state moved behind a store interface so it can be backed by Yjs (do this in phase 0 to make it easy) |

## 5. Process

- Branches: `feat/<id>-<short>` e.g. `feat/T3-tab-enter-nodes`. One feature ID per PR where possible.
- The other person reviews every PR. Aim for a 24-hour review turnaround.
- Sync twice a week (15 min): what merged, what's blocked, does any contract need changing.
- A phase is done only when its integration point (table §3) works on staging. Don't start the next phase before that (PRD §13).
- Shared fixtures in `src/shared/fixtures/` (sample boards, sample AI output) are used by both sides' tests.

## 6. Assumptions until §14 is answered

These are the defaults both track PRDs assume. Change them here if the answers differ.

- Backend on Supabase (Q6). One project has many boards (Q7). API keys stored server-side by default (Q4).
- First AI provider is picked by B from the eval set in phase 1 (Q3).
- UI strings go through a translation helper from phase 0 even if only English ships (Q5), because adding it later is expensive.
