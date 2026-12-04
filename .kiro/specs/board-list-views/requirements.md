# Requirements Document

## Introduction

This feature implements Track A requirement **A3.3 (PM4, PM5)** from `docs/work-split/PRD-track-a-canvas-ux.md`: a board (kanban) view and a list view of the same board, as alternate presentations of the nodes the canvas already shows.

Today a board renders only as the canvas (`BoardCanvas` in `src/App.tsx`). This feature adds a view switch inside the board so the same nodes can be seen three ways: Canvas (today), Board (kanban), and List (table). All three read the same `ViewGraph` that `toViewGraph` (`src/store/view.ts`) produces, and all edits go through the same `BoardStore.commit` as one `OpBatch`, so nothing bypasses the op engine. The board view and list view reuse A3.1 task fields (`fields.taskStatus`, `priority`, dates, assignees from `src/shared/types.ts`) and the A3.2 blocked derivation (`blockedTaskIds` in `src/canvas/blocked.ts`).

Per `docs/PRD.md` §5.3: task nodes use task status (To do / In progress / Blocked / Done); concept nodes keep mastery status. The kanban groups task-bearing nodes by task status; non-task nodes are not placed on the kanban. The list view shows all nodes and is good for bulk edits.

This is Track A UI only, with no change to any shared contract (`src/shared/*`) and no backend work. The views are not new routes; they are a mode within the existing `/board/:id` route.

Out of scope: canvas filters (A3.4), the timeline (A3.5), templates (A3.6), the spaced-repetition review queue (A3.7), critical-path highlight (PM6), the workload strip (PM8), and drag-and-drop between kanban columns if it proves large (see open question). Changing the shared contract, routing, or the op vocabulary is out of scope.

## Glossary

- **App**: The React application in `src/`, including `App.tsx` and the board components.
- **Board_View_Mode**: Which presentation of the board is shown: `canvas`, `board`, or `list`. UI state on the board, not persisted to the shared board and not in any Op_Batch.
- **View_Graph**: The value of type `ViewGraph` from `src/types.ts` that `toViewGraph` produces; the single source the three views read.
- **Task_Node**: A `ViewNode` whose `kind` is `task` or `milestone`.
- **Task_Status**: A Task_Node's `fields.taskStatus`, one of `todo | in_progress | blocked | done`, or absent.
- **Kanban_Column**: A column in the board view for one Task_Status value, in the fixed order To do, In progress, Blocked, Done.
- **Cluster_Group**: Within the board view, a grouping of cards by the node's cluster (box), matching PM4 "grouped by cluster". Loose nodes (no cluster) form their own group.
- **Blocked_State**: The derived blocked flag from A3.2 (`blockedTaskIds`), true when a Task_Node has an unfinished `blocks` predecessor.
- **List_Row**: One row in the list view, one per node.
- **List_Column**: A sortable field shown in the list view (for example title, kind, cluster, status, priority, due date).
- **Canvas_Edit_Right**: The existing `canEdit` flag; false for viewers and commenters.
- **Op_Batch**: A value of type `OpBatch` from `src/shared/ops.ts`.

## Requirements

### Requirement 1: Switch between canvas, board, and list views

**User Story:** As a planner, I want to switch the same board between canvas, kanban, and list, so that I can plan the way that suits the task without losing my data.

#### Acceptance Criteria

1. WHEN a board is open THEN the App SHALL show a control to choose the Board_View_Mode among canvas, board, and list.
2. WHEN the user selects a Board_View_Mode THEN the App SHALL render that view of the current board and SHALL keep the other views available without reloading the board.
3. WHEN the Board_View_Mode changes THEN the App SHALL NOT change the shared board and SHALL NOT emit an Op_Batch.
4. WHEN the board first opens THEN the App SHALL default to the canvas view, preserving today's behavior.
5. WHERE the viewer has no Canvas_Edit_Right THEN the App SHALL still allow switching among all three Board_View_Modes (viewing is always allowed).

### Requirement 2: Board (kanban) view

**User Story:** As a planner, I want a kanban of my tasks by status, grouped by box, so that I can see and move work across stages.

#### Acceptance Criteria

1. WHEN the board view is shown THEN the App SHALL render one Kanban_Column per Task_Status in the order To do, In progress, Blocked, Done.
2. WHEN the board view places cards THEN the App SHALL show one card per Task_Node, placed in the Kanban_Column of its Task_Status, and SHALL treat a Task_Node with absent Task_Status as To do.
3. WHEN cards are shown THEN the App SHALL group them by Cluster_Group, with loose nodes in their own group, per PM4.
4. WHEN a Task_Node is in Blocked_State THEN its card SHALL show the blocked indicator, consistent with A3.2.
5. WHEN a node is not a Task_Node THEN the App SHALL NOT place it on the kanban.
6. WHEN the user with Canvas_Edit_Right changes a card's Task_Status (via the view's control for doing so) THEN the App SHALL commit exactly one `update_node` Op_Batch setting `fields.taskStatus`, and the card SHALL move to the matching Kanban_Column on the next render.
7. WHERE the viewer has no Canvas_Edit_Right THEN the App SHALL NOT offer controls that change a card's Task_Status.
8. WHEN a card is activated THEN the App SHALL open that node's brief, reusing the existing brief.

### Requirement 3: List view

**User Story:** As a planner, I want a sortable table of all nodes, so that I can scan and bulk-edit quickly.

#### Acceptance Criteria

1. WHEN the list view is shown THEN the App SHALL render one List_Row per node in the board.
2. WHEN the list view is shown THEN each List_Row SHALL show at least the node title, kind, cluster, status (task status for Task_Nodes, mastery status otherwise), priority, and due date, with empty cells where a field is absent.
3. WHEN the user selects a List_Column to sort by THEN the App SHALL sort the rows by that column, ascending then descending on repeat selection, with a stable order for equal values.
4. WHEN a List_Row is activated THEN the App SHALL open that node's brief.
5. WHEN a Task_Node is in Blocked_State THEN its List_Row SHALL show the blocked indicator.
6. WHERE the list view is rendered THEN it SHALL use semantic table markup so it can double as a screen-reader outline, per the Track A accessibility requirement.
7. WHERE the viewer has no Canvas_Edit_Right THEN the list view SHALL be read-only and SHALL NOT offer editing controls.

### Requirement 4: Consistency with the board model

**User Story:** As a Track A maintainer, I want the new views to stay consistent with the canvas and the op engine, so that the three views never disagree and never corrupt the board.

#### Acceptance Criteria

1. WHEN any view changes board data THEN the change SHALL go through `BoardStore.commit` as one Op_Batch, exactly as the canvas and brief do.
2. WHEN the board changes in one view THEN the other views SHALL reflect the change on their next render, because all three read the same View_Graph.
3. WHEN a view derives blocked state THEN it SHALL reuse `blockedTaskIds` from A3.2 rather than recomputing it differently.
4. WHEN a view needs per-node fields THEN it SHALL read them from `ViewNode.fields` (A3.1) rather than introducing a parallel model.

### Requirement 5: Quality gate

**User Story:** As a Track A maintainer, I want A3.3 to meet the same bar as the rest of the track, so that it merges cleanly.

#### Acceptance Criteria

1. WHEN A3.3 is submitted THEN the grouping and sorting logic SHALL be pure functions covered by Vitest unit tests, following the existing `src/**/*.test.ts` convention and without adding a DOM test runner.
2. WHEN A3.3 is submitted THEN `npm run lint`, `npm test`, and `npm run build` SHALL all pass at the repository root.
3. WHEN A3.3 is submitted THEN it SHALL NOT change any file under `src/shared/`, so no cross-track contract review is required.
4. WHEN A3.3 is submitted THEN it SHALL be one PR titled with the A3.3 id, labelled `track:canvas`, `agent:kiro`, and `P1`, per `AGENTS.md`.
