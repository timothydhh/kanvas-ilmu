# Implementation Plan

## Overview

A3.2 (PM3): a derived "blocked" state for task/milestone nodes and its badge on the canvas, in the node brief, and in Quick Look, plus clearer dependency wording. Pure Track A work, no `src/shared/` change, no backend. The derivation is a pure, tested function; the rest is wiring and styles.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2", "3", "4", "5"] },
    { "id": 2, "tasks": ["6"] }
  ]
}
```

- Wave 1: Task 1 (the pure derivation) lands first; everything imports `blocked.ts`.
- Wave 2: Tasks 2–5 each depend only on Task 1 and are independent of each other.
- Wave 3: Task 6 (quality gate + PR) depends on Tasks 2–5.

## Tasks

- [x] 1. Add the pure blocked-state derivation with tests
  - Create `src/canvas/blocked.ts` exporting `isSatisfiedBlocker`, `blockedTaskIds(graph)`, `blockersOf(graph, id)`, and the `BlockerInfo` type, reading only `ViewNode.kind`, `ViewNode.fields?.taskStatus`, and `ViewEdge.label` from the existing `ViewGraph`.
  - Create `src/canvas/blocked.test.ts` covering: unfinished blocker blocks, done blocker clears, no blocker clears, `blocks` into a concept/note produces no entry, a blocker with no `taskStatus` still blocks, multiple blockers clear only when all are done, dangling edges are ignored, and `blockersOf` returns correct `satisfied` flags. Add a case that a cycling pair of `blocks` edges is rejected by `checkBatch` with a `cycle` error.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 3.2, 4.2, 4.3, 5.1_
  - _Design: Components and Interfaces → `src/canvas/blocked.ts`; Correctness Properties 1–7_

- [x] 2. Show the blocked badge on the node card
  - In `src/App.tsx`, add `const blockedIds = useMemo(() => blockedTaskIds(graph), [graph])` beside `coverage`.
  - Render a `node-blocked` badge inside `.node-head` when `blockedIds.has(n.id)`, after the status dot and type.
  - Add `.node-blocked` styles (compact red pill, no animation so reduced-motion is satisfied).
  - _Requirements: 2.1, 2.2, 2.3, 2.4_
  - _Design: Components and Interfaces → `src/App.tsx`; Styles_

- [x] 3. Add the blocked badge and "Blocked by" summary to the node brief
  - Add optional props `blocked?: boolean` and `blockers?: BlockerInfo[]` to `NodeBrief`.
  - Render a `chip-blocked` chip in the header when `blocked`; render a "Blocked by" section listing each blocker's title and task status (struck-through when satisfied) when `blockers` is non-empty, and hide it when empty. Clicking a blocker calls the existing `onFocusNode`.
  - Wire `App.tsx` to pass `blocked={blockedIds.has(briefNode.id)}` and `blockers={blockersOf(graph, briefNode.id)}`.
  - Add `.chip-blocked` and "Blocked by" list styles.
  - _Requirements: 3.1, 3.2, 3.3, 3.5_
  - _Design: Components and Interfaces → `src/NodeBrief.tsx`_

- [x] 4. Add the blocked badge to Quick Look
  - Add optional prop `blocked?: boolean` to `QuickLook`; render a `chip-blocked` in `.ql-meta` when true (read-only).
  - Wire `App.tsx` to pass `blocked={blockedIds.has(n.id)}` to the Quick Look instance.
  - _Requirements: 3.4_
  - _Design: Components and Interfaces → `src/canvas/QuickLook.tsx`_

- [x] 5. Make dependency direction read clearly in the connections list
  - In the brief's connections wording, map a `blocks` label to "blocks" on an outgoing edge and "blocked by" on an incoming edge (display text only, no data change), in `connectionsOf` / `briefConnections`.
  - Confirm the connector tool's `blocks` option already creates the edge and that a cycle shows the existing error toast; no code change expected beyond verifying behavior.
  - _Requirements: 4.1, 4.2, 4.4, 4.5_
  - _Design: Components and Interfaces → `src/App.tsx`; Error Handling_

- [x] 6. Run the quality gate and open the PR
  - Run `npm run lint`, `npm test`, and `npm run build` at the repo root until all pass; confirm no file under `src/shared/` changed.
  - Commit on a `feat/A3.2-*` branch with a Conventional Commit, push, and open one PR titled with the A3.2 id, labels `track:canvas`, `agent:kiro`, `P1`, reviewer `nathanaeljs23`, with a "Decisions to check" note on the two open questions from the design.
  - _Requirements: 5.2, 5.3, 5.4_
  - _Design: Steering & Standards_

## Notes

- Test-first: Task 1 ships the derivation with its unit tests before any UI consumes it, matching how A3.1's `NodeFieldsEditor` logic was tested without adding RTL/jsdom.
- No shared-contract change, so the server test suite is not required and no cross-track review is triggered.
- The derived blocked state is intentionally separate from a hand-set `fields.taskStatus = 'blocked'` (see design Open Question 1); revisit only if the team asks for a single combined badge.
