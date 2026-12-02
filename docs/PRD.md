# Kanvas Ilmu: Product Requirements (v0.2 draft)

Status: draft for discussion between the two maintainers. Comment on the PR, line by line.
Owner: timothydhh + co-founder
Last updated: see git history

---

## 1. Summary

Kanvas Ilmu is a 2D canvas where knowledge and work are laid out as boxes (clusters), nodes, and typed connections instead of a linear chat or a flat list. Today it is a single-user, in-browser prototype for studying a syllabus.

This PRD expands it in four directions:

1. **Workspace and dashboard**: projects, folders, a timeline, and a home screen.
2. **Project management**: tasks, owners, due dates, and dependencies live on the same canvas.
3. **Canvas editing toolbar**: create and edit boxes, nodes, and connectors directly.
4. **AI**: our own assistant ("Kanvas AI") built on external model APIs, whose main job is generating and editing maps. Users can also connect Claude, ChatGPT, Gemini, or a local model.

The guiding goal for every feature is **usability and efficiency**: fewer clicks from "I have material or a project" to "I have a useful map I can act on."

## 2. Current state (prototype, PR #1)

Built:

- Main map with clusters, nodes, Bézier edges, fog of war, coverage meter, personal/team layer toggle.
- Shared camera engine: drag pan with fling, cursor-anchored zoom, trackpad pinch, hold-Space pan, zoom controls.
- Radial wheel (hold Shift): node scope opens that node's material; box scope opens all nodes' material combined.
- Material sub-canvas with sequence, grid, and by-stage layouts, a lightbox, and pin-back-to-map.
- Node brief panel: status, quiz, connections, comments, AI shortcut buttons (placeholder output), and a text-selection toolbar.

Missing, which blocks most of this PRD:

- No backend, no accounts, no persistence. A page refresh loses everything.
- No create/delete UI for boxes, nodes, or edges. Only AI shortcuts and pin-to-map add nodes.
- No undo/redo.
- AI shortcuts create placeholder text and don't call a model.

## 3. Users and core jobs

| Persona | Core job | What success looks like |
| --- | --- | --- |
| **Student** | Turn a syllabus, slides, or notes into a study map and work through it before an exam. | Paste or upload material, get a usable map in under a minute, see what's left before the exam date. |
| **Study group** | Split topics, see each other's progress, discuss specific concepts. | Shared map, private mastery, comments pinned to the node they're about. |
| **Small project team** (2–10 people) | Plan a project spatially: workstreams as boxes, tasks as nodes, dependencies as edges. | One canvas that answers "what's blocked, who owns it, what's due this week." |
| **Solo builder / researcher** | Map a topic or idea and expand it with AI. | AI proposes structure; they keep control over what's accepted. |

Primary persona for the next two phases: **student and study group**. Project management reuses the same primitives, so it comes at low extra cost, but we shouldn't let it pull the product toward becoming a generic PM tool.

## 4. Goals and non-goals

**Goals**

- G1. A new user creates a project and has a first map (by AI or by hand) within 2 minutes.
- G2. Work persists and syncs across devices and between collaborators.
- G3. Every common canvas action is reachable by keyboard.
- G4. AI output always lands as reviewable graph changes, never as an unstructured chat wall.
- G5. Users can bring their own model and key.

**Non-goals (for now)**

- Training our own foundation model (see §8.1 for what "our own model" means here).
- Replacing full PM suites (Jira, Linear). No sprints, story points, or time tracking.
- Native mobile apps. Responsive web and tablet touch are enough.
- Streak penalties, countdown pressure, or leaderboards (product guardrail from the original spec).

## 5. Feature areas

Effort sizes assume two part-time developers: **S** ≤ 2 days, **M** ≤ 1 week, **L** 2+ weeks.
Priority: **P0** needed for the next release, **P1** next, **P2** later.

### 5.1 Foundation (prerequisite)

| ID | Feature | Priority | Effort |
| --- | --- | --- | --- |
| F1 | Accounts and auth (email magic link + Google) | P0 | M |
| F2 | Persistence: workspaces, projects, boards, clusters, nodes, edges in Postgres | P0 | M |
| F3 | **Graph operations model** (§7.1): every change is an op; used by undo, sync, AI, and history | P0 | M |
| F4 | Undo/redo built on F3 | P0 | S |
| F5 | Autosave with "saved / saving / offline" indicator | P0 | S |

F3 is the most important design decision in this document. If the toolbar, the AI, real-time sync, and version history all speak the same op format, each new feature becomes cheaper.

### 5.2 Workspace and dashboard

The dashboard is the home screen after login.

| ID | Feature | Priority | Effort |
| --- | --- | --- | --- |
| D1 | **Projects and folders**: nested folders, drag to reorder, rename, archive, trash with 30-day restore | P0 | M |
| D2 | **Project cards**: thumbnail of the map, coverage % or task completion %, last edited, collaborators' avatars | P0 | S |
| D3 | **Recent and pinned** projects at the top | P0 | S |
| D4 | **Timeline view** (§5.2.1) | P1 | L |
| D5 | **"Today" panel**: nodes due for review, tasks due this week, unread comments and @mentions | P1 | M |
| D6 | **Templates**: semester course, exam prep, research topic, product launch, sprint plan. Plus "save board as template" | P1 | M |
| D7 | **Global search** across projects (titles, content, comments), jumping straight to the node on its canvas | P1 | M |
| D8 | Project settings: members, roles, default layer, exam/deadline date | P0 | S |

#### 5.2.1 Timeline

One timeline component, two modes, both reading from the same data (node dates and project dates):

- **Student mode**: semester on the x-axis. Rows are courses (projects). Markers for exams and assignment deadlines. Shaded bars show each cluster's planned study window. A "readiness" line per course shows coverage % against time left until the exam.
- **Project mode**: Gantt-style. Rows are clusters (workstreams), bars are task nodes with start and due dates, and arrows are dependency edges. Milestones are diamonds. Dragging a bar edits the node's dates, which updates the canvas.

Clicking any bar or marker opens that node on its canvas, with the camera flying to it.

Later: two-way sync with Google Calendar or an ICS feed export (P2).

### 5.3 Project management on the canvas

Design principle: **a task is a node with extra fields.** No separate task database. The canvas, the timeline, and a list/board view are three views of the same graph.

| ID | Feature | Priority | Effort |
| --- | --- | --- | --- |
| PM1 | Node kinds: `concept`, `task`, `milestone`, `note`, `file`, `link`. Kind controls which fields show | P1 | M |
| PM2 | Task fields: assignee(s), status (To do / In progress / Blocked / Done), start date, due date, priority, checklist | P1 | M |
| PM3 | **Dependency edges** (`blocks` / `depends on`). Tasks whose blockers aren't done show a "blocked" badge automatically | P1 | S |
| PM4 | **Board view**: same nodes as a kanban by status, grouped by cluster | P1 | M |
| PM5 | **List view**: sortable, filterable table of nodes. Good for bulk edits | P1 | M |
| PM6 | **Critical path highlight**: the longest chain of unfinished dependencies glows on the canvas | P2 | M |
| PM7 | **Filters on canvas**: "my tasks", "due this week", "blocked", "not started". Non-matching nodes fade instead of disappearing, so the spatial layout stays readable | P1 | S |
| PM8 | Workload strip: tasks per person per week, shown on the timeline | P2 | M |

The existing mastery status (Not started / Learning / Mastered / Needs review) stays for `concept` nodes. Task nodes use task status. The coverage meter becomes "progress" and counts whichever applies.

### 5.4 Canvas toolbar and editing

A floating toolbar (left edge or bottom center) with single-key shortcuts:

| Tool | Key | Behavior |
| --- | --- | --- |
| Select | `V` | Click, shift-click, or drag a marquee to multi-select |
| Hand | `H` (or hold Space) | Pan |
| Box | `B` | Drag to draw a cluster. Nodes inside move with it |
| Node | `N` | Click to place. Starts in title edit mode |
| Connector | `C` | Drag from node to node. Opens a label picker (prerequisite of, used in, example of, blocks…) |
| Sticky note | `S` | Quick freeform note, not counted in coverage |
| Text | `T` | Free label on the canvas |
| Upload | `U` | Image or PDF onto the canvas. PDFs become a `file` node with a material sub-canvas |
| AI | `/` or `Cmd+J` | Opens the AI prompt at the cursor or for the selection (§8) |

Note: `S` currently means "down" inside the open radial wheel. That's fine because the wheel captures keys while open, but we should double-check for conflicts once tools exist.

Editing efficiency features:

| ID | Feature | Priority | Effort |
| --- | --- | --- | --- |
| T1 | Toolbar with the tools above | P0 | M |
| T2 | **Double-click empty space** creates a node there. Double-click inside a box creates it in that box | P0 | S |
| T3 | **Tab / Enter while a node is selected**: Tab creates a connected child, Enter creates a sibling (mind-map style). Fastest way to build a map by keyboard | P0 | S |
| T4 | **Drag from a node's edge handle** onto empty space creates a connected node | P0 | S |
| T5 | Inline editing of titles and box names (double-click text) | P0 | S |
| T6 | Multi-select, then move, delete, recolor, change status, or "group into box" | P0 | M |
| T7 | Copy/paste and duplicate (`Cmd+D`), including across boards | P1 | S |
| T8 | Snap to grid and alignment guides. Align/distribute for a selection | P1 | M |
| T9 | **Auto-layout** a box or the whole board (layered/tree layout via ELK or dagre). Same engine the AI uses (§8.3) | P1 | M |
| T10 | **Command palette** (`Cmd+K`): every action, every node by name, every project | P1 | M |
| T11 | Right-click context menu mirroring the radial wheel and common actions | P1 | S |
| T12 | Minimap (bottom right), clickable to jump | P1 | S |
| T13 | Saved views / bookmarks: store a camera position and filter as a named view | P2 | S |

### 5.5 Collaboration

| ID | Feature | Priority | Effort |
| --- | --- | --- | --- |
| C1 | Sharing: invite by email or link. Roles: owner, editor, commenter, viewer | P0 | M |
| C2 | Real-time co-editing (Yjs CRDT, §7.2) | P1 | L |
| C3 | Live cursors with names, and **follow mode** (click an avatar to follow their camera, useful when explaining) | P1 | M |
| C4 | Threaded comments with @mentions and resolve | P1 | M |
| C5 | Version history: named snapshots plus restore, built from the op log | P2 | M |
| C6 | Team layer from real data: team status = aggregate of members' personal status | P1 | S |
| C7 | Activity feed per project ("Rina mastered Attention", "AI added 12 nodes") | P2 | S |

## 6. Additional ideas (brainstorm)

Grouped by what they improve. These aren't committed. Mark the ones you like in the PR review and we'll promote them into §5.

### Faster to get started

- **Paste anything**: pasting a URL, a block of text, or an image onto the canvas offers "turn this into a map / a node / material".
- **Import**: Markdown outlines (headings become boxes, bullets become nodes), PDFs and slide decks, Notion export, Anki decks, CSV of tasks.
- **Syllabus scanner**: photo of a printed syllabus, then OCR, then AI map.
- **Onboarding sample board** that teaches the controls by doing (a short guided tour).
- **Browser extension "Send to Kanvas"**: highlight text on any page and send it to a chosen node or the inbox.
- **Inbox**: a per-project tray for quick captures that haven't been placed on the map yet.

### Faster to work

- **Keyboard-first everything** (T3, T10) plus a `?` overlay showing shortcuts.
- **Focus mode**: dims everything except the selected node and its 1-hop neighbors.
- **Path / presentation mode**: pick nodes in order, then present them one by one with smooth camera moves. Good for study-group explanations and project reviews.
- **Smart zoom on double-click** of a box: fits that box to the screen.
- **Bulk status by lasso**: select a region and mark all as Mastered or Done.
- **Node linking by typing `[[`** inside node content, like wiki links. Creates an edge automatically.

### Better learning outcomes

- **Spaced repetition**: quiz results schedule a node's next review. The "Today" panel shows the review queue. Optional and gentle, no penalties.
- **AI quiz generation** per node or per box, with multiple question types.
- **Exam readiness forecast**: coverage trend vs. days left, shown as a calm line rather than an alarm.
- **Explain it back**: the user writes their own explanation, and the AI checks it against the node content and points out gaps.
- **Prerequisite check**: before opening a node, the brief shows which prerequisites aren't mastered yet.

### Better teamwork

- **Assign a box to a person** in a study group ("you cover Evaluation").
- **Office-hours mode**: one person presents (follow mode + path mode) while others comment.
- **Meeting notes → tasks**: paste notes and AI extracts tasks, owners, and dates as task nodes.
- **Weekly digest email**: what changed, what's due, what's blocked.

### Reach and trust

- **Export**: PNG/SVG/PDF of the canvas, Markdown outline, Anki deck, CSV of tasks, ICS of deadlines.
- **Public read-only share links** and embeds (for teachers sharing a course map).
- **Offline support**: local-first with Yjs and IndexedDB, syncing when online.
- **Tablet touch**: pinch zoom, two-finger pan, long-press for the wheel. Apple Pencil for sticky notes later.
- **Accessibility**: keyboard navigation between nodes by arrow keys along edges, screen-reader outline view (the list view doubles as this), reduced-motion setting that disables camera easing.
- **Light theme** and a high-contrast theme.

## 7. Technical architecture

### 7.1 Graph operations (the shared contract)

Every change to a board is a list of ops. The toolbar, AI, import, undo/redo, sync, and history all produce or consume these.

```ts
type Op =
  | { op: 'add_cluster'; id: string; name: string; theme: ClusterTheme; x: number; y: number; w: number; h: number }
  | { op: 'update_cluster'; id: string; patch: Partial<Cluster> }
  | { op: 'delete_cluster'; id: string; keepNodes: boolean }
  | { op: 'add_node'; id: string; clusterId: string | null; kind: NodeKind; title: string; x: number; y: number; fields?: NodeFields }
  | { op: 'update_node'; id: string; patch: Partial<GraphNode> }
  | { op: 'move_nodes'; moves: { id: string; x: number; y: number }[] }
  | { op: 'delete_node'; id: string }
  | { op: 'add_edge'; id: string; from: string; to: string; label: string }
  | { op: 'delete_edge'; id: string }

interface OpBatch {
  batchId: string
  author: { type: 'user' | 'ai' | 'import'; id: string }
  ops: Op[]
  /** AI batches start as proposals and only apply when accepted. */
  state: 'proposed' | 'applied' | 'rejected'
}
```

Rules:

- Undo = apply the inverse batch. Each user action is one batch, so one `Cmd+Z` undoes one action (a whole AI generation counts as one action).
- Validation runs on every batch: no edges to missing nodes, no duplicate IDs, sizes within limits, `prerequisite of` and `blocks` edges must not form cycles.

### 7.2 Stack recommendation

| Layer | Recommendation | Why | Alternative |
| --- | --- | --- | --- |
| Frontend | Keep React + TS + Vite + custom DOM/SVG canvas | Works, and the camera engine is ours | Move to PixiJS/WebGL only if boards exceed ~300 visible nodes |
| State + sync | **Yjs** documents per board; `y-indexeddb` for offline | Mature CRDT with undo manager, and offline comes almost free | Liveblocks (hosted, faster to ship, costs money per user) |
| Sync server | **Hocuspocus** (Yjs WebSocket server, Node) | Auth hooks, persistence hooks, scales fine for our size | `y-websocket` (simpler, fewer hooks) |
| Backend API | Node + Fastify (or Hono) + Zod | Same language as the frontend, so types are shared | Supabase Edge Functions |
| Database / auth / files | **Supabase** (Postgres + Auth + Storage + row-level security) | Saves us building auth and file storage | Self-hosted Postgres + Lucia/Auth.js + S3 |
| AI gateway | Our own service inside the backend (§8) | Keeps keys server-side, central place for quotas, caching, and logging | Vercel AI SDK can be used inside it for provider adapters |
| Background jobs | A Postgres-backed queue (pg-boss) for PDF parsing and long AI jobs | No extra infrastructure | Inngest / Trigger.dev |
| Hosting | Frontend on Vercel or Netlify. Backend + Hocuspocus on Fly.io or Railway | Cheap, and WebSockets are supported | Render |

Data model additions (beyond the current `Cluster`, `GraphNode`, `GraphEdge`):

```
users, workspaces, workspace_members(role)
folders(parent_id, workspace_id)
projects(folder_id, type: 'study' | 'project', exam_date, deadline)
boards(project_id, yjs_doc_id)               -- one project can have several boards
user_node_progress(user_id, node_id, status, next_review_at)   -- private mastery
ai_jobs(id, board_id, user_id, kind, status, input_ref, model, tokens_in, tokens_out, cost_usd)
provider_connections(user_id, provider, encrypted_key, created_at)
```

The board content (clusters, nodes, edges) lives in the Yjs document, with a periodic snapshot to Postgres for search, the dashboard, and the timeline.

## 8. Kanvas AI

### 8.1 What "our own chat model" means

Training or hosting our own large model isn't realistic for two people and isn't needed. "Our own model" should mean **our own assistant layer on top of external model APIs**:

- Our system prompts, tools, and output schemas tuned for building maps.
- Retrieval over the user's own material (uploaded PDFs, slides, notes).
- An evaluation set that tells us whether a prompt or model change made maps better or worse.
- Provider-agnostic, so we can switch to whichever API is best or cheapest without users noticing.

Later options, only if the data justifies it: fine-tune a smaller hosted model on accepted maps (with user consent) to cut cost, or run an open-weights model on a GPU host for privacy-sensitive customers.

### 8.2 Architecture

```
Browser                       Backend                                    Providers
───────                       ───────                                    ─────────
AI prompt / chat panel  ──►  AI Gateway
                              ├─ auth + quota check
                              ├─ context builder (subgraph, retrieval)
                              ├─ router: task → model                ──►  Anthropic / OpenAI /
                              ├─ provider adapters (one interface)        Gemini / OpenRouter /
                              ├─ structured output + Zod validation  ◄──  Ollama (BYOM)
                              ├─ layout engine (ELK)
                              └─ op batch (state: 'proposed')
        ◄── streamed ops ────┘
Preview on canvas → Accept / Edit / Reject
```

Provider adapter interface:

```ts
interface ModelAdapter {
  id: string                                   // 'anthropic', 'openai', 'gemini', 'ollama', ...
  generate(req: {
    system: string
    messages: Message[]
    tools?: ToolDef[]
    schema?: JsonSchema                         // structured output
    stream: boolean
  }): AsyncIterable<ModelEvent>                 // text deltas, tool calls, usage
}
```

Task routing (configurable per workspace):

| Task | Model tier | Reason |
| --- | --- | --- |
| Generate a full map from material | Large | Needs good structure and judgment |
| Explain / example / analogy for one node | Medium | Short, high volume |
| Edge label suggestion, titles, dedupe | Small | Cheap and fast |
| Quiz generation | Medium | Needs correctness |
| Embeddings for search and "related nodes" | Embedding model | Different API |

### 8.3 Map generation pipeline

The core feature. Input: pasted text, an uploaded PDF or slides, a URL, a topic name, or meeting notes.

1. **Ingest.** Extract text (pdf.js for PDFs, an OCR step for images). Store the file. Split into chunks with page references.
2. **Outline.** One model call produces a hierarchical outline: sections become boxes and key concepts become nodes, each with a takeaway and source page references. Long documents are outlined per chunk first, then merged in a second call.
3. **Connect.** A second call (or the same, for short inputs) proposes typed edges between nodes using a fixed vocabulary: `prerequisite of`, `used in`, `example of`, `part of`, `contrasts with` (study), and `blocks` (project).
4. **Validate.** Zod schema check. Drop edges to unknown nodes, break prerequisite cycles, merge near-duplicate nodes using embedding similarity. If validation fails, retry once with the errors fed back to the model.
5. **Lay out.** **The model never decides coordinates.** We compute positions with ELK (layered layout inside each box, then pack the boxes). This keeps maps tidy and deterministic, and models are bad at geometry anyway.
6. **Preview.** The result arrives as a `proposed` op batch. Nodes stream onto the canvas as ghosted cards in a staging area next to the existing map. The user can accept all, accept per box, edit, or reject.
7. **Ground.** Every generated node keeps `sources: [{fileId, page}]`, so the brief can show "from slide 12" and the user can check it.

Model output schema (what we ask for; IDs are temporary keys that the server maps to real IDs):

```json
{
  "clusters": [{ "key": "c_tokens", "name": "Text processing", "theme": "emerald" }],
  "nodes": [{
    "key": "n_bpe", "cluster": "c_tokens", "kind": "concept",
    "title": "Byte-Pair Encoding", "type": "Technique",
    "takeaway": "Merge frequent character pairs into sub-word tokens.",
    "content": "…",
    "sources": [{ "file": "f1", "page": 4 }],
    "quiz": { "q": "…", "options": ["…"], "answer": 0 }
  }],
  "edges": [{ "from": "n_tokenization", "to": "n_bpe", "label": "used in" }]
}
```

Streaming: ask for NDJSON (one cluster, node, or edge object per line) or use tool calls (`create_node`, `connect`). Each line becomes an op immediately, so the map builds in front of the user instead of after a 40-second wait.

### 8.4 Other AI features (same gateway, same op format)

- **Expand node** (`/explain deeper`, `/real example`, `/simple analogy`): replaces today's placeholders. Context = the node, its 1-hop neighbors and edge labels, and its box summary (the subgraph context from the original spec).
- **Chat panel scoped to the selection.** Chat lives in a side panel, but the assistant can propose ops through tools ("add these three as nodes", "connect these"). Text answers can be pinned as nodes with one click. The chat history belongs to the node or box it was started on, so it stays findable.
- **Fill gaps**: "what's missing from this box?" proposes new nodes compared against the source material.
- **Reorganize**: proposes a new box structure for a messy board, as a reviewable diff.
- **Tasks from notes** (project mode): extracts tasks, owners, and dates.
- **Quiz me** on a box, then updates mastery from the answers.
- **Ask the board**: question answering with retrieval over all nodes and files, answers cite nodes and the camera flies to them.

### 8.5 Cost, limits, and safety

- **Quotas**: a free tier with a monthly generation allowance. BYOK users are limited only by their own key.
- **Caching**: cache outline results by file hash plus prompt version, so regenerating the same PDF is free. Use provider prompt caching for the long system prompts.
- **Logging**: every `ai_jobs` row stores model, tokens, cost, latency, and whether the user accepted the result. Acceptance rate is our main quality metric.
- **Prompt injection**: uploaded documents are data. The model can only act through the op tools, and AI batches are always `proposed`, so a malicious PDF can't silently delete anything. Deletes proposed by the AI need explicit confirmation.
- **Privacy**: state clearly which provider processes the user's material. Offer "local model only" (Ollama) for sensitive material.
- **Evaluation**: keep a set of ~20 real syllabi, slide decks, and project briefs. Every prompt or model change runs against it, scored on schema validity, node count, duplicate rate, edge sanity, and a manual review checklist.

## 9. Connectors: Claude, ChatGPT, Gemini, and others

Two directions: **we call their models** (BYOK), and **their apps call us** (MCP).

### 9.1 Bring your own key (we call their models)

- Settings page: add an API key for Anthropic, OpenAI, Google Gemini, OpenRouter, or a local Ollama URL. Test-connection button. Per-task model choice (uses the routing table in §8.2).
- Important for users to understand: a **ChatGPT Plus or Claude Pro subscription does not include API access.** BYOK needs an API key from the provider's developer console, billed separately. The settings page should say this plainly.
- **Key storage, two options:**
  - **Server-side (recommended):** keys encrypted at rest (envelope encryption, key in a KMS or Supabase Vault), only decrypted inside the AI gateway. Works for background jobs like PDF generation, and keys never touch the browser after entry.
  - **Browser-only:** key kept in local storage and calls go directly from the browser to the provider. More private from our side, but exposed to any XSS bug on our site, can't run background jobs, and not all providers allow browser calls (CORS).
  - Proposal: server-side by default, browser-only as an advanced option for Ollama/local models.

### 9.2 MCP server (their apps call us)

Publish a **Kanvas MCP server** so Claude Desktop, Claude.ai, ChatGPT (via its connectors/apps support for MCP), Cursor, and other MCP clients can read and edit boards from inside those apps:

| MCP tool | Purpose |
| --- | --- |
| `list_projects`, `list_boards` | Find a board |
| `get_board_outline` | Clusters and nodes as a compact outline (token-friendly) |
| `get_node` | Full node with neighbors |
| `search_nodes` | Semantic search |
| `propose_changes` | Submit an op batch. It appears in Kanvas as a proposal to accept |
| `add_comment` | Comment on a node |

This lets someone say in Claude or ChatGPT "turn our conversation into a Kanvas map", and it shows up as a proposal on their board. Auth via OAuth with per-board scopes. All writes go through `propose_changes`, so external agents follow the same review rule as our own AI.

Note: MCP support in each client changes quickly. Verify each client's current requirements before building.

### 9.3 Import conversations

- Paste a shared ChatGPT or Claude conversation link or the exported text. The AI turns it into a map (questions become nodes, answers become content).
- This is a direct pitch for the product: "your scattered chat history, organized".

## 10. Roadmap

| Phase | Theme | Contents | Exit criteria |
| --- | --- | --- | --- |
| **0** | Foundation | F1–F5, C1, D1, D2, D8 | Log in, create a project, edits survive refresh, share with each other |
| **1** | Make maps fast | T1–T6, AI gateway + map generation v1 (one provider), expand-node shortcuts for real, import Markdown/PDF | A student uploads slides and gets an accepted map in under 2 minutes |
| **2** | Work together | C2–C4, C6, BYOK (§9.1), chat panel, D3, D5, D7, T7–T12 | Two people edit one board live, and BYOK works for at least two providers |
| **3** | Plan and track | PM1–PM5, PM7, timeline (D4), templates (D6), spaced repetition | A study group plans an exam schedule, a team plans a project, both on one canvas |
| **4** | Open up | MCP server, conversation import, exports, public links, offline, tablet, version history | Users can reach their boards from Claude/ChatGPT |

## 11. Working together (two maintainers)

Split into two tracks that meet at the op schema (§7.1), so neither person blocks the other:

| Track | Owns | First tasks |
| --- | --- | --- |
| **A: Canvas & UX** | Toolbar, editing, undo/redo, views (board/list/timeline), dashboard UI | Op model on the client, T1–T5, dashboard screens with mock data |
| **B: Backend & AI** | Auth, database, sync server, AI gateway, connectors, imports | Supabase setup, persistence of op batches, AI gateway with one provider, map generation pipeline |

Agree on the op schema and the API contract in week one, and write them down as a TypeScript package both sides import (`src/shared/ops.ts`). Then Track A can build against mock data while Track B builds the real backend.

Process (fits the GitHub setup that already exists):

- One GitHub Issue per feature ID in this PRD (e.g. "T3: Tab/Enter to create nodes"), labeled `track:canvas` or `track:backend-ai` and `P0`/`P1`/`P2`.
- A GitHub Project board with columns Backlog → Next → In progress → Review → Done, and one milestone per roadmap phase.
- Feature branches + PRs. The other person reviews (the branch protection already requires one approval).
- A short sync twice a week: what's merged, what's blocked, and whether the op schema needs a change.

## 12. Success metrics

| Metric | Target (after phase 1–2) |
| --- | --- |
| Time from sign-up to first map | Median < 2 min |
| AI map acceptance rate (nodes accepted / proposed) | > 70% |
| Weekly active boards per active user | ≥ 2 |
| Share rate (projects with ≥ 2 members) | > 30% of active projects |
| Return rate after 7 days | > 35% |
| AI cost per active user per month | Under the free-tier budget we set in §8.5 |

## 13. Risks

| Risk | Mitigation |
| --- | --- |
| Scope creep into a generic PM tool | Keep the student persona primary. PM features must reuse existing primitives |
| AI maps look plausible but are wrong | Source references on every node, preview before accept, evaluation set |
| AI costs grow faster than users | Quotas, caching, small models for small tasks, BYOK |
| Real-time sync is hard to get right | Use Yjs + Hocuspocus rather than building our own. Ship persistence first, live sync second |
| Canvas performance with large boards | Virtualize offscreen nodes, then WebGL if needed. Measure at 300 and 1,000 nodes |
| Two people, too many features | The roadmap phases are gates. Don't start a phase before the previous exit criteria are met |

## 14. Open questions

1. Is the primary audience students first, or do we want project teams equally from day one?
2. Pricing: free tier limits, and is there a paid plan with our AI included vs. BYOK-only?
3. Which provider do we start with for Kanvas AI? (Pick by output quality on our evaluation set and price, not by brand.)
4. Server-side vs. browser-only key storage as the default?
5. Do we keep the app UI in English only, or support Indonesian too (i18n from the start is cheaper than adding it later)?
6. Supabase or self-hosted backend?
7. Does a project contain one board or many? (This PRD assumes many.)
8. Who owns which track?
