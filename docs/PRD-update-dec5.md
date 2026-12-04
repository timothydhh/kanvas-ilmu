# PRD Update: KNOT demo sprint (5 Dec 2026)

**Goal:** by **17:00 WIB today**, the live site (https://kanvas-ilmu-main.vercel.app) demos the features below without breaking.
**Source:** the team's rough "Update PRD" notes, expanded and polished here.
**Owners:** Track A = @timothydhh (Canvas & UX), Track B = @nathanaeljs23 (Backend & Platform), Track C = @nicklj22 (AI & Friend).

Requirement IDs are `U<n>`. As before: one ID → one issue → one branch → one small PR. The rules in `AGENTS.md` still apply, except the sprint ownership exceptions in §3.

---

## 0. How to read this

| Priority | Meaning | Testing |
| --- | --- | --- |
| **P0 (big)** | Needed for the demo. Gets most of the time | Unit tests on new logic, plus one manual run on the live site |
| **P0 (small)** | Needed for the demo, but quick | Light: one test or one manual check |
| **P1** | Do after your P0s if there's time | Light |
| **Hacking Day** | Deliberately **not** built today (see §7) | n/a |

Size: **S** < 1 h, **M** 1–3 h, **L** 3–5 h.

**Rule for the day:** finish P0 before starting P1. If a P0 slips past 14:00, cut scope (the "Cut line" column), not quality.

---

## 1. Timeline (WIB)

| Time | What |
| --- | --- |
| **by 09:00** | **Contract freeze.** The 4 contract changes in §2 merged (or agreed in a PR). Everyone works against them; until then use mocks |
| 09:00–14:00 | Build P0s. Small PRs, merged as they go green |
| **14:00** | **P0 feature freeze.** Unfinished P0s are cut to their "Cut line" |
| 14:00–15:30 | P1s, bug fixes, polish |
| **15:30** | **Deploy:** B triggers a Render manual deploy and Vercel deploys `main`. B runs the smoke test |
| 15:30–16:30 | Whole team: click through the demo script (§8) on the live site; fix only blockers |
| **17:00** | Done. `main` frozen for the video recording |

---

## 2. Contract changes (needed by 09:00)

These are small and additive. Each needs approval from its author and reviewer tracks (`AGENTS.md` §4).

| # | File | Change | Author | For |
| --- | --- | --- | --- | --- |
| K1 | `src/shared/types.ts` + `ops.ts` | `GraphNode.w?: number`, `h?: number` (absent = default size). Add to `NODE_KEYS`, `NODE_PATCH_KEYS`, `NODE_OPTIONAL`, `ADD_NODE_DATA_KEYS`; limit 40–4000 px. Resize = `update_node` with `{ w, h }` (position still only through `move_nodes`). Boxes already have `w/h` and resize through `update_cluster` | A | U1 |
| K2 | `src/shared/types.ts` + `ops.ts` | Freehand strokes: new `NodeKind` `'drawing'`, with the path in a new optional `GraphNode.stroke?: { points: number[]; color: string; width: number }` (≤ 2000 points). Bumps nothing (additive) | A | U8 (P1, can come later) |
| K3 | `src/shared/ai.ts` + `api.ts` | `ai.assistant(request)` → NDJSON stream. Request: `{ boardId, baseVersion, message, fileIds?, selection?: { nodeIds, clusterId? }, conversationId? }`. The server picks the job (§U11). Stream events = existing C-3 events plus `{ type: 'route', kind: AiJobKind }` so the UI can show "Making a map…" | C | U11 |
| K4 | `src/shared/ai.ts` + `api.ts` | `ai.search(request)` → `{ results: SearchHit[] }`. Request: `{ projectId, boardId?, query, scope?: string[] }`, where `scope` is the stacked chips. `SearchHit = { nodeId?, boardId?, title, snippet, source: 'board' \| 'file' \| 'web', url?, fileId?, page?, confidence, conflict?: { with: string; note: string } }` | C | U3, U13 |
| K5 | `src/shared/api.ts` | `profiles.get(userId?)`, `profiles.update(patch)`, `profiles.uploadAvatar(file)`. `Profile = { userId, displayName, nickname?, avatarUrl?, role: 'student' \| 'worker' \| 'other', institution?, company? }`. `marketplace.list({ institution?, q? })`, `marketplace.publish(projectId, { title, description, priceIdr })`, `marketplace.use(listingId)` → new project id | B | U17, U18 |

---

## 3. Sprint ownership exceptions

Frontend work outweighs the backend today, so two vertical slices move to B and C **for this sprint only** (@timothydhh to confirm in the PR):

| Folder | Owner today | Why |
| --- | --- | --- |
| `src/assistant/` (new): the AI Assistant chat window | **C** | C owns the engine; one person builds the whole feature end to end |
| `src/profile/`, `src/marketplace/` (new), and `src/auth/LoginScreen.tsx` | **B** | B owns the data and API; Timothy keeps the canvas |

A still owns the app shell, routes and canvas. B and C add their screens through **one** small hook each: a route entry and a toolbar button. A reviews those PRs.

---

## 4. Track A: Canvas & UX (@timothydhh)

| ID | Pri | Size | Requirement | Acceptance criteria | Cut line |
| --- | --- | --- | --- | --- | --- |
| **U1** | **P0** | L | **Resizable, flexible nodes and boxes.** Nodes are bigger by default and resizable by dragging an edge or corner, like boxes. Boxes are resizable too. A box grows to fit a node dropped near its edge. Shortcuts `b` / `n`: press, then drag to draw the box or node at the dragged size (a click alone gives the default size) | Drag a corner → size changes live and persists after a refresh (K1). Text wraps inside the node. `b`+drag and `n`+drag create at the dragged size. 60 fps with 300 nodes | Skip auto-grow of boxes |
| **U2** | **P0** | M | **Node reading window.** Opening a node shows a small floating window with scrollable rich text (like an LLM answer: headings, lists, math), plus an "Ask assistant" button that opens U11 with the node selected. The Brief stays a separate feature. **Definition at a glance:** a toggle (`D` key or toolbar) shows each node's takeaway or definition under its title, so you can read without opening anything | Window opens and closes with the animation (U6), scrolls, and can be dragged. Toggle shows and hides takeaways for all nodes | Window not draggable |
| **U3** | **P0** | M | **Spotlight search** (`⌘K` / `Ctrl+K`, replaces the canvas command palette's search). Typing groups results by **Topic / Subtopic / Node / File**. `Enter` on a topic **locks it as a scope chip** ("Photosynthesis ›"), and further typing (e.g. "xylem") searches only inside it. Chips stack, and `Backspace` on an empty input pops one. The last row is always **"Search with AI: '<query>'"** → calls `ai.search` (K4) and shows hits with a source badge (board, file or web), plus a ⚠ conflict badge | Local search answers in < 50 ms on a 300-node board. Scope lock works 2 levels deep. Choosing a hit flies the camera to the node. AI row works against the mock, then the real API | AI hits shown as a plain list |
| **U4** | **P0** | M | **Sub-canvas fixes.** (a) **Slides:** one card per real page or slide, titled with its **file name** (no more phantom slide numbers when one slide was uploaded). Clicking a card shows the **page image** for PDFs (pdf.js in the browser, page from B's signed URL) or the **slide text** for PPTX. Multiple files are grouped by file. (b) **Notes** shows the uploaded notes (file name plus text). (c) **Diagrams** show AI-made diagrams (U15), plus a "+ Add your own diagram" image upload. (d) A sub-canvas with no material shows an **empty state** ("No notes yet: upload or ask the assistant"), not invented content | Upload 1 PDF of 3 pages → exactly 3 cards with the file name, and clicking shows the page. Upload 0 notes → empty state | Text-only cards for PDFs too |
| **U5** | **P0** | S | **Bug fixes.** (a) The "Coverage by box" panel after a PDF map can be **closed and dragged**, and starts collapsed. (b) `Alt+←` goes to the **previous page** (browser history), not always the Project menu. (c) **Bigger workspace:** the canvas pans and zooms without hard bounds; the minimap fits the content | Each verified by hand on the live site | n/a |
| **U10** | **P0** | S | **KNOT rename** (merge #139) and **dashboard polish**: project cards with a preview, recent projects first, empty state with "Create your first map". **Open in new tab:** middle-click or `⌘`-click a project opens it in a new browser tab, and a new tab opens on the dashboard. Needs the Vercel deep-link fix (`vercel.json`, already on `main`) | Title, logo and favicon say KNOT. `⌘`-click opens `/projects/<id>` in a new tab without a 404 | Skip the card previews |
| **U12** | **P0** | S | **Right-click → Source.** Right-clicking a node or box shows "Sources" in the context menu, listing the file, page and quote (or the web URL), and "Open source" jumps to it in the Slides or Notes sub-canvas | Works on an AI-made node from a PDF | n/a |
| U6 | P1 | S | **Apple-style motion:** spring scale and fade for every popup, window, menu and the assistant (`cubic-bezier(.2,.8,.2,1)`, about 250 ms). Respects `prefers-reduced-motion` | Feels smooth. No layout jank | n/a |
| U7 | P1 | M | **Focus view:** `F` (or the toolbar) opens a full-screen view of the selected node. **Arrow keys or WASD** move to the neighbouring node (by edges, otherwise spatially), and `Esc` exits | Walk 5 nodes with the keyboard | Arrows follow edges only |
| U8 | P1 | M | **Brush:** a pen tool (`P`) draws freehand strokes on the canvas (K2), with colour and width, and the eraser deletes a stroke | Strokes persist after a refresh | Single colour |
| U9 | P1 | M | **Tabs (cross-subject), like Google Docs tabs:** a tab strip on top of the canvas lists the project's boards, `+` creates one, and tabs can be renamed. Uses the existing `boards` API, so B needs no new endpoints | Create 2 tabs, switch between them, refresh | n/a |

---

## 5. Track B: Backend & Platform (@nathanaeljs23)

| ID | Pri | Size | Requirement | Acceptance criteria | Cut line |
| --- | --- | --- | --- | --- | --- |
| **U16** | **P0** | S | **File pages for the sub-canvas (backs U4).** `GET /files/:id` returns `{ name, mime, pageCount, url }`, where `url` is a signed URL valid for 10 min and `pageCount` comes from extraction (PDF pages, PPTX slides). `GET /files/:id/pages` returns the per-page text (from `file_chunks`) | Integration test: PDF → correct count. A non-member gets 404 | n/a |
| **U17** | **P0** | M | **Profiles and sign-up.** Migration: a `profiles` table (`user_id` PK → `auth.users`, `display_name`, `nickname`, `avatar_path`, `role`, `institution`, `company`, `updated_at`), with RLS letting you read profiles of people you share a project with and write only your own. Avatars go in a `avatars/` prefix of the private bucket, served by signed URL. API per K5. **UI (sprint exception):** an improved login page with **Sign in / Sign up** tabs (sign-up asks for the name, then Google or the email link), and a **Profile page**: photo, name, nickname, student or worker, institution or company | Sign up → profile row created with the name. Edit profile → refresh keeps it. Another user can't edit it (RLS test) | Profile page without photo upload |
| **U18** | **P1** | L | **Marketplace MVP (no payments).** Migration: `listings` (`id`, `project_id` snapshot copy, `seller_id`, `title`, `description`, `price_idr`, `institution`, `created_at`). `publish` copies the project's boards into a frozen template. `list` filters by **the buyer's institution first** (e.g. BINUS students see BINUS sellers first), then everything else. `use` copies the template into a new project for the buyer. Price is shown, and "Buy" says "Payments coming soon", so free templates work today. **UI:** a Marketplace page with a grid of cards, a filter by institution, and "Use template" | Publish → appears for a user of the same institution at the top. "Use template" → new project with the same boards | Free templates only, no institution ranking |
| **U19** | **P1** | S | **First-request discount and upload limit** (with C). The first AI job in a **new project** costs **0** of the monthly quota (30 jobs) **if** its input stays within the **starter limit: ≤ 3 files, ≤ 10 MB in total, ≤ 30 pages or slides, ≤ ~25k input tokens**. Larger input counts as normal, and the UI says why. Why these numbers: 30 pages ≈ 20–25k tokens, about one normal map call on Haiku (well under 1 cent), so it caps the giveaway while covering a typical lecture deck. Stored as `ai_jobs.discounted boolean` | Unit test: within limit → quota unchanged; over → −1 | n/a |
| U20 | P1 | M | **Live presence and avatar cursors** (also C3 from the main PRD). Supabase Realtime presence on channel `board:<id>`, free on our plan with no new tables: each viewer's avatar and name in the top bar, and **their cursor shown as their profile photo with the nickname under it**. Optionally your own cursor too (toggle) | Two browsers on one board see each other's cursor in < 300 ms | Avatars in the top bar only |
| **U21** | **P0** | S | **Friend progress** (follow-up from #137): the Postgres `boards.get` port fills `progress` and `progressTracking`, so "what next?" and quizzes use real mastery | Contract test passes against Postgres | n/a |
| **U22** | **P0** | S | **Release:** Render manual deploy at 15:30, smoke test (`smoke.mjs` + AI job) against the live site, check the env (`AI_EMBEDDING_MODEL` unset, quota 30), confirm the Anthropic spend limit is set (Nick) and the Supabase auth URLs | Smoke test green at 15:45 | n/a |
| U23 | P2 | S | Security hardening migration: fix `search_path` on 4 functions, and revoke `anon` execute on `owns_conversation` / `touch_conversation` (Supabase advisor) | Advisor shows 0 of these warnings | Skip today |

---

## 6. Track C: AI & Friend (@nicklj22)

| ID | Pri | Size | Requirement | Acceptance criteria | Cut line |
| --- | --- | --- | --- | --- | --- |
| **U11** | **P0** | L | **AI Assistant: one chat window replaces "Ask AI".** A floating chat window (about 380×560, bottom-right, drag- and minimise-able), styled like Claude's chat: message bubbles, streaming text, an attach button, and the selected node(s) shown as chips. **No more choosing the input type:** the server **routes** each message (K3) using cheap rules first, then a small model call only when it's ambiguous: file attached and no map yet → `generate_map`; "explain / what is X" → `explain_term`; "expand / more about" plus a selected node → `expand_node`; pasted markdown or outline → `import_markdown`; otherwise → `chat` (Friend). Proposals still arrive as a **proposed batch the user accepts** (settled rule). **Can edit sub-canvases:** with a sub-canvas open, its nodes are in scope, so "add the Krebs cycle to my notes" proposes ops inside that sub-canvas | 5 test messages route correctly (eval in `evals/`). The old Ask AI dialog is removed. Accepting a proposal from chat changes the board | Rules-only routing (no model call) |
| **U13** | **P0** | M | **Search with AI (backs U3).** `ai.search`: (1) **board and files first**, using embeddings if on, otherwise keywords (C2.2 exists); (2) **"what's missing" lookup:** if the board's material doesn't cover the query, look it up **outside the sources**, with **Wikipedia's free API first** and Claude web search only behind a flag (`AI_WEB_SEARCH=on`, at most 2 searches per request, because it's billed per search); (3) return hits with source and confidence. It never generates a map, only finds things. **Conflict rule:** when two sources disagree, show **both**; course material ranks above the web (C2.5), the newer source above the older when both are course material, and a `conflict` note explains the difference | Evals in `evals/search/`: **messy content** (OCR noise, broken lines, mixed Indonesian/English, duplicate headings) still finds the right node in the top 3 for ≥ 8 of 10 queries; **conflicts:** 5 cases where the file and the web disagree each return both, the file first, with a `conflict` note | Board and file search only, without web |
| **U14** | **P0** | L | **Sources and fact-checking for every statement.** Every AI-written statement (node takeaway or content sentence) carries a source: a file and page with a quote, or a web URL, or is marked `general knowledge` (`origin.grounded = false`, C2.5). After generation, a **fact-check pass** (cheap model, batched in one call per map) checks each statement against its cited quote and labels it **supported / partly / unsupported**. Unsupported statements get a ⚠ and are left out of the auto-accept set. **Add explanation beyond retrieval:** when the file's explanation is thin, the expand or explain jobs may add a short web-backed explanation, clearly marked "From the web" with its URL | On the sample PDF: every node has ≥ 1 source or is marked general knowledge. A planted wrong statement is flagged. The fact-check adds < 30% to the job's cost (logged in `ai_jobs`) | Sources only, fact-check pass skipped |
| U15 | P1 | M | **Diagrams auto-filled.** For a map from a file, generate up to 3 diagrams (flow, cycle, hierarchy) as **Mermaid**, from the nodes, and place them in the Diagrams sub-canvas (rendered in the browser). If none fit, leave it empty so the user can add their own (U4c) | The sample PDF yields ≥ 1 sensible diagram | Skip |
| U19c | P1 | S | Reports input size (files, pages, estimated tokens) on each job, so B can apply the starter limit (U19) | Field present on `ai_jobs` | n/a |
| U24 | P1 | S | **Slide and PPTX text.** PPTX is **not converted to PDF** (LibreOffice doesn't fit Render's free tier; it would cost money and time). The existing OOXML extractor gives per-slide text with the slide number; nodes cite `{ fileId, page: slide }`. The UI tells users "For slide images, export to PDF first" | PPTX upload → one text card per slide | n/a |

---

## 7. Deliberately not today (Hacking Day)

These were marked "in refinement at Hacking Day" and stay there. The Hackvidia finals rule says the functional product is built **during** the 24 h Hacking Day with commit checkpoints, so keeping them for the finals is also the safe choice:
1. Physics mode (toggle): dragged nodes push and bounce other nodes.
2. "Bubble" boxes: a node dragged against the edge stretches the box, then pops out past a threshold, like cell division.
3. iOS-style canvas shake when creating a node.

**Ask the committee** (contacts in the guidebook, p.16) whether this existing repo may be shown or extended at the finals. That decides how much of today's work carries over.

---

## 8. Demo script (tested 15:30–16:30)

1. Open the site → **Sign up** with Google → fill in the profile (BINUS, student, photo).
2. Dashboard (KNOT) → New project "Biology" → the **AI Assistant**: attach a lecture PDF, type "make me a map" → accept the proposal.
3. Resize a node, open it (reading window), toggle **definitions at a glance**.
4. **Right-click → Source** → jumps to the PDF page in the **Slides** sub-canvas.
5. `⌘K` → "Photosynthesis" `Enter` (locked) → "xylem" → **Search with AI** → a web hit with a ⚠ conflict note.
6. Assistant: "explain the Calvin cycle simply" → explanation, with the fact-check badges.
7. Second tab "Chemistry" (cross-subject), if U9 is done.
8. Share with a teammate → their **avatar cursor** moves on the board, if U20 is done.
9. **Marketplace** → publish "Biology" → teammate (same institution) sees it on top → Use template, if U18 is done.

---

## 9. Risks

| Risk | Mitigation |
| --- | --- |
| Supabase's built-in email sends only a few emails an hour | Demo with **Google sign-in**; `demo-login.mjs` for a backup account |
| Render free tier sleeps (30 s cold start) | Open the site 2 min before demoing |
| AI spend from the public link | Anthropic monthly spend limit (Nick), 30 jobs a month per user, web search off by default |
| Contract PRs not approved by 09:00 | Work against mocks; the author merges once one reviewer approves, and the rest review after |
| `main` moves fast and PRs go BEHIND | Auto-merge with "update branch"; small PRs |

---

## 10. Decisions to check

- **@timothydhh:** the ownership exceptions in §3 (`src/assistant/` → C; `src/profile/`, `src/marketplace/`, `LoginScreen.tsx` → B).
- **@nicklj22:** Wikipedia-first web lookup with Claude web search behind a flag; the conflict-ranking rule in U13; no PPTX→PDF conversion (U24).
- **All:** the starter limit numbers in U19 (≤ 3 files, 10 MB, 30 pages, ~25k tokens).
