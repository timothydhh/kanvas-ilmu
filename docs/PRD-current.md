# KNOT: current product (as built, 5 Dec 2026)

What is on `main` today, after the 5 Dec sprint (PRD-final) and Timothy's follow-ups up to #196. The feature list describes behaviour, not plans. §4 lists where features clash with each other; §5 lists what to fix first.

Live: API `https://kanvas-ilmu-api.onrender.com` (Render, free tier, sleeps when idle), web `https://kanvas-ilmu-main.vercel.app`, database and auth on Supabase.

## 1. Product in one line

A 2D canvas where a student turns their own course material into a map of boxes (topics), nodes (concepts, tasks, notes, media) and typed edges, learns it with an AI tutor that cites the material, tracks private mastery, and works on the same board live with friends.

## 2. Features

### 2.1 Accounts and profiles
| Feature | Behaviour | PR |
| --- | --- | --- |
| Sign in / sign up | Google, or email magic link; Sign in / Sign up tabs. Email rate limit shows "try again later", not "invalid email" | #144, #157 |
| Profile page `/profile` | Photo upload (PNG/JPEG/WebP ≤ 2 MB, public `avatars` bucket), display name, nickname, role (student / worker / other), institution, company. Email can't be changed | #157 |
| Profile visibility | You see your own profile and those of people you share a project with | #157 |

### 2.2 Dashboard and projects
| Feature | Behaviour | PR |
| --- | --- | --- |
| Workspaces, folders, projects | Study or project boards, with thumbnails rendered after saves | earlier, #103 |
| Open in new tab | Cmd/Ctrl-click a project card | #175 |
| Save as template | Duplicate a board as a new project | #180 |
| Sharing | Members with roles, email invites, invite links; from the dashboard and from the **Share** button inside a board | earlier, #191 |

### 2.3 Canvas
| Feature | Behaviour | PR |
| --- | --- | --- |
| Boxes, nodes, typed edges | Every change is an op batch with undo/redo; positions only change via `move_nodes` | earlier |
| Create by hand | `b` box, `n` node, notes; manual **image / PDF / PPTX / link** nodes with placeholder pages (no AI) | earlier, #188 |
| Node content | Double-click opens the node brief: editable **takeaway** and **content**, "Ask AI about this node", per-kind fields, status, sources, comments. Works for loose nodes | #192, #122 |
| Reading view | Floating QuickLook of a node, with "Ask assistant"; `D` toggles takeaways under titles | #174 |
| Resize nodes | Drag a corner (`w`/`h`, 40–4000 px) | #166 |
| Drag boxes | A box and its nodes move together as one undo step | #193 |
| Borderless canvas | Nodes can move across the whole 0–20000 px contract range | #194 |
| Sections sidebar | Named regions (invisible boxes) to jump to | #195 |
| Dependencies | `blocks` edges and an automatic "Blocked" badge | #126 |
| Copy / paste / duplicate / align | Cmd+C / V / D, alignment guides, Cmd+G group, Cmd+A select all | #119, #189 |
| Search | Spotlight (Cmd+K or Cmd+F, header button) with Topic / Subtopic / Node groups, a lockable box scope chip, and "Search with AI" | #109, #177, #190 |
| Filters | Fade nodes that don't match a preset filter | #163 |
| Views | Canvas, Board (kanban), List, **Timeline** (Gantt, drag date bars) | #129, #181 |
| Sub-canvas | One card per real page of a file, with the file name and an empty state | #176, #185, #187 |
| Right-click → Sources | File, page, quote or URL for a node or box | #164 |
| Minimap, zoom, fit | Cmd + / − / 0 | #109, #189 |
| Toolbar | Retractable left toolbar (remembered per browser) | #190 |
| Look and feel | Spring animations (respect reduced motion), Apple-style design pass, KNOT branding | #167, #196, #183 |

### 2.4 Learning
| Feature | Behaviour | PR |
| --- | --- | --- |
| Mastery | New / learning / mastered / review per node, **private per user** | earlier |
| Coverage by box | Panel with progress per box; closable and draggable | #159 |
| Review queue | Spaced-repetition list of nodes to review | #179 |
| Comments | Threads, replies, resolve, @mentions in the node brief | #178 |

### 2.5 Collaboration (live)
| Feature | Behaviour | PR |
| --- | --- | --- |
| Live edits | Saved batches reach everyone on the board in about a second over Supabase Realtime (private channel `board:<id>`, members only) | #153, #173 |
| Presence | Avatars of everyone on the board (photo, name, colour) | #153, #173 |
| Live cursors | Each person's pointer with their name and colour, ≤ 20 updates/s | #153, #173 |
| Offline demo mode | Without a backend, two tabs of the same browser share edits, cursors and avatars | #182 |

### 2.6 AI
| Feature | Behaviour | PR |
| --- | --- | --- |
| Assistant chat window | One floating chat (Cmd+J, `/`, toolbar, node brief, reading view). Picks the job from the message: generate a map, expand, explain, quiz, what next. Keeps history | #148–#150, #171 |
| Map from a file or topic | Streams box by box; AI output is always a **proposal** you accept; layout is computed, not chosen by the model | earlier |
| Sources and fact-check | Every statement cites file + page + quote or a URL; map nodes from a file are checked against the pages on a cheap model | #151, #168, #172 |
| Search | Board, then its files, then Wikipedia (`AI_WIKIPEDIA=off` disables) | #155 |
| Friend | Uses your real mastery for "what next" and quizzes; graded answers update mastery on the canvas | #137, #152, #171 |
| Material first | Expansions stay grounded in the student's files and flag discrepancies | #132, #145 |
| Quota | 30 AI jobs a month per user (chat included). The first small job in a new project (≤ 3 files, ≤ 10 MB, ≤ 30 pages) is free | #99, #160, #161 |

## 3. Data and where it lives

| Data | Stored | Shared with teammates live? |
| --- | --- | --- |
| Board (boxes, nodes, edges, content, dates, sizes) | Postgres, via op batches | **Yes** |
| Mastery / review status | Postgres `user_node_progress` (private) | No, by design |
| Profile and photo | Postgres `profiles` + `avatars` bucket | Yes (presence) |
| Files and extracted pages | Storage bucket `files` + `file_chunks` | Yes |
| **Comments** | **Browser memory only** (lost on reload) | **No** |
| **Sections** | **localStorage per browser** | **No** |
| Toolbar collapsed, filters | localStorage / view state | No (personal, fine) |

## 4. Feature conflicts found

Ranked by demo and user impact.

| # | Conflict | Why it matters | Severity |
| --- | --- | --- | --- |
| C1 | **Cmd+A twice deletes every node** (#189) on a **shared live board** (#173) | One stray double-press wipes the board for everyone at once. Undo only works in the browser that did it, and fails if a teammate edited in between | **High** |
| C2 | **Comments are local only** (#178) but the board is **collaborative** (#173) | A teammate never sees your comment; it also disappears on reload. Looks broken in a two-person demo | **High** for the demo |
| C3 | **Sections are per-browser** (#195) on a **shared board** | Your sections don't exist for your teammate, and are lost on another device | Medium |
| C4 | **Manual PDF/PPTX nodes show placeholder pages** (#188) while the **sub-canvas shows real pages** (#185, #187) | Two different "file" experiences; a placeholder page can look like real content | Medium |
| C5 | **Resized nodes** (#166) vs **AI layout** (`src/shared/layout.ts` uses a fixed 210 px width) | Accepting an AI proposal can lay new nodes over a node that was made bigger | Medium |
| C6 | **Cmd+0 / Fit** fits **boxes only** (#189) on a **borderless canvas** (#194) with **loose nodes** (#192, #188) | Loose nodes far from any box are left off screen; with no boxes, Fit does nothing | Low |
| C7 | **Offline two-tab mode** (#182) is the fallback whenever the API has no realtime | If the web app is built without the Supabase settings, it silently falls back to "live" between tabs of one browser only, which can hide a broken real setup during testing | Low |
| C8 | **Two search entry points**: Cmd+K and Cmd+F (+ header button) open the same Spotlight (#190); Cmd+F replaces the browser's find | Redundant, and users who expect browser find lose it | Low |
| C9 | **Several Ask AI entry points** (Cmd+J, `/`, toolbar, brief, reading view) | Consistent (one event, all metered by the quota); `/` only works for editors, the brief button works for everyone | Low, by design |
| C10 | **Kanban / List / Timeline** (#129, #181) edit task fields; **filters** (#163) only fade nodes on the canvas | Filters don't carry over to the other views | Low |

No conflicts found in: undo vs live edits (remote batches skip undo history), private mastery vs review queue and Friend (both read your own rows), quota vs free first job, and box drag vs live sync (both are ordinary op batches).

## 5. Fix list

| Priority | Fix | Owner | Size |
| --- | --- | --- | --- |
| P0 | C1: Cmd+A only selects; deleting all needs Delete plus a confirm ("Delete 42 nodes for everyone?") | Track A | S |
| P0 | C2: comments backend (K7: table + RLS, `comments.list/add/resolve`, live over the board channel) and swap the UI handlers to it | Track B + A | M |
| P1 | C3: store sections on the board (an op, or `boards.meta`) so they sync | Track A + B | S–M |
| P1 | C5: pass each node's `w`/`h` into `layoutBoard` | Track C | S |
| P2 | C4: label placeholder pages "Preview", or link manual file nodes to an uploaded file to show real pages | Track A | S |
| P2 | C6: Fit uses boxes **and** loose nodes | Track A | S |
| P2 | C7: show a "Live: this browser only" badge when the fallback is active | Track A | S |
| P2 | C8: keep Cmd+K for Spotlight, give Cmd+F back to the browser (or only take it when the canvas is focused) | Track A | S |

## 6. Not built (cut or roadmap)

U15 Mermaid diagrams, U24 PPTX "export to PDF" note, the marketplace, mobile layout, i18n.
