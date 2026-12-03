# PRD: Learning Experience (EDOPLAN consolidation)

Status: draft for review. Extends [PRD v0.2](./PRD.md) and [Study Friend](./PRD-study-friend.md).
Author: Nathanael Joshua · Reviewer: timothydhh
Source: [`docs/reference/EDOPLAN.txt`](./reference/EDOPLAN.txt) ("Extended PRD: AI-Powered 2D Learning Workspace", v1.0, 2 Dec 2026)

---

## 1. Summary

EDOPLAN is a detailed product spec for the learning side of Kanvas Ilmu: how students explore concepts, how sources are trusted, how progress and quizzes work. Much of it matches what we already decided. Some of it is new, and a few parts contradict decisions already made in PRD v0.2, the Study Friend PRD, the work split, and the merged code.

This document folds EDOPLAN into our plan using one rule:

- **Where EDOPLAN contradicts an existing decision, the existing decision stays.** §3 lists each one with the reason, so nothing is lost silently.
- **Where EDOPLAN adds something we don't have yet, we adopt it.** §4 turns each into a requirement with an ID, priority, and track.

Requirement IDs use the prefix **LX** (Learning eXperience). Priority and effort follow PRD v0.2 conventions (P0 next release; S ≤ 2 days, M ≤ 1 week, L 2+ weeks).

## 2. What EDOPLAN confirms (already in our plan)

No change needed; listed so reviewers can see the overlap.

| EDOPLAN | Where we already have it |
| --- | --- |
| Canvas is the persistent knowledge environment; chat is an interaction layer | PRD v0.2 §1, G4; Friend §1 "the chat is how you talk, the map is what you end up with" |
| AI proposes, student approves every graph change | PRD v0.2 G4, §7.1 `OpBatch.state: 'proposed'`; Friend rule 4 |
| Start from a question, a topic, or materials | Friend Flow A (goal only) + PRD v0.2 §8.3 (materials) |
| Conversational assistant as intake and orchestration | Study Friend (FR1–FR6) |
| Clickable answer options plus a custom answer | Friend §5.1 chips + free text |
| Detail lives in a side panel, not on the canvas | Node brief side drawer (prototype, PR #1) |
| Context-aware retrieval (selected node, neighbors, cluster summary) | PRD v0.2 §8.4 "subgraph context" |
| Structured AI output, validated before showing | PRD v0.2 §8.3 step 4; shared `checkBatch` (C-1) |
| Source traceability to file and page | `SourceRef { fileId, page, quote }` (C-1), PRD v0.2 §8.3 step 7 |
| Model flexibility / BYOM, model per task | PRD v0.2 §8.2 routing table, §9.1 BYOK |
| Non-punitive: no streaks, no leaderboards | PRD v0.2 §4 non-goals; Friend rule 7 |
| Personal statuses private, structure shared | PRD v0.2 §7.2 `user_node_progress`; schema in PR #12 |
| Search and jump to a concept | PRD v0.2 D7; Friend FR5 "find and point" |
| Minimap, bookmarks, fog of war | PRD v0.2 T12, T13; prototype fog of war |
| Success metric: AI proposal acceptance rate | PRD v0.2 §12 (> 70%) |

## 3. Contradictions: existing decision kept

| # | Topic | EDOPLAN says | We keep | Why |
| --- | --- | --- | --- | --- |
| K1 | **Workspace structure** | One global canvas per student; every subject is a cluster on it | Workspaces → folders → projects → **many boards per project** (PRD v0.2 §5.2, D1; schema in #12) | Already built into the data model, sharing, and dashboard. A student who wants one big canvas can keep all subjects as boxes on one board; EDOPLAN's single-canvas features (semantic zoom, collapse, focus) are adopted *within* a board (§4.1). |
| K2 | **Quizzes vs. mastery** | Quiz results never change or suggest a status | Quiz answers update the user's private mastery (PRD v0.2 §8.4 "Quiz me"; Friend FR9), feeding spaced repetition (PRD v0.2 §6) | Existing decision in two PRDs. **Flagged for review (§8 Q1):** EDOPLAN marks the opposite as "explicitly confirmed", so this is the biggest disagreement. Softened by LX15: if progress tracking is off, quizzes write nothing. |
| K3 | **Proactive quizzes** | System must never suggest taking a quiz | Friend may offer one in its closing line (Friend Flow A step 5: "I'll quiz you after") | Existing Friend behavior. It's an offer the student can ignore, not an automatic quiz. Covered by the same review question as K2. |
| K4 | **Frontend canvas** | React Flow or tldraw | Our own DOM/SVG canvas with the shared camera engine (PRD v0.2 §7.2, PR #1) | Already built and working at 60 fps; switching would throw away the camera, wheel, and sub-canvas work. |
| K5 | **Database shape** | Postgres with node and edge tables | Board snapshot (`jsonb`) + op log (`op_batches`), Yjs in phase 2 (PRD v0.2 §7.1–7.2; #11, #12) | Ops are the shared contract for undo, sync, AI, and history. Node/edge tables would duplicate that. Search and dashboard read from the snapshot. |
| K6 | **AI decides positions** | Structured output includes "relative positions" | **The model never decides coordinates**; layout is computed with ELK (PRD v0.2 §8.3 step 5; AGENTS.md §4) | Settled decision. Models are bad at geometry; computed layout is deterministic. |
| K7 | **Node types** | concept, definition, example, formula, note, quiz result | `NodeKind`: concept, task, milestone, note, file, link (C-1) | Merged contract. Definition / example / formula go in the free-form `GraphNode.type` subtitle. Only **quiz result** is new (LX18). |
| K8 | **Edge vocabulary** | prerequisite, example-of, contradicts, used-in, related-to | prerequisite of, used in, example of, part of, contrasts with, blocks, custom (C-1) | Merged contract. "contradicts" maps to `contrasts with`. Only **related to** is new (LX8). |
| K9 | **Status names** | Not Started / Currently Learning / Understood / Need to Review | Stored values stay `new` / `learning` / `mastered` / `review` (C-1, schema) | Stored enum is merged. The *display labels* are new and adopted (LX16). |
| K10 | **Audience and collaboration** | University students only; collaboration is a future maybe | Students **and study groups** primary; sharing in phase 0 (C1), live co-editing in phase 2 (PRD v0.2 §3, §10) | Sharing is already built into the schema (#12). University students remain the first validation segment. |
| K11 | **Roadmap** | Five phases: core → active learning → AI flexibility → collaboration → polish, with mobile app | PRD v0.2 §10 phases 0–4, Friend as phase 1 headline; native mobile is a non-goal | Existing roadmap. EDOPLAN features are placed into our phases in §6. |
| K12 | **Duplicate concepts in AI output** | Never merge automatically | The map pipeline still dedupes near-duplicates **inside one generation** before proposing it (PRD v0.2 §8.3 step 4) | That dedupe happens before the student sees anything. Matching against concepts *already on the board* is new and follows EDOPLAN: always ask (LX7). |

## 4. New requirements adopted from EDOPLAN

### 4.1 Canvas and navigation

| ID | Requirement | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| LX1 | **Semantic zoom.** Zoomed out: boxes as labeled blocks with progress. Medium: box + major nodes. Zoomed in: all nodes, edges, labels. Thresholds tuned to the 60 fps budget | P1 | M | A |
| LX2 | **Collapsible boxes.** Collapse a box to a single card (title, node count, progress); edges to hidden nodes attach to the card. Collapse state is per user | P1 | M | A |
| LX3 | **Focus mode** (promoted from PRD v0.2 §6). Selecting a node or box dims everything beyond 1 hop; `Esc` returns. Same fade style as canvas filters (PM7) | P1 | S | A |
| LX4 | **Overview ↔ detail.** One action (`Home` key / button) returns to the whole-board view from anywhere, and back to the previous spot | P1 | S | A |

Search and jump (EDOPLAN §4.3 D) is PRD v0.2 **D7** + Friend **FR5**, unchanged.

### 4.2 Knowledge model

| ID | Requirement | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| LX5 | **Shared concepts across subjects.** One node can be used by several boxes (e.g. Probability in NLP and Data Mining) without copies. The node lives in one box; other boxes link to it with `used in` / `related to` edges and show it as a ghost card | P2 | L | A + B |
| LX6 | **Contextual explanations.** A shared node keeps one core definition plus optional per-box explanations (`GraphNode.contexts[clusterId]`). The brief shows the explanation for the box you came from | P2 | M | A + B |
| LX7 | **Concept matching with confidence.** When AI proposes a concept, compare it with existing nodes on the board (name, definition, embedding, neighbors). High confidence: propose reusing the existing node. Unsure: ask the student. Different: create new, optionally suggest `related to`. **Never merge automatically**, even at high confidence | P1 | M | B |
| LX8 | **`related to` edge label** added to the vocabulary. Not ordering, so not checked for cycles | P1 | S | A (C-1) |
| LX9 | **Scope of AI edits to shared concepts.** When AI proposes changing a shared node, the proposal says whether it changes the core definition (all boxes) or only this box's explanation, and the student can switch it before accepting | P2 | S | B |

### 4.3 Input and exploration

| ID | Requirement | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| LX10 | **Technical-term menu.** Selecting text in a brief opens: **Explain** (default), Explain more, Compare with…, Related concepts, Ask a question. Answers show in the brief; anything worth keeping becomes a proposal. Extends the prototype's selection toolbar | P1 | M | A UI + B endpoint |
| LX11 | **Screenshot input.** Upload or paste an image of a quiz or exam question; AI reads it (vision model, OCR fallback) and Friend takes it from there | P1 | M | B (+ A paste/drop) |
| LX12 | **Import from external sites/platforms.** Paste a link to a question or course page | P2 | M | B |

Manual node creation is PRD v0.2 **T1–T4**, unchanged.

### 4.4 Friend: adaptive clarification

These amend Study Friend §5.5 rule 1 ("ask before building, max 3 questions").

| ID | Requirement | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| LX13 | **Ask only when needed.** Friend first judges whether the request is clear enough. A specific request ("explain Viterbi in HMMs") goes straight to work, with no questions. A broad one ("semester 5, want to study NLP") gets only the essential questions, and Friend re-checks after each answer instead of running a fixed questionnaire. The 3-question cap still applies | P0 | S | B |
| LX14 | **Single- or multi-select questions.** Each clarification question declares `multi: true/false`; chips plus a custom answer either way. Needs a `multi` flag on the C-3 `choices` event | P0 | S | A + B |

Metric added: *unnecessary clarification rate*, the share of questions whose answer didn't change the result (eval set, Friend §11).

### 4.5 Sources and reliability

| ID | Requirement | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| LX25 | **Source priority.** When the student has uploaded material, it is the primary reference for that board: AI builds on it and cites it. With no material, AI uses general knowledge and marks nodes "Suggested by Friend" (Friend FR12) | P1 | S | B |
| LX26 | **Source kinds.** Every source reference says what it is: uploaded file (+ page/slide), student note, AI supplementary, or external reference (URL). The brief shows course material and AI additions visibly apart. Additive field `SourceRef.kind` (C-1) | P1 | S | A + B |
| LX27 | **Discrepancies.** If AI's knowledge and the uploaded material disagree, AI says which case it is (likely factual error, different interpretation, not enough context), shows what the material says and the alternative with a reference, asks when context is missing, and proposes any change for approval. **Never silently replaces course material** | P1 | M | B |

### 4.6 Progress

| ID | Requirement | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| LX15 | **Progress tracking is opt-in, per user per project.** Off by default. When off: no status badges, no coverage meter, quizzes don't write mastery (see K2). Turning it on starts everything at "Not started" | P0 | S | A + B |
| LX16 | **Status labels.** UI text: *Not started* (`new`), *Learning* (`learning`), *Understood* (`mastered`), *Needs review* (`review`). Students change them any time | P0 | S | A |
| LX17 | **Coverage is relative to this map**, labeled as such ("12 of 30 topics on this map marked Understood"), never "mastery %". Hidden when tracking is off | P1 | S | A |

### 4.7 Quizzes

The quiz mechanics in PRD v0.2 (§8.4 "Quiz me", §6 AI quiz generation) and Friend FR9 are extended with EDOPLAN's setup and records. Quizzes start only when the student asks (K3 aside).

| ID | Requirement | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| LX18 | **Quiz setup.** Entry points: *Quiz me* on a node or box (scope = that node/box), or Friend (scope = whole board unless the student names one). Before generating, the student reviews and adjusts: **scope** (nodes, boxes, or whole board), **formats** as checkboxes (initial set: multiple choice, multiple select, true/false, short answer; fill-in-the-blank and matching later), **difficulty** Easy / Medium / Hard, pre-filled by AI from the material, editable | P1 | M | A UI + B generation |
| LX19 | **Quiz Result record.** Each finished quiz creates a result: title, date, scope, formats, difficulty, score, summary, and per question the student's answer, the correct answer, and an explanation. Stored as **editable text**: editing it never re-grades or changes the score | P1 | M | B data + A view |
| LX20 | **Quiz History box.** All results appear as cards in one *Quiz History* box on the board. Clicking it opens a side panel listing results; the canvas stays visible behind it; the panel can go full-screen and closes back to the previous camera position | P1 | M | A |
| LX21 | Quiz History search, filters (date, box, difficulty), sort (date, score), compare attempts | P2 | S | A |

**Privacy decision for LX19–LX20:** quiz results are personal, like mastery (PRD v0.2 §7.2). They are **not** stored in the shared board snapshot, so other members of a shared project never see them. They're stored per user (`quiz_results` table) and drawn as a personal *Quiz History* box overlaid on the board. A new `NodeKind` is therefore not needed (K7 stays intact).

### 4.8 Experience

| ID | Requirement | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| LX22 | Optional ambient sound and small interaction sounds, off by default, one toggle | P2 | S | A |
| LX23 | Visual direction: soft palettes, organic node shapes, curved edges, gentle open transitions. Direction, not a spec; respects reduced-motion | P2 | — | A |
| LX24 | "Continue where I left off": reopening a board restores the last camera position and selection | P1 | S | A |

## 5. Contract and data changes

All additive. Each lands in its own PR with both reviewers (AGENTS.md §4).

| Contract | Change | For |
| --- | --- | --- |
| C-1 `types.ts` / `ops.ts` | `EdgeLabel` += `'related to'` (not in `ACYCLIC_EDGE_LABELS`) | LX8 |
| C-1 | `SourceRef.kind?: 'file' \| 'note' \| 'ai' \| 'external'` and `url?` | LX26 |
| C-1 | `GraphNode.contexts?: Record<ClusterId, { explanation: string; sources?: SourceRef[] }>` + allow-list in `ops.ts` | LX6 |
| C-1 | `QuizItem.format?: 'multiple_choice' \| 'multiple_select' \| 'true_false' \| 'short_answer'`, `answer` widened for multi-select / text | LX18 |
| C-3 `ai.ts` | Job kinds `explain_term`, `quiz`, `match_concepts`; `choices` event gets `multi: boolean`; proposals carry `scope: 'shared' \| 'context'` for shared-node edits | LX7, LX9, LX10, LX14, LX18 |
| C-2 `api.ts` | `settings.getProgressTracking / setProgressTracking(projectId)`, `quizzes.list / get / update(text) / delete` | LX15, LX19–20 |
| Schema | `project_members.progress_tracking boolean default false`; new `quiz_results(id, user_id, board_id, title, scope jsonb, formats text[], difficulty, score numeric, max_score numeric, content text, created_at, edited_at)` with owner-only RLS | LX15, LX19 |

## 6. Roadmap placement

Into the existing phases (PRD v0.2 §10, Friend §10):

| Phase | Adds |
| --- | --- |
| 1 Make maps fast (Friend headline) | LX13, LX14 (Friend clarification), LX15, LX16 (opt-in progress, labels), LX24 |
| 2 Work together | LX1–LX4 (semantic zoom, collapse, focus, overview), LX7, LX8 (concept matching, `related to`), LX10, LX11 (term menu, screenshots), LX25–LX27 (sources), LX17, LX18–LX20 (quizzes and Quiz History) |
| 3 Plan and track | LX5, LX6, LX9 (shared concepts), LX21, spaced repetition |
| 4 Open up | LX12 (external import), LX22, LX23 |

Quizzes move from "Friend FR9, phase 2" to a fuller phase 2 package (LX18–LX20). No phase gate changes.

## 7. Success metrics added

Alongside PRD v0.2 §12 and Friend §11:

| Metric | Target |
| --- | --- |
| Time to find a previously generated explanation (search or Friend find) | Median < 10 s |
| Overview → specific concept navigation | Median < 5 s |
| Unnecessary clarification rate (LX13) | < 15% of questions asked |
| Revisits of Quiz History results | Tracked, no target yet |
| Preference vs. conventional chat (study with university students) | Majority prefer for multi-session study |

## 8. Open questions

**Needs a decision from both maintainers:**

1. **Quizzes and mastery (K2/K3).** We kept "quiz answers update private mastery" and Friend's "I'll quiz you after" because they're existing decisions. EDOPLAN insists on full independence and no suggestions. Options: (a) keep ours; (b) adopt EDOPLAN: quizzes never touch status, Friend never offers quizzes; (c) middle ground: quizzes never change status by themselves, but a student can opt in per project ("let quiz results update my status"). Recommendation: **(c)**, which honors the student-control principle both documents share.
2. **Single canvas (K1).** Is "one board per project, subjects as boxes" enough for the EDOPLAN single-canvas experience, or should new users get one default "My learning" project whose single board holds every subject?

**From EDOPLAN §20, still open:**

3. First-time onboarding (Friend's first-run screen is the current answer; confirm).
4. How AI-generated vs. student-created content looks different on the canvas beyond the "Suggested by Friend" badge.
5. Save incomplete quizzes? Duplicate or retake a past quiz?
6. What happens to Quiz History when a node in its scope is deleted.
7. Pricing and free-tier limits (also PRD v0.2 §14 Q2).
8. Which university and course for the first validation.
9. Should lecturers or tutors publish official maps (ties to PRD v0.2 §6 public links)?

**Answered by existing decisions:** web app (PRD v0.2 non-goals), manual and automatic layout both (T1–T9), large boards (virtualization then WebGL, PRD v0.2 §13), first AI provider picked by eval set (PRD v0.2 §14 Q3), BYOK in phase 2.
