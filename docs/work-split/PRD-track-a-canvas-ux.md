# PRD: Track A, Canvas & UX

Status: draft. Parent: [PRD v0.2](../PRD.md) · Split overview: [README](./README.md)
Owner: timothydhh · Reviewer: Nathanael Joshua

## 1. Mission

Make the canvas the fastest way to build and use a map. Track A owns everything that runs in the browser: the graph state on the client, editing, the toolbar, undo/redo, all views (canvas, board, list, timeline), the dashboard, and the UI for AI, collaboration, and connectors.

**Success for this track:** a new user builds a 15-node map by hand in under 2 minutes using only the keyboard and toolbar (PRD G1, G3), and every AI result is reviewable on the canvas before it lands (G4).

## 2. Owns / consumes

| | Item |
| --- | --- |
| **Owns (author)** | C-1 `src/shared/types.ts`, `src/shared/ops.ts` (types, `applyOps`, `invertOps`, `validateBatch`), the mock implementation of C-2, all of `src/` except `src/shared/api.ts`, `src/shared/ai.ts` and server code |
| **Consumes** | C-2 API interface (authored by Track B) and C-3 AI stream format (authored by Track C) |
| **Must not** | Call providers or Supabase directly from components. Everything goes through the C-2 client |

## 3. Requirements by phase

Feature IDs are from PRD §5. Each row is one issue.

### Phase 0: Foundation

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| A0.1 (F3) | **Client op engine.** All board changes, including existing ones in the prototype (status change, pin to map, AI shortcut nodes, dragging), go through `applyOps`. The board state lives behind a store interface (`BoardStore`) so it can later be backed by Yjs | No component mutates graph state directly. `validateBatch` rejects edges to missing nodes, duplicate IDs, and prerequisite/blocks cycles, with unit tests |
| A0.2 (F4) | **Undo/redo** with `Cmd+Z` / `Shift+Cmd+Z` via `invertOps`. One user action = one batch | Dragging a node, then undo, returns it. 50-step history. Undo of an AI accept removes the whole generation |
| A0.3 (F5) | **Save-state indicator**: saved / saving / offline / error | Driven by the C-2 client's status, works against the mock |
| A0.4 (F1 UI) | Login screens (magic link, Google) and session handling | Logged-out users land on login. Works with mock auth |
| A0.5 (D1, D2) | **Dashboard**: folders (nested, drag to reorder, rename, archive, trash), project cards (thumbnail, progress %, last edited, avatars) | All against mock API. Thumbnail rendered from the board snapshot |
| A0.6 (D8, C1 UI) | Project settings and share dialog: members, roles, exam/deadline date, invite by email/link | Role changes reflected in UI permissions (viewer can't edit) |
| A0.7 | **Mock API** implementing C-2 in memory + localStorage | The whole app runs with `VITE_API=mock` and no backend |
| A0.8 | i18n helper; all strings through it | No hard-coded UI strings in components |

### Phase 1: Make maps fast

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| A1.1 (T1) | **Toolbar**: Select `V`, Hand `H`, Box `B`, Node `N`, Connector `C`, Sticky `S`, Text `T`, Upload `U`, AI `/` | Every tool reachable by key. No conflict with radial wheel (wheel captures keys while open) |
| A1.2 (T2) | Double-click empty space creates a node; inside a box creates it in that box | New node starts in title edit mode |
| A1.3 (T3) | `Tab` = connected child, `Enter` = sibling | Build a 3-level tree without touching the mouse |
| A1.4 (T4) | Drag from node edge handle to empty space creates a connected node | Edge label picker opens on drop |
| A1.5 (T5) | Inline editing of node titles and box names | Esc cancels, Enter commits as one op |
| A1.6 (T6) | Multi-select (shift-click, marquee) then move, delete, recolor, change status, group into box | Each bulk action is one undo step |
| A1.7 | **AI prompt** at cursor or for selection (`/`, `Cmd+J`); source picker: paste text, upload, URL, topic | Sends a C-3 request; shows progress events |
| A1.8 | **Proposal preview**: streamed ops render as ghost cards in a staging area beside the map; accept all / accept per box / edit / reject | Nothing touches the real board until accepted. Rejected batches leave no trace. Partial stream failures show what arrived |
| A1.9 | Node brief AI shortcuts (explain deeper, example, analogy) call the real endpoint, and the result arrives as a proposal | Placeholder text removed |
| A1.10 | Upload + import UI (Markdown, PDF) and source references in the brief ("from slide 12") | Clicking a source opens the file at that page |

### Phase 2: Work together

| ID | Requirement |
| --- | --- |
| A2.1 (C2 client) | Swap `BoardStore` to the Yjs-backed implementation (provider from Track B). Offline edits merge on reconnect |
| A2.2 (C3) | Live cursors with names; click an avatar to follow their camera |
| A2.3 (C4) | Threaded comments with @mentions and resolve, pinned to nodes |
| A2.4 | Chat panel scoped to the selection; text answers can be pinned as nodes; tool calls arrive as proposals |
| A2.5 (§9.1 UI) | BYOK settings: add key, test connection, per-task model choice, plain note that ChatGPT Plus / Claude Pro don't include API access |
| A2.6 (D3, D5, D7) | Recent/pinned projects, Today panel, global search that flies the camera to the node |
| A2.7 (T7–T12) | Copy/paste/duplicate, snap + alignment guides, auto-layout button (ELK module from shared), command palette `Cmd+K`, right-click menu, minimap |

### Phase 3: Plan and track

| ID | Requirement |
| --- | --- |
| A3.1 (PM1, PM2) | Node kinds (`concept`, `task`, `milestone`, `note`, `file`, `link`); kind decides which fields show |
| A3.2 (PM3) | Dependency edges and automatic "blocked" badge |
| A3.3 (PM4, PM5) | Board (kanban) and list views of the same nodes |
| A3.4 (PM7) | Canvas filters that fade non-matching nodes |
| A3.5 (D4) | Timeline: student mode and Gantt project mode; dragging a bar edits node dates |
| A3.6 (D6) | Template picker and "save board as template" |
| A3.7 | Review queue UI for spaced repetition |

### Phase 4: Open up

Exports (PNG/SVG/PDF/Markdown), public read-only viewer + embed, tablet touch (pinch, two-finger pan, long-press wheel), offline indicator, version history browser with restore.

## 4. Non-functional requirements

- **Performance:** 60 fps pan/zoom at 300 visible nodes. Measure at 300 and 1,000 nodes each phase (PRD §13); virtualize offscreen nodes before considering WebGL.
- **Keyboard:** every common action has a shortcut; `?` shows the shortcut overlay.
- **Accessibility:** reduced-motion setting disables camera easing; list view doubles as a screen-reader outline.
- **Quality gate per PR:** `npm run lint` and `npm run build` pass; op engine has unit tests (add Vitest in phase 0).

## 5. Out of scope for Track A

Auth logic, database, sync server, provider calls, prompt design, file parsing, key encryption, MCP. Raise a `handoff` issue instead of working around a missing endpoint (Track B for data, sync and files; Track C for anything a model does); extend the mock in the meantime.

## 6. Open items for Track A

- Store library: keep React state + a thin store, or adopt Zustand now? Decide in phase 0 since A0.1 touches every component.
- Where the ELK layout module lives: in `src/shared/layout.ts` so both the client (T9) and the server pipeline use the same code. Author: B, reviewer: A.
