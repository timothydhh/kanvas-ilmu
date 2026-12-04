# Design Document

## Overview

A3.3 adds two alternate presentations of an open board, a kanban "board" view and a "list" view, next to the existing canvas. A view switch lives on the board; the three views read the same `ViewGraph` and write through the same `BoardStore.commit`. No shared-contract change, no backend.

The work is:

1. A `Board_View_Mode` state and a small switcher in `BoardCanvas` (`src/App.tsx`).
2. Pure grouping/sorting helpers in `src/canvas/boardViews.ts`, unit tested.
3. A `BoardKanban` component (`src/canvas/BoardKanban.tsx`) that renders columns and cards from those helpers.
4. A `BoardList` component (`src/canvas/BoardList.tsx`) rendering a sortable semantic table.
5. Both views open the existing brief on activate and commit task-status changes via the existing `run`/`store.commit` path.

## Steering & Standards

- TypeScript strict; no `any`. Match each file's style (`AGENTS.md` §8).
- New logic ships with Vitest tests in the `src/**/*.test.ts` style; no RTL/jsdom. Testable logic lives in pure functions (`boardViews.ts`), as A3.1/A3.2 did.
- No change under `src/shared/`, so no cross-track contract review (`AGENTS.md` §4).
- One PR, id A3.3, labels `track:canvas`, `agent:kiro`, `P1` (`AGENTS.md` §6).
- Performance: the kanban and list are not the camera loop; they render from a memoized derivation and do not touch `useCanvasCamera`. The canvas is unmounted (or hidden) while another view is active, so the 60 fps canvas budget is unaffected.

## Architecture

```
BoardStore ──► toViewGraph ──► ViewGraph (nodes, edges, clusters)
                                   │
          boardViews.ts (pure): groupKanban(graph, blockedIds)
                                 sortRows(rows, key, dir)
                                 listRows(graph, blockedIds)
                                   │
   BoardCanvas (App.tsx) holds boardView: 'canvas' | 'board' | 'list'
        ├─ 'canvas' → existing canvas (unchanged)
        ├─ 'board'  → <BoardKanban columns onSetStatus onOpen canEdit />
        └─ 'list'   → <BoardList rows sort onSort onOpen />
                                   │
   edits → run([{ op:'update_node', id, patch:{ fields:{ taskStatus } } }]) → store.commit
   open  → openBrief(id)  (existing)
```

## Key design decisions

### Decision: a view mode on the board, not a new route

**Context.** PM4/PM5 are "the same nodes" seen differently; the board already loads once in `BoardView`.
**Decision.** Add `boardView` UI state inside `BoardCanvas`. The route stays `/board/:id`. The switcher sets the mode; the store, progress, and comments stay mounted so switching is instant and loses nothing.
**Consequence.** No router change (`src/app/router.ts` untouched). Deep-linking to a specific view is not supported in A3.3 (open question 2); easy to add later via a query param.

### Decision: all three views read one ViewGraph and write through the store

**Context.** The canvas already derives everything from `toViewGraph` and commits ops.
**Decision.** The kanban and list derive from the same `graph` memo and commit the same `update_node` ops via the existing `run` helper. No parallel state.
**Consequence.** Requirement 4 holds by construction: a change in any view shows in the others on the next render, and nothing bypasses `validateBatch`.

### Decision: status change by control, drag-and-drop deferred

**Context.** A kanban invites drag-between-columns, but DnD with pointer capture, autoscroll, and touch is a large, separate effort and risks the canvas's pointer model.
**Decision.** In A3.3 a card changes status through a small status control on the card (a menu or segmented control), committing one `update_node`. Drag-and-drop between columns is out of scope and listed as open question 1.
**Consequence.** Smaller, testable, and accessible; DnD can be added later without reworking the data path.

### Decision: kanban shows only task-bearing nodes; list shows all nodes

**Context.** PM4 is a kanban "by status"; only task/milestone nodes have task status. PM5 is a general table.
**Decision.** `groupKanban` includes only `task`/`milestone` nodes, bucketed by `taskStatus` (absent = To do). `listRows` includes every node, showing task status for task nodes and mastery status otherwise (per PRD §5.3).
**Consequence.** Concept/note/file/link nodes appear in the list but not the kanban, matching the PRD.

## Components and Interfaces

### `src/canvas/boardViews.ts` (new, pure)

```ts
import type { TaskStatus } from '../shared/types'
import type { ViewGraph, ViewNode } from '../types'

export const KANBAN_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'blocked', 'done']
const TASK_KINDS = new Set(['task', 'milestone'])

/** A card's status bucket: its taskStatus, or 'todo' when absent. */
export function cardStatus(n: ViewNode): TaskStatus {
  return n.fields?.taskStatus ?? 'todo'
}

export interface KanbanGroup { clusterId: string; clusterName: string; cards: ViewNode[] }
export interface KanbanColumn { status: TaskStatus; groups: KanbanGroup[]; count: number }

/** Task/milestone nodes bucketed by status, then grouped by cluster (loose nodes last). Pure. */
export function groupKanban(graph: ViewGraph): KanbanColumn[] { /* ... */ }

export type ListSortKey = 'title' | 'kind' | 'cluster' | 'status' | 'priority' | 'dueDate'
export type SortDir = 'asc' | 'desc'

export interface ListRow {
  node: ViewNode
  clusterName: string
  statusLabel: string
  priority?: string
  dueDate?: string
  blocked: boolean
}

/** One row per node, with display fields resolved. Pure. */
export function listRows(graph: ViewGraph, blockedIds: ReadonlySet<string>): ListRow[] { /* ... */ }

/** Stable sort of rows by a column and direction. Pure; returns a new array. */
export function sortRows(rows: ListRow[], key: ListSortKey, dir: SortDir): ListRow[] { /* ... */ }
```

Blocked state comes from `blockedTaskIds(graph)` (A3.2), passed in so the module stays pure and does not re-import derivation logic differently (Requirement 4.3).

### `src/App.tsx` (BoardCanvas)

- Add `const [boardView, setBoardView] = useState<'canvas' | 'board' | 'list'>('canvas')`.
- Add a small switcher in the header/toolbar area (three buttons; `canvas` is default).
- Memoize `const kanban = useMemo(() => groupKanban(graph), [graph])` and the list rows.
- Render: when `boardView === 'canvas'` the existing canvas; when `'board'` `<BoardKanban .../>`; when `'list'` `<BoardList .../>`. The canvas DOM is not rendered while another view is active (keeps the camera loop idle).
- Pass `canEdit`, an `onOpen={openBrief}` callback, and an `onSetStatus(id, status)` that calls `run([{ op:'update_node', id, patch:{ fields:{ taskStatus: status } } }])`.

### `src/canvas/BoardKanban.tsx` (new)

- Props: `{ columns: KanbanColumn[]; canEdit: boolean; onOpen: (id: string) => void; onSetStatus: (id: string, s: TaskStatus) => void; blockedIds: ReadonlySet<string> }`.
- Renders the four columns with counts; within each, the cluster groups and their cards. A card shows title, type, priority, due date, a blocked indicator when `blockedIds.has(id)`, and (when `canEdit`) a status control to move it. Activating a card calls `onOpen`.

### `src/canvas/BoardList.tsx` (new)

- Props: `{ rows: ListRow[]; sortKey: ListSortKey; sortDir: SortDir; onSort: (k: ListSortKey) => void; onOpen: (id: string) => void }`.
- Renders a `<table>` with a `<thead>` of sortable `<th>` buttons (with `aria-sort`) and a `<tbody>` of rows. Semantic markup so it reads as a screen-reader outline (Requirement 3.6). Activating a row calls `onOpen`. Read-only in A3.3 beyond opening the brief; bulk edits beyond that are a later iteration.

### Styles

- A small `board-views.css` imported by the two components: kanban columns/cards and the list table. No animation required; reduced motion is unaffected.

## Data Models

No new persisted types. `KanbanColumn`, `KanbanGroup`, `ListRow`, `ListSortKey`, `SortDir` are UI-only view types in `boardViews.ts`. The views read `ViewNode.kind`, `ViewNode.fields`, `ViewNode.status`, and the clusters, all already present.

## Error Handling

- Status change: `run(...)` already surfaces a toast on a rejected commit; no new handling.
- A node whose `clusterId` does not match any cluster is treated as loose (own group / "No box" in the list), so a transient inconsistent snapshot cannot throw.

## Testing Strategy

- `src/canvas/boardViews.test.ts` (pure, Vitest):
  - `groupKanban`: only task/milestone nodes appear; each lands in the column for its status; absent status goes to To do; grouping by cluster with a loose group; column counts match card totals.
  - `listRows`: one row per node; `blocked` mirrors the passed `blockedIds`; status label is task status for task nodes and mastery status otherwise; absent fields render as empty.
  - `sortRows`: sorts by each key asc/desc; equal values keep input order (stable); returns a new array and does not mutate the input.
  - no-mutation checks for all helpers (Property 7).
- Root quality gate: `npm run lint`, `npm test`, `npm run build` (Requirement 5.2). No `src/shared/` change, so the server suite is not required (Requirement 5.3).

## Correctness Properties

These hold for the pure helpers and drive the tests.

### Property 1: Kanban only task kinds
Every card in every `KanbanColumn` from `groupKanban(graph)` is a node whose `kind` is `task` or `milestone`.

**Validates: Requirements 2.2, 2.5**

### Property 2: Kanban partition by status
Each task/milestone node appears in exactly one column, the one for `cardStatus(node)`, and a node with absent `taskStatus` is in the To do column.

**Validates: Requirements 2.1, 2.2**

### Property 3: Kanban grouping by cluster
Within a column, cards are grouped by `clusterId`; nodes with no matching cluster form a single loose group.

**Validates: Requirements 2.3**

### Property 4: List completeness
`listRows(graph, blockedIds)` returns exactly one row per node in `graph.nodes`, and `row.blocked` equals `blockedIds.has(node.id)`.

**Validates: Requirements 3.1, 3.5**

### Property 5: Status label source
A row's status label is the task status label for a task/milestone node and the mastery status label otherwise.

**Validates: Requirements 3.2**

### Property 6: Sort is a stable permutation
`sortRows(rows, key, dir)` returns a new array that is a permutation of `rows`, ordered by `key`/`dir`, with the input order preserved among rows that compare equal.

**Validates: Requirements 3.3**

### Property 7: No side effects
The helpers do not mutate `graph`, its nodes/edges, or the input `rows` array, and emit no op.

**Validates: Requirements 4.1, 4.4**

## Open questions

1. Drag-and-drop between kanban columns: deferred to a follow-up (status changes via a control in A3.3). Add later if the team wants it.
2. Deep-linking a view mode via a query param (e.g. `?view=list`): not in A3.3; the mode is in-memory UI state.
3. List-view bulk edits (multi-select + set a field on many rows at once): A3.3 ships sort + open-brief; bulk edit can be a follow-up, since PM5 calls the list "good for bulk edits".
