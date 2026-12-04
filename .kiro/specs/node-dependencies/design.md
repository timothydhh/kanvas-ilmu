# Design Document

## Overview

A3.2 adds a derived "blocked" state for task nodes and surfaces it as a badge on the canvas, in the node brief, and in Quick Look. It also makes the existing `blocks` connector flow read as a dependency.

Nothing here touches the shared contract. `blocks` edges, the `blocks` label in the connector picker (`LINK_LABELS`), the cycle check in `checkBatch`, and `fields.taskStatus` all already exist. The blocked state is computed from the current `ViewGraph`, the same way coverage and fog-of-war are derived today, and is never written to the board.

The work is four pieces:

1. A pure derivation module, `src/canvas/blocked.ts`, exporting `blockedTaskIds(graph)` and `blockersOf(graph, nodeId)`.
2. A badge on the node card, driven by that set, in `src/App.tsx`.
3. A badge plus a "Blocked by" summary in `NodeBrief`, and a badge in `QuickLook`.
4. Clearer dependency wording in the brief's connections list.

## Steering & Standards

- TypeScript strict; no `any`. Match the style of each file touched (`AGENTS.md` §8).
- New logic ships with Vitest tests following the `src/**/*.test.ts` convention; no new test dependency (no RTL/jsdom), so the testable logic lives in pure functions, as A3.1 did for `NodeFieldsEditor`.
- No change under `src/shared/`, so no cross-track contract review (`AGENTS.md` §4).
- One PR, id A3.2, labels `track:canvas`, `agent:kiro`, `P1` (`AGENTS.md` §6).
- Canvas performance: the derivation runs once per render inside a `useMemo`, returns a `Set<string>`, and the per-node lookup is O(1); it must not add per-frame work to the camera loop (`AGENTS.md` §8).

## Architecture

```
ViewGraph (nodes + edges, already derived in App via toViewGraph)
        │
        ▼
blockedTaskIds(graph): Set<string>        ← src/canvas/blocked.ts (pure)
blockersOf(graph, id): BlockerInfo[]       ← src/canvas/blocked.ts (pure)
        │
        ├── App.tsx  : useMemo → Set, used when mapping graph.nodes to cards
        │                 → <span className="node-blocked"> in .node-head
        │
        ├── NodeBrief: props `blocked` (boolean) + `blockers` (BlockerInfo[])
        │                 → header badge + "Blocked by" section (reuses onFocusNode)
        │
        └── QuickLook: prop `blocked` (boolean)
                          → header badge
```

The derivation depends only on data already in `ViewGraph`. `App` computes the set once per render in a `useMemo` keyed on `graph`, mirroring `coverage`.

## Key design decisions

### Decision: derive, never store

**Context.** PM3 says the badge is automatic. The board is the shared source of truth and every write is an `OpBatch`.
**Decision.** Compute blocked state from the snapshot at render time; it is never an op, never persisted, and not part of undo. This matches coverage and fog-of-war (`unlockedClusters` in `store/view.ts`).
**Consequence.** The badge reacts to any change (edge added/removed, blocker status change) on the next render with no extra wiring. Multiplayer and undo need no special handling.

### Decision: blocked ≠ the manual `taskStatus: 'blocked'`

**Context.** A3.1 already lets a user set `fields.taskStatus = 'blocked'` by hand.
**Decision.** The derived Blocked_State in this feature is computed from `blocks` edges and the blockers' statuses. It is independent of the manual `taskStatus` value. The derived badge reads "Blocked" and is explained by the Blocker_Summary; the manual status pill is unchanged.
**Consequence.** A task can be derived-blocked while its own status is still "To do". We do not auto-flip `taskStatus` to `blocked`, because that would be a board write and would fight the user's own choice. (Open question below on whether to also treat a manual `blocked` status as badge-worthy — current design: no, to keep the badge meaning "a dependency isn't done".)

### Decision: blocked applies to task and milestone kinds only

**Context.** A `blocks` edge can point at any node.
**Decision.** Only `kind` of `task` or `milestone` can show the badge (Requirement 1.4), matching where task fields live.
**Consequence.** `blockedTaskIds` filters the `to` node by kind. A `blocks` edge into a concept still renders as an edge but produces no badge.

### Decision: "done" is the only unblocking status; missing status counts as not done

**Context.** `fields.taskStatus` is optional.
**Decision.** A blocker clears only when its `taskStatus === 'done'`. Absent or any other status (todo/in_progress/blocked) leaves the dependent blocked (Requirement 1.5).
**Consequence.** A newly created blocker with no status set keeps the dependent blocked, which is the safe default for a plan.

## Components and Interfaces

### `src/canvas/blocked.ts` (new, pure)

```ts
import type { ViewGraph, ViewNode } from '../types'

/** Kinds that can be blocked. */
const BLOCKABLE = new Set(['task', 'milestone'])

export interface BlockerInfo {
  node: ViewNode
  /** True when this blocker is done and so no longer blocks. */
  satisfied: boolean
}

/** A blocker no longer blocks once its task status is 'done'. */
export function isSatisfiedBlocker(n: ViewNode): boolean {
  return n.fields?.taskStatus === 'done'
}

/** Ids of task/milestone nodes with at least one unfinished 'blocks' predecessor. */
export function blockedTaskIds(graph: ViewGraph): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const blocked = new Set<string>()
  for (const e of graph.edges) {
    if (e.label !== 'blocks') continue
    const to = byId.get(e.to)
    const from = byId.get(e.from)
    if (!to || !from) continue
    if (!BLOCKABLE.has(to.kind)) continue
    if (!isSatisfiedBlocker(from)) blocked.add(to.id)
  }
  return blocked
}

/** Every 'blocks' predecessor of a node, with whether it is satisfied. For the brief summary. */
export function blockersOf(graph: ViewGraph, nodeId: string): BlockerInfo[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  return graph.edges
    .filter((e) => e.label === 'blocks' && e.to === nodeId && byId.has(e.from))
    .map((e) => ({ node: byId.get(e.from)!, satisfied: isSatisfiedBlocker(byId.get(e.from)!) }))
}
```

Note: `ViewEdge.label` is display text; a `blocks` edge is never `custom`, so matching the literal `'blocks'` is correct (see `edgeText` / `edgeLabelFor`).

### `src/App.tsx`

- Add `const blockedIds = useMemo(() => blockedTaskIds(graph), [graph])`, next to `coverage`.
- In the node card's `.node-head`, add `{blockedIds.has(n.id) && <span className="node-blocked" title="Blocked by an unfinished dependency">⛔ Blocked</span>}`, after the status dot/type.
- Pass to the brief: `blocked={blockedIds.has(briefNode.id)}` and `blockers={blockersOf(graph, briefNode.id)}`.
- Pass to Quick Look: `blocked={blockedIds.has(n.id)}`.
- In the connections list wording (`connectionsOf` / `briefConnections`), map a `blocks` label to "blocks" on an outgoing edge and "blocked by" on an incoming edge so the direction is clear (Requirement 4.5). This is display-only text, not a data change.

### `src/NodeBrief.tsx`

- New optional props: `blocked?: boolean`, `blockers?: BlockerInfo[]`.
- Header: when `blocked`, render a `<span className="chip chip-blocked">Blocked</span>` next to the kind chip.
- New "Blocked by" section when `blockers` is non-empty: a list of blockers; each row shows the blocker title and its task status, with a done blocker shown struck-through/satisfied. Clicking a blocker calls the existing `onFocusNode(id)` (Requirement 3.3). Hidden when there are no blockers (Requirement 3.5).

### `src/canvas/QuickLook.tsx`

- New optional prop `blocked?: boolean`; when true, render a `chip-blocked` in the `.ql-meta` header. Read-only, consistent with the rest of Quick Look.

### Styles

- Add to an existing or small new stylesheet: `.node-blocked` (a compact red pill on the card), `.chip-blocked` (red variant of `.chip`), and the "Blocked by" list rows. Respect reduced motion by not animating the badge (Requirement 2.4); the badge is static by default, so this is satisfied by adding no animation.

## Data Models

No new persisted types. `BlockerInfo` is a UI-only view type defined in `blocked.ts`. The feature reads `ViewNode.kind`, `ViewNode.fields?.taskStatus`, and `ViewEdge.label` — all already present.

## Error Handling

- Dependency cycles: already handled by `checkBatch`; `store.commit` returns `{ ok: false, errors }` and the existing connector flow shows the error toast (`run(...)` → `showToast`). No new handling (Requirement 4.2); a test asserts a cycling `blocks` batch is rejected with a `cycle` error.
- Dangling edges (edge referencing a missing node): `blockedTaskIds`/`blockersOf` skip edges whose endpoints aren't in the node map, so a transient inconsistent snapshot can't throw.

## Testing Strategy

- `src/canvas/blocked.test.ts` (pure, Vitest):
  - unfinished blocker → `to` is blocked; done blocker → not blocked (1.1, 1.2).
  - no blocker → not blocked (1.3).
  - `blocks` edge into a concept/note → not in the set (1.4).
  - blocker with no `taskStatus` → still blocks (1.5).
  - multiple blockers: blocked until the last one is done.
  - `blockersOf` returns each blocker with the right `satisfied` flag.
  - a cycling pair of `blocks` edges is rejected by `checkBatch` with a `cycle` error (4.2), using a shared fixture.
- Root quality gate: `npm run lint`, `npm test`, `npm run build` (Requirement 5.2). No `src/shared/` change, so the server suite is not required (Requirement 5.3).

## Correctness Properties

These hold for `blockedTaskIds` and `blockersOf` for any `ViewGraph` and drive the tests above.

### Property 1: Only blockable kinds
Every id in `blockedTaskIds(graph)` belongs to a node whose `kind` is `task` or `milestone`.

**Validates: Requirements 1.4**

### Property 2: Membership rule
An id `t` is in `blockedTaskIds(graph)` if and only if there exists a `blocks` edge `e` with `e.to === t`, `t`'s node is blockable, `e.from` resolves to a node, and that node's `taskStatus !== 'done'`.

**Validates: Requirements 1.1, 1.5**

### Property 3: Done clears, no-blocker clears
If every `blocks` predecessor of a blockable node has `taskStatus === 'done'`, that node is not in the set. If a node has no `blocks` predecessor, it is not in the set.

**Validates: Requirements 1.2, 1.3**

### Property 4: No side effects
The functions return new values and do not mutate `graph`, its nodes, or its edges; calling them does not change any `taskStatus` or emit any op.

**Validates: Requirements 1.6**

### Property 5: Dangling-safe
Edges whose `from` or `to` id is absent from `graph.nodes` are ignored and never throw.

**Validates: Requirements 4.3**

### Property 6: Summary agreement
`blockersOf(graph, t)` is non-empty with at least one `satisfied === false` entry exactly when `t` is in `blockedTaskIds(graph)`, for a blockable `t`.

**Validates: Requirements 3.2**

### Property 7: Order independence
The result set is unchanged by the order of `graph.nodes` and `graph.edges`.

**Validates: Requirements 1.1**

## Open questions

1. Should a node whose user manually set `fields.taskStatus = 'blocked'` also show the badge, even with no `blocks` edge? Current design: no — the badge means "a dependency is unfinished", and the manual status already shows in the status pill. Easy to add later if the team wants one badge for both.
2. Badge wording/icon ("⛔ Blocked" vs a plain dot). Current choice is a short labelled pill for legibility at the detailed zoom level; happy to match whatever the toolbar/status visual language settles on.
