# PRD: Track C, AI & Friend

Status: draft. Parent: [PRD v0.2](../PRD.md) §8–9 · [Study Friend](../PRD-study-friend.md) · Split overview: [README](./README.md)
Owner: _TBD (third maintainer)_ · Reviewers: Nathanael Joshua (Track B, for C-4 and migrations), timothydhh (Track A, for C-3)

## 1. Mission

Make the AI **useful, grounded, and safe**. Track C owns everything a model touches: the AI gateway, provider adapters and routing, the map generation pipeline, text extraction from uploaded files, computed layout, the node-level AI actions, the **Friend** conversation engine, embeddings, the MCP server, and the eval sets that prove it all works.

**Success for this track:**
- A student with only a goal, or with slides, gets an accepted map in under 2 minutes (PRD G1, Friend FG1).
- More than 70% of proposed nodes are accepted (PRD §12).
- Friend's "find and point" lands on the right node at least 90% of the time (Friend FG3).
- Every model output is a valid `proposed` batch: it never writes to a board, never picks coordinates (AGENTS.md §4).

## 2. Owns / consumes

| | Item |
| --- | --- |
| **Owns (author)** | C-3 `src/shared/ai.ts` (job requests and NDJSON events, handed over from Track B), `server/src/ai/` (gateway, pipeline, Friend, adapters), `src/shared/layout.ts` (ELK), `src/shared/fixtures/ai/` (recorded streams), the `ai.ts` part of the real client (`src/api/real/ai.ts`: NDJSON parsing), eval sets in `evals/` |
| **Consumes** | C-1 ops and `checkBatch` (Track A); C-4 ports (Track B): `getBoard`, `getFile`, `jobs`, `enqueue`, `providerKey`, `conversations` |
| **Reviews** | C-1 changes (with B), C-4 changes |
| **Must not** | Query the database or Storage directly (use C-4); send a provider key to the browser; emit ops that fail `checkBatch`; let a model choose positions; propose deletes without an explicit-confirmation flag |

## 3. Guarantees the stream must keep

Already promised to Track A in reviews of #33 and #42 and in C-3's header:

1. First event `job`, last event `done` or `error`. **The real client emits `error { code: 'internal', retryable: true }` itself if the response ends without a terminal event** (proxies can cut NDJSON cleanly).
2. **Aborting turns into `error { code: 'cancelled' }`**, never a thrown `AbortError`.
3. Ops use final ids, carry computed positions, and are valid against `baseVersion`.
4. Ops sent before an `error` stay usable.
5. Deletes, when they exist (Reorganize), arrive in their own `ops` event plus a `warning`, so the UI can ask for confirmation.

## 4. Requirements by phase

### Phase 0: Foundation

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| C0.1 | Take over C-3 from Track B; add Friend's additions from Friend §8.1 (`chat` job, `message_*`, `choices` with `multi`, `action` events) | Track A approves; mock AI stream from #24 updated to match |
| C0.2 | `server/src/ai/` skeleton: `createAiRoutes(ports)`, `ModelAdapter` interface, a **fake model adapter** with scripted outputs | Unit tests run with no network and no API key |
| C0.3 | C-4 agreed with Track B; in-memory ports fake | All C tests use the fake |
| C0.4 | Eval harness skeleton (`evals/`): run a set, score, print a table | `npm run eval` works with the fake model |
| C0.5 | Three recorded NDJSON fixtures for Track A (map generation, expand node, Friend chat) | Track A builds the preview and chat UI against them |

### Phase 1: Make maps fast

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| C1.1 (§8.2) | **AI gateway**: quota check (via B's hook), context builder (selected subgraph + cluster summary + relevant chunks), router, one provider adapter, Zod-validated structured output | Swapping providers is config only; keys never reach the browser |
| C1.2 (§8.3 step 1) | **Extraction**: text from PDF (pdf.js) and slides, chunking with page refs, as a queued job (B1.4) | 50-page PDF extracted in the background; chunks keep page numbers |
| C1.3 (§8.3 steps 2–4) | **Outline → connect → validate**: hierarchical outline, typed edges from the fixed vocabulary, `checkBatch`, drop bad edges, break prerequisite cycles, dedupe within the generation, one retry with errors fed back | Output always passes `checkBatch` |
| C1.4 (§8.3 step 5) | **Layout** with ELK in `src/shared/layout.ts`: layered inside each box, then pack boxes; also used by Track A's auto-layout (T9) | Same input → same positions; no overlaps |
| C1.5 (§8.3 step 6) | **Streaming**: model output turned into ops as it arrives, per C-3 | First node visible in < 10 s on the sample PDF |
| C1.6 (§8.3 step 7) | **Grounding**: every node from a file carries `sources: [{ fileId, page }]` | 100% of file-derived nodes have a source |
| C1.7 (§8.4) | **Expand node** (deeper, example, analogy) with subgraph context | Arrives as a proposal |
| C1.8 | **Markdown import** (headings → boxes, bullets → nodes), no model needed | Valid proposed batch |
| C1.9 (§8.5) | `ai_jobs` records (model, tokens, cost, latency, outcome) through the `jobs` port; outline cache by file hash + prompt version | Regenerating the same PDF costs nothing |
| C1.10 (§8.5) | **Eval set v1**: ~20 real syllabi/decks/briefs, scored on schema validity, node count, duplicate rate, edge sanity; used to pick the first provider (§14 Q3) | One command; results pasted into every prompt/model PR |
| C1.11 | **Friend engine** (Friend FR2, FR3, FR6): `chat` job with the tool set in Friend §7.2, adaptive clarification (ask only when needed, max 3, single/multi-select chips), goal → starter map via the pipeline, conversation memory through the `conversations` port | A goal sentence becomes an accepted starter map within 3 turns on the eval set |
| C1.12 | **Find and point** (Friend FR5): `search_board` tool (keyword now, embeddings in phase 2), ranked matches, `focus` / `highlight` actions | ≥ 90% top-1 on the find-query eval set |

### Phase 2: Work together

| ID | Requirement |
| --- | --- |
| C2.1 (§9.1) | Second provider adapter, per-task model routing, BYOK test-connection (keys via the `providerKey` port) |
| C2.2 (D7) | Embeddings for search and "related nodes"; feeds B's search index through a port |
| C2.3 | Friend FR7–FR10: what next, explain from chat, quiz in chat, upload mid-chat and merge |
| C2.4 | Screenshot input (vision model, OCR fallback); technical-term menu endpoints (explain / more / compare / related) |
| C2.5 | Source handling: uploaded material is primary; discrepancy handling that explains and asks, never silently overrides course material |

### Phase 3: Plan and track

| ID | Requirement |
| --- | --- |
| C3.1 | Quiz generation (formats, difficulty suggestion, scope); results go to B for scheduling |
| C3.2 | Tasks from notes: tasks, owners, dates as task nodes |
| C3.3 | Concept matching against existing nodes with confidence tiers; never auto-merge |
| C3.4 | Friend FR13: long-term memory summary |

### Phase 4: Open up

| ID | Requirement |
| --- | --- |
| C4.1 (§9.2) | MCP server tools (`list_projects`, `get_board_outline`, `get_node`, `search_nodes`, `propose_changes`, `add_comment`) on top of B's OAuth scopes; all writes are proposals |
| C4.2 (§9.3) | Conversation import (shared ChatGPT/Claude links or text) → proposed map |
| C4.3 | Friend in study groups (FR14) |

## 5. Non-functional requirements

- **Safety:** uploaded files and board text are data, never instructions; the model acts only through tools; AI deletes need explicit confirmation.
- **Cost:** small models for small tasks, prompt caching, outline cache, quotas; cost per active user visible from `ai_jobs`.
- **Determinism where it matters:** layout and validation are deterministic; tests use the fake adapter.
- **Quality gate per PR:** type-check, unit tests on the fake adapter, and for prompt or model changes an eval run with before/after numbers in the PR body.

## 6. Out of scope for Track C

UI of any kind (Track A); database schema, auth, storage, sync, and HTTP plumbing (Track B). Need a table, column, port, or route? Open a `handoff` for Track B.

## 7. Open items for Track C

- First provider (PRD §14 Q3): decide from eval set v1.
- Free-tier quota per user (§14 Q2), together with Track B's quota hook.
- Friend's final name and persona (Friend §13 Q1–Q2).
