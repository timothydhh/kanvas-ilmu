# Implementation Plan

## Overview

A3.3 (PM4, PM5): a kanban "board" view and a "list" view of the same board, switchable alongside the canvas. All three read one `ViewGraph` and write through `BoardStore.commit`. Pure Track A work, no `src/shared/` change, no backend. Grouping and sorting are pure, tested functions; the views are thin components; status edits reuse the existing commit path.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2", "3"] },
    { "id": 2, "tasks": ["4"] },
    { "id": 3, "tasks": ["5"] }
  ]
}
```

- Wave 0: Task 1 (pure helpers + tests) lands first; the components import it.
- Wave 1: Tasks 2 (kanban component) and 3 (list component) depend only on Task 1 and are independent of each other.
- Wave 2: Task 4 wires the view switch and both components into `BoardCanvas`.
- Wave 3: Task 5 runs the quality gate and opens the PR.

## Tasks

- [x] 1. Add pure board/list view helpers with tests
  - Create `src/canvas/boardViews.ts` exporting `KANBAN_STATUSES`, `cardStatus`, `groupKanban`, `listRows`, `sortRows`, and the `KanbanColumn`, `KanbanGroup`, `ListRow`, `ListSortKey`, `SortDir` types. `groupKanban` buckets task/milestone nodes by status (absent = todo) then groups by cluster with a loose group; `listRows` returns one row per node with resolved display fields and a `blocked` flag from the passed `blockedIds`; `sortRows` is a stable sort returning a new array.
  - Create `src/canvas/boardViews.test.ts` covering kanban kind filter, status partition (incl. absent = todo), cluster grouping with loose group, column counts, one list row per node, blocked mirroring, status-label source, stable asc/desc sort, and no mutation of inputs.
  - _Requirements: 2.1, 2.2, 2.3, 2.5, 3.1, 3.2, 3.3, 3.5, 4.3, 4.4, 5.1_
  - _Design: Components and Interfaces → `src/canvas/boardViews.ts`; Correctness Properties 1–7_

- [x] 2. Build the kanban board component
  - Create `src/canvas/BoardKanban.tsx` taking `columns`, `canEdit`, `blockedIds`, `onOpen`, `onSetStatus`. Render the four status columns with counts, cluster groups within each, and cards showing title/type/priority/due date and a blocked indicator. A card activates the brief via `onOpen`; when `canEdit`, a status control calls `onSetStatus`. Hide the status control for viewers.
  - Add kanban styles to `src/canvas/board-views.css`.
  - _Requirements: 2.4, 2.6, 2.7, 2.8_
  - _Design: Components and Interfaces → `src/canvas/BoardKanban.tsx`_

- [x] 3. Build the list table component
  - Create `src/canvas/BoardList.tsx` taking `rows`, `sortKey`, `sortDir`, `onSort`, `onOpen`. Render a semantic `<table>` with sortable `<th>` buttons (with `aria-sort`) for title, kind, cluster, status, priority, due date, and a `<tbody>` of rows; empty cells where a field is absent; a blocked indicator on blocked rows. Activating a row calls `onOpen`. Read-only beyond opening the brief.
  - Add list-table styles to `src/canvas/board-views.css`.
  - _Requirements: 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_
  - _Design: Components and Interfaces → `src/canvas/BoardList.tsx`_

- [x] 4. Wire the view switch into the board
  - In `src/App.tsx` `BoardCanvas`, add `boardView` state defaulting to `canvas`, a switcher control (canvas / board / list), and memoized `groupKanban(graph)` and list rows (blocked from `blockedTaskIds(graph)`).
  - Render the canvas for `canvas`, `BoardKanban` for `board`, `BoardList` for `list`; do not mount the canvas DOM while another view is active. Pass `onOpen={openBrief}`, `canEdit`, and `onSetStatus(id, s)` committing one `update_node` with `fields.taskStatus` via `run`. Keep list sort state in `BoardCanvas` and pass `onSort`.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.6, 4.1, 4.2_
  - _Design: Components and Interfaces → `src/App.tsx` (BoardCanvas); Architecture_

- [x] 5. Run the quality gate and open the PR
  - Run `npm run lint`, `npm test`, `npm run build` at the repo root until green; confirm no file under `src/shared/` changed.
  - Commit on a `feat/A3.3-*` branch with a Conventional Commit, push, open one PR titled with the A3.3 id, labels `track:canvas`, `agent:kiro`, `P1`, reviewer `nathanaeljs23`, with a "Decisions to check" note covering the three open questions (drag-and-drop, deep-linking, bulk edit).
  - _Requirements: 5.2, 5.3, 5.4_
  - _Design: Steering & Standards_

## Notes

- Test-first: Task 1 lands the pure helpers with tests before any component consumes them, matching A3.1/A3.2.
- No shared-contract change, so the server suite is not required and no cross-track review is triggered.
- Drag-and-drop between columns, view deep-linking, and multi-row bulk edits are intentionally deferred (design open questions) to keep A3.3 shippable.
