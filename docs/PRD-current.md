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

## 7. Merge with EDO's final PRD (5 Dec)

Rule used: where EDO's PRD conflicts with this PRD (or with what is already built), **this PRD wins** and EDO's version is listed in 7.1 only for the record. Everything in EDO's PRD that doesn't conflict is added in 7.2–7.4.

### 7.1 Conflicts: we keep ours

| Topic | EDO's PRD | What we keep (this PRD / main) |
| --- | --- | --- |
| Live collaboration | Phase 2 (M7–8), simultaneous editing with CRDT/Yjs | Already live: op batches + Supabase Realtime, presence, cursors (§2.5) |
| Kanban, timeline, task nodes | Phase 2 (M7–8) | Already built (§2.3) |
| Editing rights | Collaborators edit only their own placements; the owner's concept core is read-only | Owner / editor / commenter / viewer roles; editors edit the whole board |
| Data model | Concepts shared account-wide across subjects, "placements", duplicate detection | One board per project; nodes belong to a board |
| AI allowance unit | Raw token balance (300k / 4M / 6M) | **AI jobs per month** (30 on Free) + free first small job. §8 gives the token equivalent so plans can still be marketed |
| File limits | No file-count or page limits | Files up to 50 MB; the free-first-job rule uses ≤ 3 files / 10 MB / 30 pages |
| Coverage display | Only right after an upload | Coverage header and "Coverage by box" panel always available |
| Project mode | Tasks/kanban only behind templates, never on the first screen | New project dialog offers Study / Project; Board / List / Timeline views |
| Font | Plus Jakarta Sans | System font (SF) from the design pass (#196) |
| Tech stack | Fastify option, pg-boss, Yjs | Hono + Zod, our own Postgres queue, Supabase Realtime |

### 7.2 Added: features (Phase 1)

| Feature | From EDO | Notes for us |
| --- | --- | --- |
| **Full map or skeleton** | Clarifying chip: full AI map, or a skeleton the student fills in ("recommended for learning") | Fits AI-as-proposal; a skeleton is a proposal with titles only |
| **Staged proposals** | ~15 essential concepts first, the rest on request; accept per group or per item (add / ignore / delete) | Extends the current accept flow |
| **Ask-to-find** | "Where's the part about X?" (ID/EN, typo-tolerant): camera flies to the match and highlights related concepts; ≥ 90% correct on the eval set | Builds on Spotlight + `ai.search` + Friend `focus/highlight` actions |
| **Study path** | "What should I study first?" ordered by prerequisite / part-of links and the student's progress | Builds on Friend "what next" (#137, #152) |
| **Expansion labels** | Expansions labelled "from your material (page)" or "AI-added"; conflicting sources side by side; no confidence scores | Matches U14 sources + C2.5 discrepancies |
| **Maps in the material's language**, ≤ 3 clarifying questions | | Prompt rule |
| **Quizzes** | 6 formats; Easy = recall, Medium = apply, Hard = combine concepts; private quiz history per canvas; past-paper bank with step-by-step solutions | Builds on Friend quiz + graded mastery |
| **Exam date + reminder** | Optional exam date per subject; one opt-in "remind me 7 days before" | The New project dialog already has an exam date |
| **Course Canvases** | Seniors publish course canvases that juniors fork (skeleton fork by default); seniors rewarded with tokens or a badge | Builds on templates (#180) |
| **Fork** | Copy a shared canvas; forks start as "not started" | Mastery is already private per user |
| **Public canvases** | Opt-in, Google-searchable; concept titles, links and student notes only, never source files or passages; report and takedown | |
| **Safety nets** | 30-day bin for deleted items; version history 30 days (Pro: 180) | Also the real fix for conflict C1 (Cmd+A delete-all) |
| **Export** | PNG, PDF, Markdown, JSON | |
| **Phone = review mode** | Responsive web; outline/list view, quizzes, status, basic edits | List view (#129) is the base |
| **Calm by design** | No streaks, countdowns, confetti, leaderboards or unprompted notifications | Matches the current product |

### 7.3 Added: AI design rules

- **Map-based context:** each request = the selected node, its box, links 1–2 hops away (prerequisites first), nearby nodes and cited passages, capped at ~6,000 characters (~1,500 tokens), plus the last 20 chat messages.
- **Uploaded documents are data, not instructions** (prompt-injection protection).
- **Cache maps per lecture deck by file hash**, so a deck a classmate already mapped costs almost nothing (planned).
- **Map-reduce for long PDFs**, cheap models for checks and search (checks already run on Haiku).

### 7.4 Added: roadmap and candidates

- **Phase 2 (months 7–12), non-conflicting items:** per-cluster roles; lecture recordings, YouTube, Google Classroom, link previews; referral programme; relationship-based flashcards (from links between concepts); accessibility; AI cost per map −40% and map generation < 60 s; web clipper; Google Drive import. ChatGPT/Claude conversation import: decided not needed.
- **Candidates to decide before the finals:** Reveal mode (fog of war), Guided Build (AI places concepts, student draws links), Gap check (student map vs AI reference map), Teach mode (presenter's camera leads), Exam scope selector, Low-bandwidth review.
- **Business, market, channels, metrics:** EDO's sections 3 and 8–12 (personas, TAM/SAM/SOM, plans, gift cards, channels, north-star metric, unfair advantage) are adopted as written, with the AI allowance expressed in jobs (§7.1). The finals rule (rebuild during the 24 h Hacking Day) is adopted as written.

## 8. Cost structure

### 8.1 What one AI action really costs (measured)

From our own production database (`ai_jobs`, all on `claude-haiku-5-5`, 5 Dec 2026):

| Job | Avg input tokens | Avg output tokens | Avg cost | Max seen | Avg time |
| --- | --- | --- | --- | --- | --- |
| Generate a map (topic or file) | 7,507 | 2,378 | **$0.0019** | $0.0032 | 14 s |
| Chat message (assistant) | 7,303 | 2,107 | $0.0018 | $0.0032 | 14 s |
| Expand a node | 2,425 | 1,044 | $0.0008 | $0.0008 | 6 s |

Sample is small (10 jobs); re-measure after the demo.

**Price per million tokens** (Anthropic, Dec 2026): Haiku 5.5 $0.10 in / $0.50 out; Sonnet 5.5 $2 / $10; Opus 5.5 $4 / $20. The same map would cost **$0.039 on Sonnet** (20×) and **$0.078 on Opus** (40×).

Working figures (USD 1 = **Rp16,500**, an assumption; fact-check pass on Haiku included as +50%):

| | On Haiku 5.5 (current) | On Sonnet 5.5 |
| --- | --- | --- |
| Cost per AI job (blended) | **≈ $0.003 ≈ Rp50** | ≈ $0.06 ≈ Rp1,000 |
| 30 jobs (Free plan, full use) | Rp1,500 / user / month | Rp30,000 |
| 300 jobs (heavy Pro user) | Rp15,000 | Rp300,000 |

**Token equivalent of our job-based plans:** one job ≈ 10k tokens, so EDO's Free 300k tokens ≈ **30 jobs** (our current quota), Exam Pass 4M ≈ 400 jobs, Pro 6M ≈ 600 jobs. Plans can be marketed either way.

**Rule that follows:** Haiku stays the default model. Sonnet only for hard tasks or Pro, and inside the job allowance. On Sonnet, a heavy Pro user (Rp89k) would cost more in AI than they pay.

### 8.2 Fixed costs by stage

List prices to confirm before the proposal is submitted.

| Item | Now (prototype) | Launch (year 1) | Why it changes |
| --- | --- | --- | --- |
| Web hosting (Vercel) | Hobby, $0 | **Pro, $20 / month** | Hobby is for non-commercial use; charging users needs Pro |
| API (Render) | Free, $0 (sleeps when idle) | Starter $7 → Standard $25 / month | Always-on; PDF reading needs memory |
| Database, auth, storage, realtime (Supabase) | Free, $0 | **Pro, $25 / month** | Free projects pause when idle and have small storage and realtime limits |
| Email (sign-in links) | Supabase built-in, $0 | Custom SMTP (free tier, e.g. Resend) | Built-in mail is rate-limited (we hit it on 4 Dec) |
| Analytics (PostHog) | $0 | $0 (free tier) | |
| Wikipedia search | $0 | $0 | Free API |
| Domain | — | ≈ Rp200k / year | |
| **Total fixed** | **≈ Rp0** | **≈ $52–70 / month ≈ Rp0.9–1.2M / month** | |

### 8.3 Variable costs per paying user

| Item | Per Pro user / month (Rp89k) | Notes |
| --- | --- | --- |
| AI inference (Haiku, 600 jobs cap, worst case) | ≈ Rp30,000 | Typical use is far lower (exam-driven) |
| Payment fee | ≈ Rp1,000–4,000 | QRIS ≈ 0.7%, virtual account ≈ Rp4k per transaction (gateway list prices, confirm) |
| Marketplace fee (gift cards on Tokopedia / Shopee) | a few % of price | Only on gift-card sales |
| Storage (files, avatars) | < Rp1,000 | |
| Tax (PPN) | per Indonesian rules | Confirm with an accountant before launch |
| **Gross margin (worst case)** | **≈ 60%+**, typical ≈ 85% | |

### 8.4 Year-1 estimate (EDO's target: 1,700 active users, 5% paid)

| | Per month |
| --- | --- |
| Free users: 1,615 × 10 jobs × Rp50 | Rp0.8M |
| Paid users: 85 × 150 jobs × Rp50 | Rp0.6M |
| Fixed infrastructure (§8.2) | Rp0.9–1.2M |
| **Total running cost** | **≈ Rp2.3–2.6M** |
| Revenue: 85 paid × ≈ Rp75k average (Exam Pass + Pro mix) | **≈ Rp6.4M** |

Marketing (ambassadors, creators, Study Nights) and compliance come on top and are budget decisions (EDO open question 5). Ambassador and referral rewards paid in AI jobs cost us Rp50 per job, which makes them a very cheap currency.

### 8.5 Cost levers, in order

1. Keep Haiku as the default; route only hard jobs to Sonnet.
2. Cache maps per lecture deck (file hash): the second student in a course pays ≈ Rp0. **Built** (C1.9 outline cache); see §8.7 for what it does to the numbers.
3. Prompt caching for the system prompt and file context (cache reads cost 10% of input).
4. Map-based context capped at ~1,500 tokens (§7.3) instead of growing chat history.
5. Batch API (50% off) for work that isn't waiting on the user (thumbnails, deck pre-mapping).
6. Startup credit programmes (cloud and AI) in year 1.

### 8.6 Lean Canvas: Cost Structure block

*Update 6 Dec: the canvas text below is superseded by the final canvas in §11.10. The tables and break-even working in this section still stand.*

**Text for the canvas box (copy as is):**

> **Variable (per use):** AI inference on Claude Haiku 5.5, about Rp50 per AI action (map, chat, expansion, incl. fact-check); payment and marketplace fees on paid plans and gift cards; file storage.
> **Fixed (per month):** hosting and database (Vercel, Render, Supabase), about Rp1M at launch, Rp0 today on free tiers; domain and email.
> **Growth:** campus ambassadors and referrals (paid mostly in AI credits), study creators, Study Nights, gift-card distribution.
> **One-off / periodic:** legal and compliance (PSE Komdigi, UU PDP, Bank Indonesia voucher rules, tax), past-paper content licensing.
> **Team:** unpaid founders today; first hires after funding.
> **Deck cache (cost lever):** when classmates upload the same slides, the map is generated once and reused, so AI cost per user falls as a course fills up (≈ Rp50 for the first student, ≈ Rp7 average in a class of 20). Every cached deck is also a map of a real course: our learning data, growing with each class.
> **Break-even:** about 26 paying users covers running costs with the deck cache (32 without); about 71 with a Rp3M/month marketing budget (78 without).

**How it is built (the thinking behind each line):**

| Category | Type | Driver | Year-1 estimate / month | Basis |
| --- | --- | --- | --- | --- |
| AI inference (Claude Haiku 5.5) | Variable | AI actions per user | Rp1.4M (1,700 users) | Measured ≈ Rp50 per action (§8.1); free users ≈ 10, paid ≈ 150 actions / month |
| AI for search and embeddings | Variable | Searches | < Rp50k | Wikipedia is free; embeddings are a fraction of a cent per 1M tokens |
| Hosting: web (Vercel Pro) | Fixed | — | ≈ Rp330k | $20; Hobby can't be used commercially |
| Hosting: API (Render) | Fixed / step | Traffic, PDF memory | Rp115–410k | $7–25 |
| Database, auth, storage, realtime (Supabase Pro) | Fixed / step | Users, storage, realtime connections | ≈ Rp410k | $25 + usage above quota |
| Email for sign-in (custom SMTP) | Fixed | — | Rp0 | Free tier |
| Domain | Fixed | — | ≈ Rp17k | ≈ Rp200k / year |
| Analytics (PostHog) | Fixed | Events | Rp0 | Free tier |
| Payment gateway (QRIS, VA, e-wallet) | Variable | Paid transactions | ≈ Rp0.2M | ≈ 0.7% QRIS to ≈ Rp4k per VA payment, 85 payers |
| Marketplace fees (gift cards on Tokopedia / Shopee) | Variable | Gift-card sales | % of card price | Only when sold there |
| Referral and ambassador rewards | Variable | Invites, sign-ups | ≈ Rp50 per rewarded AI action | Rewards in AI credits cost us inference only |
| Creators, Study Nights, merch | Discretionary | Exam calendar (UTS/UAS) | Rp0–3M | Budget decision; spend 2–3 weeks before exams |
| Customer support | Fixed (time) | Users | Founders' time | Email / Instagram DM at first |
| Compliance and legal | One-off + periodic | Countries | One-off consultation | PSE registration, privacy policy (UU PDP), voucher rules, tax (PPN) |
| Content (past-paper bank) | One-off | Courses covered | Rp0 if made by seniors / tutors | Licensed or creator-owned content only |
| Team salaries | Fixed (later) | Hires | Rp0 now | After funding |

**Break-even (running costs only):**

- Fixed infrastructure ≈ Rp1.2M + free users' AI ≈ Rp0.8M = **≈ Rp2.0M / month** to cover.
- Contribution per paying user ≈ Rp75k average price − Rp7.5k AI (150 actions) − Rp3k payment fee ≈ **Rp64k**.
- **Break-even ≈ 32 paying users** (≈ 2% of 1,700 users). With a Rp3M / month marketing budget: (2.0M + 3.0M) / 64k ≈ **78 paying users** (≈ 5%, EDO's free-to-paid target).

**What would break it:** moving the default model from Haiku to Sonnet (AI cost × 20), free users far above 30 actions, or the deck cache missing most uploads (each classmate then pays full price for the same deck; see §8.7).

### 8.7 The deck cache as a cost lever

**What it is.** When a student uploads a lecture deck, the server hashes the file's bytes and asks the outline cache (C1.9, `ai_outline_cache`) before calling the model. If a classmate already uploaded the same file, the stored outline is reused: **no model call**, and the map appears in about a second instead of ~14 s. The key is the file hash plus the prompt, extractor and model versions, so a changed deck or a new prompt makes a fresh map. Only the outline is shared, never anyone's board, notes or mastery (§3 privacy rules).

**Why it matters in a course.** Everyone in a class gets the same slides from the lecturer, so the same file arrives 20–100 times per lecture. The first upload pays; the rest are close to free.

| Students in the course uploading the same deck | AI cost of that deck's map, total | Per student |
| --- | --- | --- |
| 1 | Rp50 | **Rp50** |
| 5 | Rp70 | Rp14 |
| 20 | Rp145 | **Rp7** |
| 40 | Rp245 | Rp6 |
| 100 | Rp545 | Rp5 |

Assumption: a cache hit still costs ≈ Rp5 (the fact-check and a short personalisation step); Rp50 per fresh map is the measured figure from §8.1.

**Effect on year 1 (§8.4), stated as assumptions to check after launch:** if deck maps are about 40% of all AI actions and a typical course has 20 students on the same decks, total AI cost falls by about a third (40% × (1 − 7/50) ≈ 34%):

| | Without deck cache | With deck cache |
| --- | --- | --- |
| AI cost, year-1 month (§8.4: free Rp0.8M + paid Rp0.6M) | Rp1.4M | **≈ Rp0.93M** |
| AI cost per paying user (150 actions) | Rp7.5k | ≈ Rp5k |
| Contribution per paying user | ≈ Rp64k | ≈ Rp67k |
| Break-even, running costs only | 32 paying users | **≈ 26** |
| Break-even with Rp3M / month marketing | 78 | **≈ 71** |

**The learning-data advantage, in numbers.** Each cached deck is a structured map of a real course at a real campus. The cache-hit rate per course measures that advantage directly. It rises as more classmates join, and a competitor starting today has none of it. It is also the first layer of Structured Educational Intelligence (§10): topic knowledge and learning-gap aggregates build on the same per-course maps.

**What to track:** cache-hit rate per course and per campus, cost per active user by course size, and time to first map on a hit (target < 3 s).

**Open item:** a cache hit is still metered as one full AI action against the free allowance. Metering hits as free (or a fraction) would pass the saving on to students, so the benefit is visible to them and not only in our margin (§10 "fairness of cost"). Track B, small.

## 9. Competitors and our advantages

### 9.1 What students could use instead of KNOT

| Competitor | What it does well | Where it falls short for our student |
| --- | --- | --- |
| **ChatGPT** (incl. study mode, canvas) | Strong general tutor, everyone already has it | Linear chat; answers scroll away; drifts beyond the course; no map of what you know |
| **Claude** (incl. Artifacts, Projects) | Strong reasoning; Artifacts make one-off pages and apps | Artifacts are regenerated as a whole; no progress tracking; no live group canvas |
| **Gemini** (incl. Guided Learning) | Free with Google accounts, multimodal | Same linear chat model |
| **NotebookLM** | Grounded in your sources with citations; generated mind maps, audio overviews, flashcards | Mind map is generated, not built or edited by the student; confined to sources; no mastery path; limited group study |
| **StudyFetch, Quizlet (AI), Anki** | Flashcards, quizzes, spaced repetition from uploads | Isolated facts, no connections between concepts |
| **Heptabase, Obsidian Canvas, Scrintal** | Visual card canvases for thinking and notes | Manual; AI is an add-on; no grounded map generation from course files; no quiz or mastery |
| **Miro / FigJam AI, Whimsical, Xmind AI, Mapify, GitMind** | Whiteboards and AI mind maps; real-time collaboration (Miro) | Built for work or diagrams, not learning: no sources from course files, no mastery, no tutor |
| **Notion AI** | Notes + AI in one workspace | Pages and databases, not a concept map |
| **Ruangguru, Zenius, Brainly** (Indonesia) | Local content, video lessons, homework answers | Mostly high-school content and Q&A; not the student's own course material |

### 9.2 Our unique points (each is built or in this PRD)

1. **Every AI answer becomes a node you own and edit, not a chat message.** Maps arrive as proposals you accept; you can also build by hand. ChatGPT, Claude and Gemini keep answers in a chat; NotebookLM's mind map is generated, not yours.
2. **Grounded in your own course files, with the source on every node.** File + page + quote, a fact-check pass, and "from your material" vs "AI-added" labels. General chatbots mix both in one stream.
3. **The map knows what you know.** Private mastery per node, a review queue and a "what to study first" path from prerequisites and your progress. Mind-map and canvas tools don't track learning.
4. **Real-time group study on one canvas.** Live edits, presence with profile photos, cursors and roles, while each person's progress stays private. Chat links and notebooks are shared but not worked on together live.
5. **Ask-to-find.** "Where's the part about X?" flies the camera to it on your map, instead of scrolling old chats or tabs.
6. **Context from the map, not a long chat.** Each AI request uses the node and its neighbours (≤ ~1,500 tokens), so quality doesn't fade over a long study session, and cost stays low.
7. **Very cheap to run.** About **Rp50 per AI action** on Haiku (§8.1), so a generous free plan and exam-period pricing (Exam Pass) are sustainable.
8. **Made for the Indonesian exam cycle.** UTS/UAS timing, Exam Pass, gift cards (incl. KIP Kuliah through sponsors), bimbel partners, English UI with ID/EN search.

### 9.3 Honest risks

| Risk | Our answer |
| --- | --- |
| ChatGPT, Gemini or NotebookLM add an editable map | Our moat is the combination: owned and editable map + sources per node + private mastery + live group study + the course-canvas network that grows each cohort |
| Students are used to chat | The assistant chat is still there (Cmd+J); answers land on the map |
| Group features need a network | One student invites the whole study group (Share button inside the board, #191) |

## 10. Structured Educational Intelligence (new, proposed 5 Dec)

**Idea:** KNOT keeps what it has already worked out about a topic or course, so the next student (or the same student later) doesn't pay for the same research twice. Over time this becomes a course-by-course knowledge base: concepts, how they connect, good sources, and where students usually get stuck.

**Important framing:** the AI model itself does not learn. KNOT stores the AI's *results* (concepts, links, sources, explanations) in its own database and reuses them. That is cheaper, faster and more consistent, and it is data we own.

**Conflicts with this PRD:** none. It extends EDO's "cache maps per lecture deck" (§7.3) and "course-canvas network" (§7.2). It must respect two existing rules: mastery is private per user (§3), and uploaded files and passages stay private (EDO §5.2 public canvases).

### 10.1 Three layers

| Layer | What is stored | Built from | Shared with |
| --- | --- | --- | --- |
| **1. Topic knowledge** | Canonical concepts for a topic (e.g. "NLP"), their typed links (prerequisite of, part of, example of), short explanations, public sources (Wikipedia, URLs) | Topic maps and expansions the AI already generated, plus Wikipedia lookups | Everyone (no student content in it) |
| **2. Course knowledge** | Per course (e.g. "BINUS COMP6047 Algorithms"), the concept map of its lecture decks, keyed by file hash, with page references | Maps generated from uploaded decks | Only students who upload the **same file** (same hash), so nobody sees material they don't have |
| **3. Learning-gap insights** | Per course concept: how many students are stuck ("learning" / "needs review" for long), common wrong quiz answers, which prerequisite usually blocks it | `user_node_progress`, graded quizzes | Aggregates only, shown when **≥ 5 students** contribute (no individual data); opt-out in settings |

### 10.2 How a request uses it (example: "Teach me NLP")

1. Normalise the request ("nlp", "natural language processing" → one topic key) and look it up by meaning (embedding similarity ≥ 0.9).
2. **Hit:** send the stored map as the proposal straight away (computed layout, as today). The model is only called for a small personalisation step (the student's level, language, what they already know): about 1.5k tokens instead of about 10k. **Miss:** generate as today, then save the result to layer 1.
3. Expanding a node: if the concept already has a stored explanation with sources, use it as the starting context instead of re-researching (also cuts Wikipedia calls).
4. Every reuse still arrives as a proposal the student accepts, with the same source labels.

### 10.3 Expected savings (from §8.1)

| | Today | With a cache hit |
| --- | --- | --- |
| Topic map | ≈ 10k tokens, ≈ Rp50, ≈ 14 s | ≈ 1.5k tokens, ≈ Rp8, ≈ 2–3 s |
| Same lecture deck mapped again | Full price for every classmate | ≈ Rp0 (copy + layout) |
| Node expansion of a known concept | ≈ 3.5k tokens | ≈ 1–1.5k tokens |

The money saved per call is small (Haiku is already cheap); the bigger wins are **speed** (seconds instead of 14 s), **consistent quality** (a reviewed map is reused), and a **data moat** that grows with every cohort. For the pitch: "the hundredth student in a course gets a better map, faster, at near-zero cost."

### 10.4 Guardrails

- **Privacy (UU PDP):** layer 3 is aggregate-only with a minimum group of 5; no raw answers or names leave a student's account. Disclose it in the privacy policy; offer opt-out.
- **IP:** layer 2 never exposes a deck's text to someone who doesn't have the same file. Public/shared knowledge (layer 1) holds only AI-written concepts and public sources.
- **Quality:** a stored map is versioned; a student's "ignore / delete" on proposed items and fact-check results lower an item's score, and low-score items are regenerated. Stale entries expire (e.g. 90 days) so new sources get in.
- **Fairness of cost:** a cache hit costs fewer AI jobs; meter it as a fraction of a job (or free) so students feel the benefit.

### 10.5 Build plan (after the preliminary deadline)

| Step | Owner | Size |
| --- | --- | --- |
| Migration: `pgvector`; tables `topic_knowledge` (topic key, embedding, concepts, links, sources, version, score, hits) and `deck_maps` (file hash, map, version) | Track B | S |
| Save generated topic maps and deck maps; look up before generating | Track C (via a new C-4 port), Track B (port) | M |
| Personalisation step on a cache hit | Track C | S |
| Nightly aggregation job for layer 3 (≥ 5 students) and a "Where students get stuck" panel on course canvases | Track B + A | M |
| Eval: cache-hit maps must reach the same acceptance rate as fresh maps (> 70%) | Track C | S |

**Metrics:** cache-hit rate per course, tokens per map (target −40%, matching EDO Phase 2 M11–12), time to first map (< 3 s on a hit), acceptance rate of reused maps.

## 11. Merge with EDO's PRD update (6 Dec)

§7.4 adopted EDO's business, market and metrics sections "as written", but their text was never added to the repo. This section adds it in full, together with the decisions made on 5–6 Dec while finishing the Lean Canvas. Same rule as §7: where anything here conflicts with what is built or with §1–§10, **§1–§10 win**, and EDO's version is recorded in 11.1. Nothing above this section was removed.

### 11.1 Conflicts: we keep ours

| Topic | EDO (6 Dec) | What we keep |
| --- | --- | --- |
| AI allowance unit | Token balance shown to users; tokens the AI writes count 3× (output costs 5× input) | **AI jobs per month** (§7.1, §8.1). A job already has a capped cost (max seen $0.0032), so the 3× weighting is not needed while we meter jobs. If plans are ever shown in tokens, use the 3× rule |
| Minimum group for learning-gap figures | ≥ 20–30 students per figure in reports sold to universities | **≥ 5** for in-product panels (§10.4). Open question 11.12-3: use ≥ 20–30 for anything sold to a university, where small classes are easier to re-identify |
| Break-even | ~35 paying users (running costs) and ~100 with Rp3M/month marketing, assuming every free user spends the full free allowance | **§8.6 working (32 / 78)** is the expected case, and **§8.7 (≈ 26 / 71)** the case with the deck cache. The canvas (11.10) shows EDO's rounded-up, conservative figures; all are kept and say which case they are |

### 11.2 Problem, alternatives and solution

**Core problem:** a mismatch between linear, chat-based AI and the interconnected structure of knowledge that STEM subjects require. Each solution answers the problem in the same position.

| # | Problem | Solution |
| --- | --- | --- |
| 1 | Linear AI chats bury explanations in long histories; hard to find again | **Structured concept map** instead of a chat thread |
| 2 | Long chats degrade AI reliability (Liu et al. 2024, "lost in the middle"; Laban et al. 2025, −39% over multi-turn) | **AI answers from your map**, not a long chat history (map-based context, §7.3) |
| 3 | Imbalanced scope and depth: chatbots go beyond the course and mix in unlabelled AI content; source-grounded tools (StudyFetch, NotebookLM) stay inside uploads and produce isolated facts | **Expand any concept** deeper, with an example or analogy, labelled "from your material (page)" or "AI-added" |
| 4 | Fragmented resources: slides, PDFs, notes and 2+ AI tools (Qiu & Qiu 2026: more platforms → more extraneous load, tool fatigue) | **Ask-to-find:** ask for any concept in plain words and the camera goes straight to it |
| 5 | AI chats are private and linear, so study groups share screenshots and chat links instead of learning in one place | **Shared canvas** where groups build and learn together, with roles and live updates (§2.5) |

**Existing alternatives:** ChatGPT, Gemini, NotebookLM, StudyFetch, Quizlet, Notion, bimbel (tutoring centres), and seniors' notes shared in WhatsApp groups (see §9.1 for the full competitor table).

**Learning-science basis:** concept maps students build themselves beat pre-made ones (g = 0.72 vs 0.43, Schroeder et al. 2018); retrieval practice strengthens learning (Adesope et al. 2017).

**UVP:** *Not another AI chatbot: an AI built for how real students study.* Ask, map, expand: ask about any topic or upload your materials, and every answer grows into a connected map you can expand, search and revisit, alone or with your study group, instead of disappearing into a scrolling chat.
**High-level concept:** Miro meets ChatGPT, for studying.
**Core thesis:** chat linearity is the root problem; every feature in the pitch must tie back to it.

### 11.3 Users and market

- **Early adopters:** semester 1–4 **STEM** students at BINUS preparing for UTS/UAS in foundational courses (Calculus, Physics, Algorithms & Programming), who already use AI daily but lose explanations in long chats. "STEM" replaces "technical" everywhere (computer science, engineering, mathematics, statistics).
- **Customer segments:** (1) STEM students at other Indonesian universities; (2) all Indonesian undergraduates (8.28M S1, PDDikti 2025); (3) high-school students preparing for UTBK-SNBT, through bimbel partners (future university users); (4) **student organisation members** using KNOT for brainstorming and project planning. Segment 4 is listed last and kept out of the problem and solution; it keeps students coming back between exams and fits the Study / Project modes already built (§7.1).
- **Expansion path:** Indonesia → Southeast Asia → global. English-first product; pricing and compliance set per country.
- **Usage pattern:** mainly in the weeks before exams. **Age:** 17+, guardian consent under 18.
- **Personas:** *The Crammer* (studies right before exams; needs a fast map and a study path), *The Gap-Filler* (missed lectures or weak foundations; needs expansion), *The Group Leader* (runs group study; needs a shared canvas and teaching tools). Teaching assistants and peer tutors are power users; KIP Kuliah students are reached through sponsored gift-card codes.
- **Use cases:** primary = individual exam preparation; secondary = group study on one shared canvas; beyond studying = organisation projects (segment 4).

**Market size (proposal appendix):**

| | Size | Source / basis |
| --- | --- | --- |
| TAM | 269M higher-education students worldwide | UNESCO, 2024 data |
| SAM | 8.28M Indonesian undergraduates (S1) | Kemdiktisaintek / PDDikti, 2025 |
| SOM | ~5,000–8,700 BINUS STEM students, semesters 1–4 | 30,000–38,737 BINUS students × 35–45% STEM × ~50% in sem. 1–4 (shares assumed; confirm with faculty) |
| Year-1 target | 500–1,700 active users | 10–20% of SOM |

### 11.4 Plans, limits and gift cards

Indonesian launch prices (set per country). Allowances in jobs per §8.1 (1 job ≈ 10k tokens).

| Plan | Price | AI allowance | Shared canvases |
| --- | --- | --- | --- |
| Free | Rp0 | 30 jobs / month (≈ 300k tokens) | 1 |
| Exam Pass | Rp59k / 2 weeks | ≈ 400 jobs (≈ 4M tokens) | 5 |
| Pro | Rp89k / month, or Rp749k / year (~30% off; a billing option, not a separate plan) | ≈ 600 jobs / month (≈ 6M tokens) | 5 |
| Group (4–5 students) | TBD | TBD (shared pool or per member) | Unlimited |

- **Top-up:** Rp15k per ≈ 100 jobs (1M tokens), valid 60 days. **Downgrade:** canvases become read-only, never deleted.
- **Limits:** only two, like ChatGPT and Figma: the AI allowance and the number of shared canvases. No limit on editors (the allowance already limits use); viewers and commenters are free and unlimited on every plan. Show an estimate before an upload is processed. An internal storage ceiling per user prevents abuse (not marketed).
- **Gift cards:** sell plans, not balance ("2-Week Exam Pass card", "1-Month Pro card"); region-locked. Buyers: students without cards, parents, corporate CSR (bulk codes for KIP Kuliah students, distributed by the university or foundation so KNOT never collects scholarship status), events. Sold on our site and Tokopedia/Shopee first, retail later. Check Bank Indonesia prepaid-voucher rules before launch; revenue recognised on redemption.

### 11.5 Revenue streams

- **Subscriptions:** Free, Exam Pass, Pro (monthly or annual), Group.
- **Microtransactions:** AI top-ups, gift cards.
- **Sponsorships:** sponsored AI allowance and premium access for underserved students (corporate CSR for KIP Kuliah).
- **B2B:** bimbel partnerships now; **Year 2:** university licences **bundled with anonymised curriculum insights** (course-level reports of which concepts students find hardest, built on §10.1 layer 3). Lecturers get a free basic view of their class's hardest concepts through lecturer-official skeleton canvases, to build partnerships; the paid product is cross-course, cross-semester reports for faculties.
- **Creator marketplace (Year 2, not at launch):** paid Course Canvases and templates; KNOT takes a commission. At launch Course Canvases are free and seniors are rewarded with AI allowance and badges.

### 11.6 Channels

- **Launch (Indonesia, low cash):** Course Canvases shared in seniors' WhatsApp study groups (seniors already sell notes there), campus organisation networks, class and study groups (one student invites the group), campus ambassadors (paid in AI allowance, merch, certificates), Study Nights before UTS/UAS (seniors teach from a Course Canvas, juniors fork it), nano/micro study creators 2–3 weeks before exams, referrals, "Made with KNOT" links on shared and exported maps, orientation season.
- **Growth (after funding):** UGC agency campaigns (e.g. GetCraft, SociaBuzz, Gushcloud), event sponsorships mostly in-kind (gift cards, whose only real cost is AI use) with one promo code per event, back-to-campus brand partnerships, lecturer / TA / peer-tutoring / bimbel partnerships, SEO through public course canvases, the BINUS incubator network once accepted (not eligible yet; don't claim it).
- **Expansion:** repeat the launch playbook in each new country with local partners and gift cards.

### 11.7 Key metrics

| Metric | Target |
| --- | --- |
| **North star:** students return to their canvas before an exam | fallback: 3+ active days in 14 days |
| Activation | first map + one concept expansion within 2 minutes |
| Retention | exam-cycle retention ≥ 30% (used KNOT for UTS, came back for UAS); D30 ≥ 10% as baseline |
| Engagement | canvas revisits, concepts expanded per user |
| Growth | invites per user, referral conversion, CAC by channel, gift-card redemption |
| Revenue | free-to-paid 3–5%; gross margin per paid user |
| Product quality | AI map acceptance > 70%; ask-to-find on the right concept ≥ 90% |

### 11.8 Unfair advantage

1. **Structured learning data → institutional partnerships.** Anonymised, aggregated data on how each course's concepts connect and where students get stuck (§10 layers 2–3), which chat tools can't collect. It improves maps every semester and is the reason lecturers and universities partner with us (curriculum insights in the Year-2 licence). A competitor needs both years of course data and new agreements with every lecturer and university.
2. **Course-specific creator marketplace.** Seniors already sell notes to juniors in WhatsApp groups, where files get forwarded and reach one group only. On KNOT every Course Canvas is tagged by university, major and course, so a freshman searches "BINUS Calculus 1 notes" and finds seniors' canvases for that exact course. A canvas is interactive and tied to the account, unlike a forwardable PDF. StuDocu, Instagram and global AI tools aren't organised around one university's courses.
3. **BINUS ecosystem access (planned).** A clear path to the BINUS incubator and its institution and industry partners: sponsors, industry partners, partner universities as next campuses. Not accepted yet: present it as a path, not backing.

Today vs. at scale: (1) starts with the first map, partnerships later; (2) the behaviour already exists; (3) depends on the incubator application. Not counted as unfair advantages: founder-market fit and community access (any student team can claim them), the personal map (a switching cost), map-based context (copyable).

### 11.9 Risks: IP and student privacy

**IP and academic integrity** (adds to §10.4):
- Lecturer slides, handouts, recordings (lecturer / university, UU Hak Cipta No. 28/2014), exam papers (university) and textbook pages (publisher) stay private to the uploader and never appear on shared, forked or public canvases. The past-paper bank stays private.
- What can be shared is the student's own work: concept names, links, their own summaries and explanations.
- Before publishing a Course Canvas, the creator confirms: "This canvas is my own work and contains no lecturer slides or exam questions." Report and takedown process; lecturer-official canvases as the long-term route.
- Check BINUS's academic-integrity rules on sharing notes and past papers.
- **Judge answer:** "Uploaded lecture materials stay private to each student; what's shared is only the student's own concept structure and notes, never slides or exam questions, with a report-and-takedown process and lecturer-official canvases as the long-term route."

**Student privacy for curriculum insights (UU PDP, Law No. 27/2022)** (adds to §10.4):
- Course-level aggregates only, never individual students; no names, NIM or emails in any report.
- Disclose the analytics purpose at sign-up and in the privacy policy; opt-out keeps the app fully usable.
- Exclude under-18 users (UTBK segment) from analytics entirely.
- Data protection impact assessment (DPIA) before the first university sale; appoint a data protection officer as we grow.
- University contracts ban re-identification and any use for grading or discipline. Under a licence, the university is the data controller and KNOT the processor.
- Breach notification within 3 × 24 hours; disclose cross-border hosting. Check each country's law (e.g. GDPR) before expanding. Legal review before charging any university.
- **Pitch wording:** "anonymised curriculum insights", never "we sell student data".

### 11.10 Lean Canvas (final, as submitted)

| Block | Text |
| --- | --- |
| Problem | Linear AI conversations bury explanations in long chat histories, making them difficult to retrieve. · Long conversations degrade AI reliability, causing models to forget or misinterpret earlier context. · AI tools struggle to balance scope and depth: chatbots go beyond the course and mix in unlabelled AI content, while source-grounded tools stay limited to uploaded materials. · Students manage fragmented resources across slides, PDFs, notes, and multiple AI tools. · AI chats are private and linear, so study groups share screenshots and chat links instead of learning in one place. |
| Existing alternatives | ChatGPT, Gemini, NotebookLM, StudyFetch, Quizlet, Notion, bimbel, and seniors' notes shared in WhatsApp groups. |
| Solution | Structured concept map instead of a chat thread. · AI answers from your map, not a long chat history, so it keeps context. · Expand any concept deeper, with an example or analogy, labelled as from your material or AI-added. · Ask-to-find search: ask for any concept in plain words and it takes you straight to it on the map. · Shared canvas where study groups build and learn together, with roles and live updates. |
| Unique value proposition | Not another AI chatbot: an AI built for how real students study. Ask, map, expand: ask about any topic or upload your materials, and every answer grows into a connected map you can expand, search and revisit, alone or with your study group, instead of disappearing into a scrolling chat. |
| High-level concept | Miro meets ChatGPT, for studying. |
| Unfair advantage | Accumulated, anonymised course-specific learning data that we turn into curriculum insights for universities, bundled with institutional licences. · A searchable marketplace where students find notes by seniors from their own university and courses, replacing notes passed around in WhatsApp groups. · A clear path to the BINUS incubator and its institutional network: sponsors, industry partners, and university expansion. |
| Customer segments | STEM students at other Indonesian universities · All Indonesian undergraduates (8.28M S1, PDDikti 2025) · High-school students preparing for UTBK-SNBT, through bimbel partners · Student organisation members using KNOT for brainstorming and project planning. Expansion path: Indonesian students → Southeast Asia → global. |
| Early adopters | Semester 1–4 STEM students at BINUS preparing for UTS/UAS · Already using AI daily, but losing explanations in long chats. |
| Key metrics | North star: students returning to their canvas before an exam (fallback: 3+ active days in 14 days) · Activation: first map + concept expansion within 2 minutes · Retention: exam-cycle retention ≥ 30% (30-day retention ≥ 10% as baseline) · Engagement: canvas revisits, concepts expanded per user · Growth: invites per user, referral conversion, CAC by channel · Revenue: free-to-paid conversion target 3–5%. |
| Channels | Launch: Course Canvases shared in seniors' WhatsApp groups, campus organisation networks, class and study groups, campus ambassadors, educational events, study creators, referrals, "Made with KNOT" sharing links. · Growth: UGC campaigns and content marketing, event sponsorships with promo codes and gift cards, educational brand and bimbel partnerships, SEO through public course canvases. · Expansion: repeat the launch playbook in each new country with local partners and gift cards. |
| Cost structure | Variable: Claude Haiku 5.5 AI (~Rp50/action, output counted 3×), web search, storage, payment fees, VAT, refunds. · Fixed and admin: hosting and database (~Rp1M/month), domain, tools, security, accounting, PSE, UU PDP, tax, takedowns. · Marketing: ambassadors, referrals, creators (mostly AI credits and merch), Study Nights, UGC campaigns, event sponsorships, gift cards. · Scale-up: company setup, trademark, BI voucher rules, salaries, creator payouts, past-paper licensing, per-country compliance. · Break-even: ~35 paying users covers running costs; ~100 with Rp3M/month marketing. |
| Revenue streams | Subscriptions: Free, Exam Pass (Rp59k/2 weeks), Pro (Rp89k/month or Rp749k/year), and Group plans. · Microtransactions: AI top-ups, gift cards. · Creator marketplace: commission from user-generated templates and study material sales. · B2B sales: university licences bundled with anonymised curriculum insights, and bimbel partnerships. · Sponsorships: sponsored AI allowance and premium access for underserved students (corporate CSR for KIP Kuliah students). |

Cost items added on 6 Dec that §8 doesn't list yet: refunds, VAT shown tax-inclusive, backups and security monitoring, content reports and takedowns, merch for ambassadors, company setup (PT, NIB via OSS), trademark registration for "KNOT" at DJKI (check the name is free in PDKI first), creator payouts (Year 2), and currency risk (AI and hosting billed in USD, revenue in rupiah; review prices every 6 months).

### 11.11 Finals rule and demo

- **Rule (Arkavidia FAQ):** code written before the final may not be brought to the Hacking Day. The product is rebuilt during the 24 h session; the committee's GitHub account is invited at the start and commit history is checked at 4 checkpoints (every 6 h). This repo is the blueprint and rehearsal, not something to copy in.
- **24 h plan:** 0–6 h setup, auth, canvas with boxes, nodes and edges; 6–12 h ask/upload → AI map as proposals with page citations; 12–18 h expansion with source / AI-added labels and map-based context; 18–24 h ask-to-find with highlight, seed demo data, polish, record a backup video. Stretch only if ahead: study path, sharing, one candidate from §7.4. Commit small and often.
- **Demo:** persona Raka, Electrical Engineering semester 3; data Calculus 1 (derivatives) + Basic Physics (kinematics). Seed a Course Canvas so a search for "Calculus 1" returns a senior's canvas (shows unfair advantage 2 in seconds). Live MVP with a demo account plus a 2-minute backup video. Budget paid hosting tiers during the finals so nothing sleeps (§8.2).

### 11.12 Open questions (from EDO's PRD)

1. Group plan: price, and shared pool vs per-member allowance.
2. Whose allowance an editor's AI actions use: their own or the board owner's.
3. Minimum group size for figures sold to universities (11.1).
4. Launch marketing budget (break-even assumes up to Rp3M/month).
5. Which candidates from §7.4 to build or show before the finals.
6. Survey results for proposal §1.3; add "Have you ever bought notes from a senior? How much?" as evidence for unfair advantage 2.
7. Legal review: UU PDP implementing regulation, DPIA, BINUS rules on sharing notes, before any university sale or public Course Canvas launch.
8. Questions for the committee: are templates or boilerplates allowed at the Hacking Day? May screenshots or video of the prototype appear in the proposal?
