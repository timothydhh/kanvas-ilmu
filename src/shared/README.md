# `src/shared`: contracts between the three tracks

See [docs/work-split/README.md](../../docs/work-split/README.md) for the full split.

| File | Contract | Author | Reviewer |
| --- | --- | --- | --- |
| `types.ts` | C-1 graph model (boards, clusters, nodes, edges) | Track A (timothydhh) | Track B, Track C |
| `ops.ts` | C-1 op format + `applyOps` / `invertOps` / `validateBatch` | Track A (timothydhh) | Track B, Track C |
| `api.ts` | C-2 `KanvasApi`: every backend call the app makes | Track B (Nathanael Joshua) | Track A |
| `ai.ts` | C-3 AI job requests + NDJSON stream events | Track C (nicklj22) | Track A, Track B |
| `layout.ts` | Board layout for AI proposals and the preview (shared code, not a contract) | Track C | Track A |

`types.ts` and `ops.ts` are starter drafts so the other files compile. Track A owns them from here.

## Rules

- Code here is imported by both the browser app and the server. No React, no DOM-only APIs, no Node-only APIs.
- Any change needs approval from the author track and every reviewer track (see AGENTS.md §4).
- Additive changes (new optional field, new op, new event type) are fine. Renames and removals need a migration note in the PR. Breaking op changes bump `OP_SCHEMA_VERSION`.
- The prototype's `src/types.ts` is the UI model for now. Track A migrates the app onto these types in phase 0 (A0.1).
