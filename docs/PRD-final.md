# KNOT Final PRD: collaboration + AI chatbot sprint (5 Dec 2026)

**Goal:** by **18:00 WIB today**, the live site (https://kanvas-ilmu-main.vercel.app) demos the **two main features**:
1. **Collaboration:** two or more people on one board see each other's edits live, who is online, and each other's cursor as a profile photo with a name.
2. **AI chatbot:** one floating chat window (like Claude's) that understands what you want, builds and edits the map, explains, quizzes, and cites its sources.

Everything else from the earlier draft is either a **light task** (quick, lightly tested) or **roadmap** (not today).

**Owners:** A = @timothydhh (Canvas & UX), B = @nathanaeljs23 (Backend & Platform), C = @nicklj22 (AI & Friend). Requirement IDs `U<n>` match the earlier draft; new ones start at U25. As before: one ID → one issue → one branch → one small PR. `AGENTS.md` still applies, except §3.

---

## 0. Two tiers of work

| Tier | What | How we work on it |
| --- | --- | --- |
| **HEAVY** | High risk **and** high impact: the two main features and what they depend on | Gets the best hours and the strongest model. Unit and integration tests on new logic. Reviewed by the other track. Tested live in two browsers |
| **LIGHT** | Low risk or low impact: polish, small fixes, nice-to-haves | Build it quickly, run **one** test or click-through, merge. **No deep debugging:** if it fights back for more than 30 min, cut it to its cut line or drop it |

**Order:** your HEAVY tasks first. LIGHT tasks fill gaps (waiting for review, CI, a teammate). Size: **S** < 1 h, **M** 1–3 h, **L** 3–5 h.

---

## 1. Timeline (WIB)

| Time | What |
| --- | --- |
| **by 10:00** | **Contract freeze:** K1, K3, K5, K6 in §2 agreed (merged or approved). Until then, work against mocks |
| 10:00–15:00 | HEAVY tasks |
| **15:00** | **HEAVY freeze.** Anything unfinished is cut to its cut line |
| 15:00–16:30 | LIGHT tasks, integration fixes |
| **16:30** | **Deploy:** B runs a Render manual deploy, Vercel deploys `main`, and B runs the smoke test |
| 16:30–17:30 | Whole team: demo script (§7) on the live site **in two browsers / two accounts**; fix blockers only |
| **18:00** | Done. `main` frozen for the video |

---

## 2. Contract changes

All are additive. Each needs approval from its author and reviewer tracks (`AGENTS.md` §4).

| # | File | Change | Author → reviewers | For |
| --- | --- | --- | --- | --- |
| **K6** | **new `src/shared/realtime.ts`** | The **live channel** contract. Channel `board:<boardId>`, **private** (only project members can join; Supabase Realtime authorization through RLS on `realtime.messages`). **Server → clients:** event `ops`, `{ batch: OpBatch, version: number }`, sent after a batch is saved. **Client → clients:** event `cursor`, `{ userId, x, y }` in board coordinates, throttled to ≤ 20/s, plus `null` when the cursor leaves. **Presence state:** `{ userId, displayName, nickname?, avatarUrl?, color, viewingBoardId }`. `color` is derived from `userId` (a stable hash → one of 8 theme colours) | B → A | U25, U20 |
| **K5** | `src/shared/api.ts` | `profiles.get(userId?)`, `profiles.update(patch)`, `profiles.uploadAvatar(file)`. `Profile = { userId, displayName, nickname?, avatarUrl?, role: 'student' \| 'worker' \| 'other', institution?, company? }`. Plus `projects.members(projectId)` → `Profile[]` with roles, for the online list | B → A | U17, U20 |
| **K3** | `src/shared/ai.ts` + `api.ts` | `ai.assistant(request)` → NDJSON stream. Request: `{ boardId, baseVersion, message, fileIds?, selection?: { nodeIds, clusterId? }, subCanvas?: { nodeId, kind }, conversationId? }`. The server picks the job (U11). Stream = the existing C-3 events plus `{ type: 'route', kind: AiJobKind }` and `{ type: 'text', delta }` for chat text | C → A, B | U11 |
| K1 | `src/shared/types.ts` + `ops.ts` | `GraphNode.w?`, `h?` (40–4000 px) in all node allow-lists. Resize = `update_node { w, h }` | A → B, C | U1 (LIGHT) |
| K4 | `src/shared/ai.ts` + `api.ts` | `ai.search({ projectId, boardId?, query, scope? })` → `{ results: SearchHit[] }`, where `SearchHit = { nodeId?, title, snippet, source: 'board' \| 'file' \| 'web', url?, fileId?, page?, confidence, conflict? }` | C → A | U13 (LIGHT) |
| K7 | `src/shared/api.ts` | *(only if U26 is done)* `comments.list(boardId)`, `comments.add({ boardId, nodeId, body, parentId? })`, `comments.resolve(id)` | B → A | U26 |

---

## 3. Sprint ownership exceptions (for today only; @timothydhh confirms)

| Folder | Owner today | Why |
| --- | --- | --- |
| `src/assistant/` (new): the chat window | **C** | Nick builds the chatbot end to end, so Timothy is free for the collaboration client |
| `src/profile/` (new) and `src/auth/LoginScreen.tsx` | **B** | B owns profiles; the login page needs the sign-up step that creates one |
| `src/api/real/realtime.ts` (new): the browser side of the live channel | **B** | It is part of the real C-2 client, which B already owns |

A keeps the app shell, routes, canvas and board store, and reviews the one-line hooks (route, toolbar button) that B and C add.

---

## 4. Track A: Canvas & UX (@timothydhh)

### HEAVY
| ID | Size | Requirement | Acceptance criteria | Cut line |
| --- | --- | --- | --- | --- |
| **U25-A** | L | **Apply teammates' edits live.** Subscribe to the board channel (B's `realtime.ts`). When an `ops` event arrives: if `version` = local version + 1, `applyOps` it into the board store **without** adding it to your undo history; if a version was missed, refetch the board (`boards.get`). Your **own** batches coming back are ignored (match by `batchId`). If you have unsaved local edits when a remote batch lands, rebase: re-validate your pending batch against the new snapshot, resubmit, and on `conflict` show "A teammate changed this; your edit was reapplied/dropped" | Two browsers: add, move, rename and delete in one → visible in the other in < 1 s, with no refresh. Undo in B doesn't undo A's edits. Kill the network in one browser, edit in the other, reconnect → caught up | On any version gap or conflict: refetch the whole board |
| **U20-A** | M | **Online list and live cursors.** Top bar: avatars of everyone on the board (from presence), with a tooltip of name and role; your own first. On the canvas: each teammate's cursor drawn as their **profile photo with the nickname under it**, in their colour, moving smoothly (interpolated, `transform` only, no React re-render per frame, as in `useCanvasCamera.ts`). Clicking an avatar flies the camera to that person's cursor | Two browsers → each sees the other's avatar and cursor; 60 fps with 300 nodes and 3 cursors | Avatars in the top bar only, no cursors |

### LIGHT (quick, one check each)
| ID | Size | Requirement | Cut line |
| --- | --- | --- | --- |
| U1 | M | Resizable nodes (K1) and boxes by dragging a corner; bigger default node size; `b`/`n` + drag create at the dragged size | Resize nodes only |
| U2 | M | Node reading window: a floating, scrollable rich-text view of a node, with an "Ask assistant" button that opens U11 with that node selected. Toggle `D` shows each node's takeaway under its title | No toggle |
| U5 | S | Bugs: "Coverage by box" panel can be closed and dragged and starts collapsed; `Alt+←` goes to the previous page; no hard canvas bounds | — |
| U10 | S | Merge KNOT rename #139; small dashboard polish; `⌘`-click opens a project in a new tab | Rename only |
| U12 | S | Right-click a node or box → "Sources" (file, page, quote or URL) | — |
| U3 | M | Spotlight search `⌘K` with Topic / Subtopic / Node groups, `Enter` locks a scope chip, and a last row "Search with AI" (K4) | Local search only, no AI row |
| U4 | M | Sub-canvas fixes: one card per real page with the **file name**; empty state when there's no material; Notes shows uploaded notes | File name and empty state only |
| U6 | S | Apple-style spring animation on popups (respects reduced motion) | — |

---

## 5. Track B: Backend & Platform (@nathanaeljs23)

### HEAVY
| ID | Size | Requirement | Acceptance criteria | Cut line |
| --- | --- | --- | --- | --- |
| **U25-B** | L | **The live channel.** (a) Migration: Realtime authorization, an RLS policy on `realtime.messages` so a user can join `board:<id>` only with read access to that board's project (reusing `has_project_role`). (b) After `submitOps` commits, the server broadcasts `{ batch, version }` on `board:<id>` through the Realtime REST broadcast API (service role, fire-and-forget, no slowdown of the save). (c) `src/shared/realtime.ts` (K6) and `src/api/real/realtime.ts`: `subscribe(boardId, { onOps, onPresence, onCursor })` → `Unsubscribe`, handling reconnects; the mock API gets an in-memory version so A can work offline | Integration test: user 1 saves → user 2's subscription gets the batch. A **non-member cannot join** the channel (RLS test). The save path stays < 50 ms slower | Public channel named with an unguessable board id, if Realtime RLS fights back (note it as a known gap) |
| **U17** | M | **Profiles and sign-up.** Migration: a `profiles` table (`user_id` → `auth.users`, `display_name`, `nickname`, `avatar_path`, `role`, `institution`, `company`, `updated_at`), auto-created on sign-up by a trigger from the Google name and picture. RLS: read profiles of people you share a project with, write only your own. Avatars in the private bucket under `avatars/`, served by signed URL. API per K5. **UI:** a login page with **Sign in / Sign up** tabs, and a **profile page** (photo, name, nickname, student or worker, institution or company) | Google sign-up → profile with the Google name and photo. Edit → persists after a refresh. Another user can't edit it (RLS test) | No photo upload (Google photo only) |
| **U20-B** | S | **Presence data:** `realtime.ts` tracks presence with the K6 payload from the profile; `projects.members` (K5) for the full member list with roles | Two clients see each other in presence state | — |

### LIGHT
| ID | Size | Requirement | Cut line |
| --- | --- | --- | --- |
| U21 | S | Postgres `boards.get` port fills `progress` and `progressTracking`, so Friend's "what next" and quiz use real mastery (follow-up from #137) | — |
| U16 | S | `GET /files/:id` → `{ name, mime, pageCount, url }` (signed URL, 10 min) for U4 | Name and page count only |
| U22 | S | Release at 16:30: Render deploy, smoke test, env check, Anthropic spend limit confirmed (Nick), Supabase auth URLs | — |
| U26 | L | *Optional, only if HEAVY is done by 14:00:* **comments** on nodes (K7): a table with RLS (commenter role and up can write), threads, resolve, @mention of a project member; a side panel UI. New comments arrive live over the U25 channel | Skip |
| U19 | S | Starter discount: the first AI job of a new project costs 0 quota if ≤ 3 files, ≤ 10 MB, ≤ 30 pages, ≤ ~25k tokens | Skip |

---

## 6. Track C: AI & Friend (@nicklj22)

### HEAVY
| ID | Size | Requirement | Acceptance criteria | Cut line |
| --- | --- | --- | --- | --- |
| **U11** | L | **The AI chatbot.** A floating chat window (about 380×560, bottom-right, draggable and minimisable, opens with an Apple-style spring), styled like Claude: streaming bubbles, an attach button, selected nodes shown as chips, a "Stop" button. It **replaces the "Ask AI" dialog**: the user just types, and the server **routes** (K3), with rules first and a small model call only when ambiguous: file attached and the board empty → `generate_map`; "explain / what is …" → `explain_term`; "expand / more on" plus a selected node → `expand_node`; pasted outline → `import_markdown`; "what next / quiz me" and everything else → `chat` (the Friend engine from #137). Map changes arrive as a **proposed batch the user accepts** (settled rule), shown in the chat as "Proposed 12 nodes: Accept / Review / Discard". **Edits sub-canvases:** with a sub-canvas open, it is in scope. **History:** the conversation persists per board (existing `conversations` / `messages` tables) and reloads after a refresh | Eval in `evals/assistant/`: 10 messages route correctly in ≥ 9. Live: attach a PDF + "make a map" → proposal → accept → saved. "Quiz me" → question → answer graded. Refresh → history is still there. The old Ask AI dialog is gone | Rules-only routing; no sub-canvas scope |
| **U14** | L | **Sources and fact-checking.** Every AI statement carries a source (file + page + quote, or URL) or is marked general knowledge (`origin.grounded = false`). One batched **fact-check pass** per answer (cheap model) labels each statement supported / partly / unsupported; unsupported ones get a ⚠ and aren't auto-accepted. The chatbot's answers show the sources as small chips (click → U12) | Sample PDF: every node has a source or is marked general. A planted wrong statement is flagged. The fact-check adds < 30% to the job cost (`ai_jobs`) | Sources only, no fact-check pass |

### LIGHT
| ID | Size | Requirement | Cut line |
| --- | --- | --- | --- |
| U13 | M | `ai.search` (K4): board and files first; if not covered, **Wikipedia's free API**; Claude web search only behind `AI_WEB_SEARCH=on` (≤ 2 searches). Conflicts show both sides, course material first, with a note. Small eval: messy text and 3 conflict cases | Board and files only |
| U15 | M | Up to 3 Mermaid diagrams from a file map into the Diagrams sub-canvas | Skip |
| U24 | S | PPTX stays text per slide (no PDF conversion: it doesn't fit Render's free tier); the UI says "export to PDF for slide images" | — |

---

## 7. Demo script (tested 16:30–17:30, two browsers)

1. **Browser 1 (you):** Sign up with Google → the profile shows your Google photo → set institution "BINUS", student.
2. New project "Biology" → open the **chatbot** → attach a lecture PDF, type "make me a map" → proposal → **Accept**.
3. Ask "what is the Calvin cycle?" → explanation with **source chips** and a fact-check badge → click a chip → the PDF page.
4. Share the project with a teammate as **editor**.
5. **Browser 2 (teammate):** open the board → **both see each other's avatars in the top bar** and **each other's cursors with photo and name**.
6. Teammate adds and moves a node → it appears **live** in browser 1, with no refresh. Browser 1 undoes its own edit → the teammate's edit stays.
7. Browser 1: "quiz me on this" → the chatbot asks a question → answer → graded.
8. *(If U26 is done)* the teammate comments "@you check this" on a node → it appears live.

---

## 8. Not today (roadmap, for the proposal and video)

- **Full simultaneous co-editing of the same node (Yjs/CRDT).** Today's live updates send whole saved changes; two people typing in the *same* node at once resolve by "last save wins, with a notice".
- Version history, exports, public links, MCP, digest emails (old Phase 4).
- Planner features: timeline, review queue and spaced repetition, tasks from notes, long-term Friend memory (old Phase 3).
- Marketplace and the brush tool, tabs, focus view (earlier draft U18, U8, U9, U7).
- **Hacking Day items:** physics, bubble boxes, canvas shake. The finals rule says the product is built during the 24 h Hacking Day; **ask the committee** (guidebook p.16) whether this repo may be shown or extended there.

---

## 9. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Supabase Realtime authorization (RLS on `realtime.messages`) is new to us | Live updates late | Cut line: public channel with an unguessable board id. Decide by 13:00 |
| A version gap or reconnect makes boards drift apart | Edits look lost | Any gap → refetch the board (U25-A cut line). Never apply out of order |
| Supabase's built-in email sends only a few emails an hour | Sign-up stalls | **Google sign-in** for the demo; `demo-login.mjs` as a backup |
| Render free tier sleeps (30 s cold start) | First click is slow | Open the site 2 min before the demo |
| AI spend from the public link | Cost | Anthropic spend limit (Nick), 30 jobs a month per user, web search off |
| Contract PRs not approved by 10:00 | Work blocked | Work against mocks; merge once the main reviewer approves |

---

## 10. Decisions to check

- **@timothydhh:** the §3 exceptions (chat window → C; profile, login and `realtime.ts` → B); U25-A's rule that remote edits never enter your undo history.
- **@nicklj22:** routing rules in U11; the fact-check cost budget (< 30%); Wikipedia-first search.
- **All:** comments (U26) only if the HEAVY work is done by 14:00.
