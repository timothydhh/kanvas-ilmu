# Requirements Document

## Introduction

This feature implements Track A requirement **A3.2 (PM3)** from `docs/work-split/PRD-track-a-canvas-ux.md`: dependency edges between task nodes and an automatic "blocked" badge.

The shared contract already supports the data this needs. `blocks` is part of the `EdgeLabel` vocabulary in `src/shared/types.ts`, it is listed in `ACYCLIC_EDGE_LABELS`, and `checkBatch` in `src/shared/ops.ts` already rejects any batch that would make `blocks`/`prerequisite of` edges form a cycle. The connector tool already offers `blocks` through `LINK_LABELS` and creates the edge with `connectNodes`. Task status lives on `GraphNode.fields.taskStatus` (added for A3.1), with values `todo | in_progress | blocked | done`.

So this feature is Track A UI and derivation only, with no change to any shared contract (`src/shared/*`) and no backend work. It adds: a derived "blocked" state computed from `blocks` edges and the blocker's task status, a badge on the node card and in the node brief and Quick Look, and a clearer presentation of the dependency in the connector flow and the brief's connections list.

Out of scope: the kanban and list views (A3.3), canvas filters (A3.4), the timeline (A3.5), changing the edge vocabulary or the cycle check (both already in the shared contract), and any server or sync work. `fields.taskStatus === 'blocked'` set by hand stays a manual label and is separate from the derived blocked state defined here.

## Glossary

- **App**: The React application in `src/`, including `App.tsx`, `NodeBrief.tsx`, and `src/canvas/QuickLook.tsx`.
- **Task_Node**: A `ViewNode` whose `kind` is `task` or `milestone`.
- **Dependency_Edge**: A `ViewEdge` whose label is `blocks`. Its direction is "`from` blocks `to`": the `from` node must be done before the `to` node can proceed.
- **Blocker**: For a Task_Node T, any node that is the `from` of a Dependency_Edge whose `to` is T.
- **Done_Status**: A Task_Node's `fields.taskStatus` equal to `done`.
- **Blocked_State**: A derived boolean for a Task_Node. It is true when the node has at least one Blocker that is not in Done_Status. It is never stored on the board and is never part of an Op_Batch.
- **Blocked_Badge**: The visual indicator shown on a node in Blocked_State: a label on the node card and a marker in the node brief and Quick Look headers.
- **Blocker_Summary**: In the node brief, the list of a Task_Node's Blockers with each Blocker's task status, so the user can see what is holding the node up.
- **Op_Batch**: A value of type `OpBatch` from `src/shared/ops.ts`.
- **Cycle_Error**: The `cycle` batch error that `checkBatch` already returns when a new `blocks` or `prerequisite of` edge would close a loop among ordering edges.
- **Canvas_Edit_Right**: The `canEdit` flag already threaded through `BoardCanvas`; false for viewers and commenters.

## Requirements

### Requirement 1: Derive the blocked state

**User Story:** As a planner, I want a task to be marked blocked automatically when something it depends on is not done, so that I can see what is actually workable without tracking it by hand.

#### Acceptance Criteria

1. WHEN the App renders a Task_Node that has at least one Blocker not in Done_Status THEN the App SHALL treat that Task_Node as being in Blocked_State.
2. WHEN every Blocker of a Task_Node is in Done_Status THEN the App SHALL NOT treat that Task_Node as being in Blocked_State.
3. WHEN a Task_Node has no Blocker THEN the App SHALL NOT treat that Task_Node as being in Blocked_State.
4. WHEN a node whose `kind` is not `task` or `milestone` is the `to` of a Dependency_Edge THEN the App SHALL NOT show a Blocked_Badge on it, even if its Blocker is not in Done_Status.
5. WHEN a Blocker's `fields.taskStatus` is absent (undefined) THEN the App SHALL treat that Blocker as not in Done_Status, so the dependent Task_Node is in Blocked_State.
6. WHEN the blocked state is computed THEN it SHALL be derived from the current board snapshot and task statuses only, SHALL NOT be written to the board, and SHALL NOT appear in any Op_Batch.

### Requirement 2: Show the blocked badge on the node card

**User Story:** As a planner, I want a visible badge on a blocked task on the canvas, so that I can spot bottlenecks at a glance.

#### Acceptance Criteria

1. WHEN a Task_Node is in Blocked_State THEN the App SHALL show a Blocked_Badge on that node's card.
2. WHEN a Task_Node leaves Blocked_State (its last unfinished Blocker becomes done, or the Dependency_Edge is removed) THEN the App SHALL remove the Blocked_Badge on the next render, without a page reload.
3. WHEN a Task_Node is not in Blocked_State THEN the App SHALL NOT show a Blocked_Badge on its card.
4. WHERE reduced-motion is in effect THEN the Blocked_Badge SHALL appear without animation, consistent with the App's existing reduced-motion handling.

### Requirement 3: Explain the block in the node brief

**User Story:** As a planner, I want the node brief to tell me what is blocking a task, so that I know what to finish first.

#### Acceptance Criteria

1. WHEN the node brief opens for a Task_Node in Blocked_State THEN the App SHALL show a Blocked_Badge in the brief header.
2. WHEN the node brief opens for a Task_Node that has at least one Blocker THEN the App SHALL show a Blocker_Summary listing each Blocker's title and task status.
3. WHEN a Blocker in the Blocker_Summary is selected THEN the App SHALL focus the camera on that Blocker and open its brief, reusing the existing connection-jump behavior.
4. WHEN the Quick Look opens for a Task_Node in Blocked_State THEN the App SHALL show a Blocked_Badge in the Quick Look header.
5. WHEN a Task_Node has no Blocker THEN the App SHALL NOT show a Blocker_Summary in its brief.

### Requirement 4: Create and remove dependency edges

**User Story:** As a planner, I want to declare that one task blocks another, so that the blocked badge reflects my plan.

#### Acceptance Criteria

1. WHEN a user with Canvas_Edit_Right connects two nodes with the connector tool and picks the `blocks` label THEN the App SHALL create one Dependency_Edge from the first node to the second as a single Op_Batch.
2. WHEN a new `blocks` edge would make the ordering edges form a loop THEN the App SHALL leave the board unchanged and SHALL surface the Cycle_Error message to the user rather than crash.
3. WHEN a Dependency_Edge is removed THEN the App SHALL recompute the Blocked_State of the former `to` node on the next render.
4. WHERE the viewer has no Canvas_Edit_Right THEN the App SHALL NOT offer the controls that create or remove a Dependency_Edge, consistent with other editing actions.
5. WHEN a `blocks` edge is shown in the node brief's connections list THEN the App SHALL label it clearly as a dependency (for example "blocks" on the outgoing side and "blocked by" on the incoming side) so the direction is unambiguous.

### Requirement 5: Quality gate

**User Story:** As a Track A maintainer, I want A3.2 to meet the same bar as the rest of the track, so that it merges cleanly.

#### Acceptance Criteria

1. WHEN A3.2 is submitted THEN the blocked-state derivation SHALL be a pure function covered by Vitest unit tests, following the existing `src/**/*.test.ts` convention.
2. WHEN A3.2 is submitted THEN `npm run lint`, `npm test`, and `npm run build` SHALL all pass at the repository root.
3. WHEN A3.2 is submitted THEN it SHALL NOT change any file under `src/shared/`, so no cross-track contract review is required.
4. WHEN A3.2 is submitted THEN it SHALL be one PR titled with the A3.2 id, labelled `track:canvas`, `agent:kiro`, and `P1`, per `AGENTS.md`.
