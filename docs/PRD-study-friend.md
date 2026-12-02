# PRD: Study Friend (conversational guide that builds the map)

Status: draft for review. Extends [PRD v0.2](./PRD.md).
Author: Nathanael Joshua · Reviewer: timothydhh
Working name: **Friend** (final name is an open question, §13)

---

## 1. Summary

Friend is a chat companion that is the first thing a user talks to. The user says what they want in their own words, for example *"I want to study NLP but I don't know where to start"*, and Friend replies like a fellow student texting back: short, warm, practical. Everything Friend suggests and creates lands on the mind map. The user can also ask Friend to do things on the canvas, such as *"where was that topic about attention you mentioned?"*, and Friend flies the camera to that node or file.

The chat is how you talk to the product. The map is what you end up with.

## 2. Why

- **The empty canvas is our weakest moment.** PRD v0.2 map generation needs material (a PDF, slides, pasted text). Many students start with only a goal and no material. Today they'd face a blank board.
- **Students already ask chatbots "where do I start?"** The answer ends up as a wall of text that scrolls away. Friend gives the same help but leaves behind a structured map they can come back to and track progress on.
- **It unifies features PRD v0.2 lists separately**: map generation (§8.3), the chat panel and "Ask the board" (§8.4), onboarding (§6), and AI quizzes. One entry point instead of four.
- It directly serves goal **G1** (first useful map in under 2 minutes) and **G4** (AI output lands as reviewable graph changes, not a chat wall).

## 3. Users and stories

Primary persona stays the **student** (PRD v0.2 §3).

| # | As a… | I want to… | So that… |
| --- | --- | --- | --- |
| S1 | Student with only a goal | Tell Friend "I want to learn NLP, no idea where to start" | I get a starting path without having to find material first |
| S2 | Student | Answer a few quick questions about my level, goal and deadline | The plan fits me instead of being generic |
| S3 | Student | See the map grow while we talk | I understand the structure, not just read about it |
| S4 | Student | Ask "where was the thing about attention?" | The camera takes me to it instead of me hunting |
| S5 | Student | Ask "what should I do next?" | Friend points to the next node based on my progress |
| S6 | Student | Say "explain this simpler" or "quiz me on this box" | I learn inside the map without leaving it |
| S7 | Student | Upload my lecture slides mid-conversation | Friend re-grounds the map on my actual course material |
| S8 | Student | Come back next week and continue | Friend remembers what we discussed and what I've finished |

## 4. Goals and non-goals

**Goals**

- FG1. A user with only a goal sentence has an accepted starter map within **3 chat turns and under 2 minutes**.
- FG2. Every substantive suggestion from Friend exists on the map, not only in the chat.
- FG3. "Find / go to" requests land on the right node or file in **≥ 90%** of cases on our eval set.
- FG4. Friend feels like a peer: short messages, plain language, no lecturing, no pressure.

**Non-goals (for now)**

- General-purpose chatbot. Friend stays on the user's learning or project goal and the board.
- Voice chat, avatars, or a character with a backstory.
- Friend acting on boards the user didn't open with it, or messaging other people.
- Streaks, nagging notifications, guilt messages (guardrail from PRD v0.2 §4).

## 5. Experience

### 5.1 Where it lives

- **First run / new project**: the dashboard's "New project" opens a full-width Friend conversation with an empty board beside it. The prompt is a single question: *"What do you want to learn or get done?"* There is also a "Start from my material" button for users who already have files.
- **Inside a board**: Friend is a collapsible chat panel on the right (same slot as PRD v0.2's chat panel; they are the same thing now). Keyboard: `Cmd+J` or `/` opens it, focused on the selection if there is one.
- **Messenger feel**: chat bubbles, Friend's typing indicator, short consecutive messages instead of one long block, quick-reply chips ("Beginner", "Some Python", "Exam in 6 weeks").

### 5.2 Flow A: from a goal to a starter map

1. **User:** "I want to study NLP but don't know where to start."
2. **Friend asks before building**, at most 3 short questions, offered as chips plus free text:
   - Current level ("Never coded" / "Know Python" / "Did some ML")
   - Goal ("Pass a course" / "Build a project" / "Just curious")
   - Time ("Exam date?" / "Hours per week?")
   The user can skip: "just show me" builds with sensible defaults.
3. **Friend proposes the path in chat and on the canvas at the same time.** Chat: *"OK, here's how I'd do it. Four stops: text basics → word meaning → sequence models → transformers. Start with Tokenization, it's quick."* Canvas: four boxes and their nodes stream in as ghost cards (PRD v0.2 proposal preview), with a numbered path line through them.
4. **User accepts all, accepts per box, or says "less math please"**, and Friend revises the proposal.
5. **Friend ends with one next step**, never a list of ten: *"Open Tokenization when you're ready. I'll quiz you after."* The camera flies to that node.

### 5.3 Flow B: find and point

- **User:** "Where was that thing about attention you mentioned?"
- Friend searches the board (titles, content, its own past messages, files) and replies *"Here →"* while the camera flies to the **Attention** node, which pulses for 2 s. If the match is a file or a slide, the material sub-canvas opens at that card or page.
- **Ambiguous matches**: Friend shows up to 3 options as chips ("Self-attention node", "Slide 14 of Week 5 PDF", "Our chat on Tuesday"), each of which flies the camera.
- **No match**: Friend says so and offers to add it ("Not on your map yet. Want me to add it?").

### 5.4 Flow C: working through the map

| User says | Friend does |
| --- | --- |
| "What should I do next?" | Picks the next node from the path and mastery status, flies there, one-line reason |
| "Explain this simpler" (node selected) | Short reply in chat + proposes an `analogy` addition to the node (PRD v0.2 §8.4 expand node) |
| "Quiz me on this box" | Asks quiz questions one by one in chat; results update the user's private mastery |
| "I don't get the difference between RNN and LSTM" | Answers briefly, proposes a `contrasts with` edge and a comparison note node |
| "Add a box for my project ideas" | Proposes the box at a free spot |
| "Here are my lecture slides" (upload) | Runs the PRD v0.2 §8.3 pipeline, then proposes how to merge it with the existing starter map (keep, replace, or attach as sources) |
| "Show me only what I haven't started" | Applies the canvas filter (PM7) |

### 5.5 Rules for Friend's behavior

1. **Ask before building**, but never more than 3 questions in a row. Respect "just show me".
2. **Short messages.** Default under 60 words per bubble; split instead of writing paragraphs.
3. **Anything worth keeping goes on the map.** If Friend explains a concept that isn't a node, it proposes one.
4. **Never edits the map silently.** Content changes are always proposals (PRD v0.2 G4, §8.5). Navigation (fly camera, highlight, open brief, filter) is applied immediately because it is harmless and reversible.
5. **One next step at a time.**
6. **Honest about grounding.** Nodes created from a goal alone (no material) are marked *"Suggested by Friend"* until a source is attached. Friend says when it is unsure.
7. **Calm tone.** No streaks, no "you're falling behind". Deadlines are mentioned as information, not pressure.
8. **Stays on topic.** Off-topic requests get a short, friendly redirect.
9. **Language.** Replies in the language the user writes in (relevant to PRD v0.2 §14 Q5, Indonesian).

## 6. Features and priority

Effort and priority use PRD v0.2 conventions (S ≤ 2 days, M ≤ 1 week, L 2+ weeks; P0 next release).

| ID | Feature | Priority | Effort | Track |
| --- | --- | --- | --- | --- |
| FR1 | Friend chat panel + first-run full-screen conversation, chips, typing indicator | P0 | M | A |
| FR2 | Conversation engine: tool-using chat on the AI gateway, streaming messages + actions | P0 | L | B |
| FR3 | **Goal → starter map** (Flow A): clarifying questions, then map proposal via the generation pipeline with topic input | P0 | M | B |
| FR4 | Proposal preview driven from chat (reuses PRD v0.2 A1.8), with path line and numbered order | P0 | S | A |
| FR5 | **Find and point** (Flow B): board search tool + `focus` action + camera fly + pulse | P0 | M | A + B |
| FR6 | Conversation memory per project; messages linked to the nodes they created | P0 | M | B |
| FR7 | "What next?" using path order + private mastery | P1 | S | B |
| FR8 | Expand / explain / analogy from chat (replaces PRD v0.2 brief shortcuts as the main entry) | P1 | S | B |
| FR9 | Quiz in chat, updating mastery | P1 | M | A + B |
| FR10 | Upload mid-chat and merge with the starter map | P1 | M | B |
| FR11 | Filter / highlight actions from chat | P1 | S | A |
| FR12 | "Suggested by Friend" badge and attach-source flow | P1 | S | A |
| FR13 | Long-term memory summary (what the user knows, prefers, finished) | P2 | M | B |
| FR14 | Friend in study groups: answers scoped to the shared map, mentions who covers which box | P2 | M | A + B |

## 7. Architecture

### 7.1 Where it sits

Friend is not a separate system. It is a **conversation job type on the existing AI gateway** (PRD v0.2 §8.2), with a fixed set of tools. Map changes reuse the op batches and proposal flow; navigation uses new action events.

```
Chat panel ──► POST /ai/jobs { kind: 'chat' } ──► AI gateway
                                                   ├─ context: conversation (recent turns + summary),
                                                   │           board outline, selection, mastery
                                                   ├─ model (medium tier for chat)
                                                   └─ tools ─┬─ search_board        (read)
                                                             ├─ get_node             (read)
                                                             ├─ propose_ops          (→ proposed batch)
                                                             ├─ generate_map         (→ §8.3 pipeline, large tier)
                                                             ├─ focus / highlight / open_brief / set_filter (→ action events)
                                                             └─ ask_choices          (→ quick-reply chips)
           ◄── NDJSON: message deltas, actions, ops, done ──┘
```

### 7.2 Tools Friend can call

| Tool | Effect | Needs user accept? |
| --- | --- | --- |
| `search_board(query)` | Semantic + keyword search over nodes, boxes, files (pages), and past messages | No (read) |
| `get_node(id)` | Node + neighbors + mastery | No (read) |
| `generate_map(input, anchor?)` | Runs the PRD v0.2 §8.3 pipeline; input can be `topic` + the answers from Flow A | Yes, arrives as proposal |
| `propose_ops(ops)` | Add/edit nodes, boxes, edges | Yes |
| `focus(target)` | Fly camera to a node, box, or file page; pulse it | No |
| `highlight(nodeIds)` | Glow a set of nodes (e.g. a path) for this session | No |
| `open_brief(nodeId)` / `open_material(fileId, page?)` | Open the brief or sub-canvas | No |
| `set_filter(filter)` | Apply a canvas filter (PM7) | No |
| `ask_choices(options)` | Show quick-reply chips | No |
| `quiz(nodeIds)` | Start an in-chat quiz | No (results write private mastery) |

Deletes and destructive edits are never available as immediate actions; they only exist inside `propose_ops` and need explicit confirmation (PRD v0.2 §8.5).

### 7.3 Model routing

| Step | Tier | Why |
| --- | --- | --- |
| Chat turns, clarifying questions, find | Medium | High volume, needs good tone and tool use |
| `generate_map` | Large (existing pipeline) | Structure quality |
| Conversation summary for memory | Small | Cheap background job |

### 7.4 Memory

- **Short-term**: last ~20 turns sent verbatim.
- **Project memory**: a rolling summary (goal, level, deadline, preferences like "less math", what was covered) regenerated every ~10 turns by a small model and stored on the conversation.
- **Board as memory**: Friend doesn't need to remember the map content; it reads the board outline and searches it. Every node Friend creates stores `createdByMessageId`, so "the thing you mentioned" resolves through the board, not through fragile chat recall.

## 8. Contract changes

### 8.1 C-3 `src/shared/ai.ts` (Track B, additive)

```ts
// new request kind
| (AiJobBase & {
    kind: 'chat'
    conversationId: Id | null        // null = start a new conversation
    message: string
    selection?: { nodeIds: Id[]; clusterIds: Id[] }
    attachments?: { fileId: Id }[]
  })

// new stream events
| { type: 'message_start'; messageId: Id }
| { type: 'message_delta'; messageId: Id; text: string }
| { type: 'message_end'; messageId: Id }
| { type: 'choices'; messageId: Id; options: { id: string; label: string }[] }
| { type: 'action'; action: FriendAction }        // applied immediately by the client

type FriendAction =
  | { kind: 'focus'; target: { nodeId: Id } | { clusterId: Id } | { fileId: Id; page?: number } }
  | { kind: 'highlight'; nodeIds: Id[]; ordered?: boolean }   // ordered = draw path line
  | { kind: 'open_brief'; nodeId: Id }
  | { kind: 'open_material'; fileId: Id; page?: number }
  | { kind: 'set_filter'; filter: 'not_started' | 'learning' | 'needs_review' | 'none' }
```

Map proposals keep using the existing `ops` and `done` events, so the preview UI is shared with plain map generation.

### 8.2 C-1 `src/shared/types.ts` (Track A, additive)

- `GraphNode.origin?: { by: 'friend'; messageId: Id; grounded: boolean }` for the "Suggested by Friend" badge and for find-by-conversation.

### 8.3 C-2 `src/shared/api.ts` (Track B, additive)

```ts
friend: {
  listConversations(projectId: Id): Promise<ConversationSummary[]>
  getMessages(conversationId: Id, before?: Id): Promise<ChatMessage[]>
}
```

### 8.4 Data model additions

```
conversations(id, project_id, user_id, title, summary, created_at, updated_at)
messages(id, conversation_id, role: 'user'|'friend', text, actions jsonb, batch_id, created_at)
```

Conversations are private to the user by default (FR14 later adds shared ones).

## 9. Work split

| Track A: Canvas & UX (timothydhh) | Track B: Backend & AI (Nathanael Joshua) |
| --- | --- |
| FR1 chat panel + first-run screen | FR2 conversation engine + tools |
| FR4 proposal preview from chat, path line | FR3 goal → starter map (clarify, then generate) |
| FR5 client side: camera fly + pulse, ambiguous-match chips | FR5 server side: `search_board` (embeddings + keyword), match ranking |
| FR11, FR12 filter/highlight actions, Friend badge | FR6 conversations + messages tables, memory summary |
| FR9 quiz UI | FR7, FR8, FR10, quiz generation |
| Mock: replay recorded chat streams from `src/shared/fixtures/` | Eval set: goal prompts + find queries (see §11) |

Handoff: Track B publishes 3 recorded NDJSON chat transcripts as fixtures in week 1 of this feature, so Track A builds the whole UI against the mock.

## 10. Roadmap placement

Proposal: **Friend becomes the headline of Phase 1** ("Make maps fast") in PRD v0.2 §10.

| Phase | Friend scope |
| --- | --- |
| 1 | FR1–FR6 (talk → starter map, find and point, memory per project) |
| 2 | FR7–FR12 (what next, explain, quiz, upload mid-chat, filters, badge) |
| 3+ | FR13 long-term memory, FR14 group Friend |

Phase 1 exit criterion becomes: *a student with only a goal sentence, or with slides, gets an accepted map in under 2 minutes, and can ask Friend to find any node on it.*

## 11. Success metrics

| Metric | Target |
| --- | --- |
| Goal sentence → accepted starter map | Median ≤ 3 turns, < 2 min |
| Starter map node acceptance rate | > 70% (same bar as PRD v0.2 §12) |
| Find/point accuracy on eval queries | ≥ 90% top-1, ≥ 98% in top-3 chips |
| Share of new projects started through Friend | > 50% |
| Return in 7 days among Friend-started projects | Higher than non-Friend projects |
| Chat cost per active user per month | Within the free-tier budget (PRD v0.2 §8.5) |

**Eval set additions**: ~30 goal sentences across levels and subjects (NLP, calculus, organic chemistry, a product launch), scored on question quality, map structure, and tone; ~50 find queries against fixed boards, scored on top-1/top-3 accuracy.

## 12. Risks

| Risk | Mitigation |
| --- | --- |
| Chatty persona, little substance | Rule 3: anything worth keeping becomes a proposal. Measure % of turns that produce ops or actions |
| Maps from a goal alone are generic or wrong | "Suggested by Friend" badge, prompt to attach material, eval set on goal prompts |
| Too many questions before value | Max 3, chips, "just show me" |
| Cost from long conversations | Medium tier for chat, rolling summary instead of full history, cache board outline per version |
| Prompt injection via uploaded files or board content | Same rule as PRD v0.2 §8.5: content is data, Friend acts only via tools, content changes are proposals |
| Users treat Friend as a general chatbot | Scope rule 8, polite redirect |
| Overlap with the PRD v0.2 chat panel causes two UIs | Friend **replaces** the chat panel; one panel, one engine |

## 13. Open questions

1. Name: "Friend", "Study Buddy", "Kawan", or something tied to Kanvas?
2. Does Friend have a light persona (name, avatar) or stay neutral?
3. Should the first-run Friend screen be mandatory for new projects, or one option next to "blank board" and "from material"?
4. For project teams (non-study), is Friend the same assistant with a different tone, or hidden until Phase 3?
5. Are conversations private, shared with the project, or user's choice per conversation?
6. Free-tier limit: count chat turns, map generations, or tokens?
