# Work split: three tracks, four contracts

Status: draft. Derived from [PRD v0.2](../PRD.md) §11, [Study Friend](../PRD-study-friend.md), and the two-track split it replaces.
Owners: **Track A** = timothydhh · **Track B** = Nathanael Joshua · **Track C** = @nicklj22

The work is split into three tracks. Each person owns one track, ships against its PRD, and reviews the PRs of the tracks they share a contract with.

| Track | PRD | Owns |
| --- | --- | --- |
| **A: Canvas & UX** | [PRD-track-a-canvas-ux.md](./PRD-track-a-canvas-ux.md) | Everything the user sees and touches in the browser: canvas editing, toolbar, undo/redo, views, dashboard, AI prompt and proposal preview UI, Friend chat UI |
| **B: Backend & Platform** | [PRD-track-b-backend-ai.md](./PRD-track-b-backend-ai.md) | The server and its data: auth, database + RLS, op persistence, sharing, files and storage, job queue, real-time sync, comments, search index, exports, deployment |
| **C: AI & Friend** | [PRD-track-c-ai-friend.md](./PRD-track-c-ai-friend.md) | Everything a model touches: AI gateway, provider adapters and BYOK routing, map generation pipeline, file text extraction, layout, expand/quiz/tasks-from-notes, the Friend conversation engine, embeddings, MCP, eval sets |

## 0. Why three, and why this line

With two tracks, Track B carried both the whole backend and the whole AI side, while Track A already has two agents. The cleanest seam inside Track B is **"does a model touch it?"**:

- **Backend & Platform (B)** is deterministic infrastructure: data in, data out, permissions, storage, sync. It is tested with fixtures and the database.
- **AI & Friend (C)** is everything probabilistic: prompts, models, providers, ranking, evaluation. It is tested with eval sets and a fake model.

They run in **one server process** (`server/`), so there is no new service to deploy. Track C's code lives in `server/src/ai/` and talks to the rest of the server only through contract **C-4** (below).

Track B's PRD keeps its file name (`PRD-track-b-backend-ai.md`) so existing links keep working; its content is now Backend & Platform only.

## 1. The contracts

The tracks only meet at **four shared contracts**. As long as these are stable, nobody waits for anybody.

| Contract | File | What it is | Author | Reviewers |
| --- | --- | --- | --- | --- |
| **C-1 Graph model + ops** | `src/shared/types.ts`, `src/shared/ops.ts` | `BoardSnapshot`, nodes, edges, `Op`, `OpBatch`, `applyOps`, `invertOps`, `validateBatch` | A | B, C |
| **C-2 API client interface** | `src/shared/api.ts` | Every backend call the app makes (projects, boards, ops, files, sharing, search…). A ships the mock, B ships the real client | B | A |
| **C-3 AI jobs + stream** | `src/shared/ai.ts` | AI job requests and the NDJSON event stream (ops, progress, messages, actions, errors) | **C** | A, B |
| **C-4 AI ports** _(new)_ | `server/src/ai/ports.ts` | What the AI module needs from the server: read a board as a user, read a file's bytes, record and update `ai_jobs`, enqueue background work, get a decrypted provider key, store conversations | B | C |

Change rules:

- Any PR touching a contract needs approval from its author track **and** every reviewer track. `CODEOWNERS` requests all of them, but GitHub only requires one, so the author waits for each reviewer track before merging.
- Additive changes (new optional field, new op, new event, new port method) are cheap. Renames or removals need a migration note in the PR.
- Ops are versioned (`OP_SCHEMA_VERSION`); C-3 events are additive only.

### How C-3 and C-4 fit together

```
Browser (A)                       server/ (B core)                      server/src/ai/ (C)
───────────                       ────────────────                      ──────────────────
ai.run(request) ──NDJSON──►  POST /ai/jobs  (auth, quota hook) ──►  createAiRoutes(ports)
                                  │                                      │  gateway, pipeline, Friend
                                  │◄──────── C-4 ports ───────────────────┤  (reads boards/files, writes
                                  │  getBoard · getFile · jobs ·          │   ai_jobs, enqueues work)
                                  │  enqueue · providerKey · convos       │
                             ◄──────────────── C-3 events ────────────────┘
```

B mounts C's routes and implements the ports; C never imports B's database code directly. C tests against an in-memory ports fake, B tests the ports against PGlite.

## 2. Phase map: who does what

Feature IDs refer to PRD v0.2 §5, Study Friend §6 (FR), and the track PRDs.

| Phase | Track A: Canvas & UX | Track B: Backend & Platform | Track C: AI & Friend | Integration point |
| --- | --- | --- | --- | --- |
| **0 Foundation** | Op engine, undo/redo, save indicator, login, dashboard, settings and sharing UI, on the mock API | Auth, schema + RLS, op persistence, projects / folders / sharing API, C-2 contract tests, staging deploy | C-3 handover, `server/src/ai/` skeleton, C-4 draft with B, fake model adapter, eval harness skeleton | Log in, create a project, edit, refresh, nothing lost, share |
| **1 Make maps fast** | Toolbar + editing, AI prompt UI, **proposal preview**, Friend chat panel, upload UI | Real C-2 client, board routes, file upload + storage + thumbnails, job queue, `ai_jobs` + conversation tables, C-4 implementation | AI gateway (one provider), map pipeline (extract → outline → connect → validate → layout → stream), expand node, Markdown import, **Friend engine** (FR2, FR3, FR5, FR6), eval set v1 | Upload slides or tell Friend a goal → map streams in → accept → saved, under 2 min |
| **2 Work together** | Live cursors, comments UI, BYOK settings page, search UI, T7–T12 | Yjs + Hocuspocus sync, presence, comments + mentions, BYOK key storage (encryption), search index + endpoint, team layer, Today queries | Second provider + per-task routing, BYOK test-connection, embeddings for search and "related", Friend FR7–FR10 (what next, explain, quiz in chat, upload mid-chat) | Two people edit live; BYOK works for 2 providers |
| **3 Plan and track** | PM views, timeline, templates UI, review queue | Task fields + migrations, timeline endpoints, template storage, spaced-repetition scheduling | Quiz generation, tasks from notes, concept matching (LX7), Friend FR13 long-term memory | A study group and a project team plan on one canvas |
| **4 Open up** | Exports, public view, tablet, version history UI | Public links, version snapshots, export endpoints, digest email, OAuth scopes for MCP | MCP server tools, conversation import, Friend in study groups (FR14) | Boards reachable from Claude / ChatGPT via MCP |

## 3. Dependencies between tracks

Everyone builds against a fake of the track they depend on, so nobody blocks:

- A builds against the **mock API** (C-2) and **recorded NDJSON streams** (C-3 fixtures from C).
- C builds against an **in-memory C-4 fake** and a **fake model adapter** (deterministic outputs).
- B tests C-2 against the mock (contract tests) and C-4 against PGlite.

The real handoffs:

| When | From → To | What |
| --- | --- | --- |
| Week 1 of the split | B → C | C-4 draft (`ports.ts`) and an in-memory fake |
| Week 1 of the split | C → A | 3 recorded NDJSON fixtures (map generation, expand, Friend chat) in `src/shared/fixtures/ai/` |
| End of phase 0 | B → A, C | Real API on staging; `/ai/jobs` mounted with C's routes behind auth |
| Mid phase 1 | C → A | Map generation and Friend streaming on staging with a fixed sample PDF and goal |
| Mid phase 1 | A → C | Proposal preview and chat panel ready to receive the stream |
| Phase 2 start | B → A | Hocuspocus running; Yjs-backed `BoardStore` provider |

## 4. Onboarding the third maintainer (Track C)

1. ~~Add their GitHub handle here, in `AGENTS.md` §2, and in `.github/CODEOWNERS` for `src/shared/ai.ts` and `server/src/ai/`.~~ Done: @nicklj22.
2. ~~Create the labels `track:ai` and `track:backend`.~~ Done. Move open AI issues to `track:ai`; `track:backend-ai` is retired.
3. Hand over C-3 (`src/shared/ai.ts`): B stays a reviewer.
4. Agree C-4 with B in week 1 and merge it with an in-memory fake.
5. Their agent (if any) follows `AGENTS.md` like the others.

## 5. Process

- Branches `feat/<ID>-<short>`, one requirement ID per PR, Conventional Commits (AGENTS.md §6).
- Reviews: a PR is reviewed by **the owner of every contract it touches**; otherwise by any other track. 24-hour turnaround.
- Requests across tracks go in `handoff` issues with the target track's label (AGENTS.md §7).
- Sync twice a week, 15 minutes, all three: what merged, what's blocked, does any contract need to change.
- A phase is done only when its integration point works on staging.

## 6. Assumptions

- Backend on Supabase, kept behind our server (decision 0001). One project has many boards. API keys stored server-side.
- The first AI provider is picked by Track C from the eval set in phase 1 (PRD §14 Q3).
- UI strings go through the i18n helper.
