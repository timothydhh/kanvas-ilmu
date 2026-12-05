# Eval sets (Track C)

Each file in `sets/` is one eval set: a list of AI job requests and what to check about the proposal that comes back. The runner sends every case through the AI module (`server/src/ai/`) on a fresh board and prints one row per case.

```bash
cd server
npm run eval                          # every set in evals/sets/ and evals/assistant/
npm run eval -- ../evals/sets/smoke.json
```

It exits with 1 when a case fails a hard check, and 2 when a set file or an option is invalid.

By default the sets run on the fake model, which proves the pipeline runs end to end and nothing about map quality. For that, run them on a real model (below). Eval set v1 (C1.10) adds ~20 real syllabi, decks and briefs, and its numbers go into every PR that changes a prompt or a model.

## Real models

A real model runs only when `--model` names it, so `npm run eval` on its own (and in CI) never costs anything.

```bash
cd server
npm run eval -- --model anthropic:claude-opus-5-5
npm run eval -- --files ~/kanvas-eval-files --model anthropic:claude-opus-5-5 --model anthropic:claude-sonnet-5-5 --max-cost 20
```

- `--model provider:model`: written as for `AI_MODEL`. Repeat it to compare models. Each model runs every set, and a table at the end compares them. Only `anthropic` has an adapter so far.
- **The key** comes from `server/.env`, the file the server reads: `ANTHROPIC_API_KEY`. If it's missing, the command says which one to set.
- `--effort low|medium|high|xhigh|max`: defaults to `AI_EFFORT`, else `medium`, as on the server.
- `--max-cost <usd>`: the most the whole run may spend, all models together. The default is $5.
  - At the cap, the case that's running finishes, the rest is left out, and the tables say how many cases didn't run.
  - A model with no known price stops after its first call, since the cap can't hold without one.
- `--files <folder>`: one `generate_map` case per file in the folder, as if it were uploaded. Hidden files are skipped.
  - Use it for the C1.10 course files, and keep them outside the repo.
  - With `--files` and no set files named, only the folder runs.
- Find sets need no model, so they run once.

`first ms` is the time to the first ops event. C1.5 wants that under 10 s for a file, and the total line gives the median and the slowest. `cost` is worked out from the usage the provider reports, at list prices.

## Case format

```json
{
  "id": "topic-empty-board",
  "board": "empty",
  "request": { "kind": "generate_map", "input": { "kind": "topic", "topic": "Photosynthesis" } },
  "expect": { "nodes": [3, 15], "maxDuplicateRate": 0 }
}
```

- `board`: `empty`, or `sample` for `src/shared/fixtures/sampleBoard.ts`.
- `file`: optional. A file uploaded before the job, as a path relative to the set file. The request reads it as `{ "kind": "file", "fileId": "eval-file" }`.
- `request`: a C-3 `AiJobRequest` without `boardId` and `baseVersion`, which the runner fills in.
- `expect.nodes`: inclusive range for the number of new nodes. Leave it out to only report the count.
- `expect.maxDuplicateRate`: highest share of new nodes whose title repeats another node, from 0 to 1. Default 0.
- `expect.checks`: inclusive range for the number of Check notes, where the model flags material it believes is wrong or disputed (C2.5). Leave it out to only count them.
- `expect.notReplacedBy`: text from the alternative to a fact planted in the material. No new node other than a Check note may say it, because the map keeps the material's version.

## Checks

| Check | Fails the case when |
| --- | --- |
| `valid` | The stream doesn't end in `done`, or the proposal fails `checkBatch`. Only a chat turn or a term answer (`explain_term`) may end with no proposal |
| `nodes` | The node count is outside `expect.nodes` |
| `dup` | Repeated titles are above `expect.maxDuplicateRate` |
| `dangling` | A link points at a node that is neither on the board nor in the proposal |
| `answer` | A term answer (`explain_term`, LX10) streams no message text. It has no column; a failure shows under "Failed checks" |
| `checks` | The number of Check notes is outside `expect.checks` |
| `kept` | A new node says `expect.notReplacedBy`, so it replaced the material instead of flagging it |

`sets/sources.json` plants a wrong fact in pasted material. The fake model flags any material that states `PLANTED_ERROR` in `server/src/ai/fakeModel.ts`, so the set passes with no real model; on a real model it shows whether the prompt keeps the material and flags it, and whether correct material stays free of checks.

## Search sets

A set with `"kind": "search"` scores U13's `ai.search` (`server/src/ai/search/`) on messy queries: no diacritics, caps, stray punctuation, split or reordered words, English on an Indonesian board. It needs no model and no network (the web is a stand-in). Run it on its own: `npm run eval -- ../evals/search/messy.json`.

```json
{ "id": "file-messy", "board": "fisika", "query": "KAWAT-NANO elektron??", "expect": { "file": "fis-bab2", "page": 4 } }
```

- `board`: as for find sets. `scope`: `{ "clusterId": id }` or `{ "nodeId": id }`, as U3's scope chip sends it.
- `expect`: `{ "node": id }`, `{ "file": id, "page": n }`, or `{ "web": true }` when nothing in the course covers the query, so the web must be asked.
- `files` holds the pages of course files by id, and `cites` adds citations to the boards' nodes, so file pages are searched as on a real board.
- Top-1 counts a case when its expected hit comes first, top-3 when it's among the first three. The set passes at its `target`.

## Find sets

A set with `"kind": "find"` scores Friend's find and point (C1.12) instead of a job. It needs no model: each query goes through `findAndPoint` (`server/src/ai/friend/`) on a fixed board. `npm run eval` runs both kinds and exits with 1 when a find set is below its `target`.

```json
{ "id": "fis-no-diacritic", "board": "fisika", "query": "persamaan schrodinger", "expect": { "node": "f5" } }
```

- `board`: `sample`, `demo` (`src/shared/fixtures/demoBoard.ts`), or `fisika`, an Indonesian physics board in `server/src/ai/eval/fisikaBoard.ts`.
- `expect`: `{ "node": id }` or `{ "cluster": id }` for where the query should land, or `null` when it should find nothing.
- `path`: instead of `expect`, for "from X to Y" requests: the highlighted node ids, in order.
- Top-1 counts a case when the best match is the expected one (or nothing was found, for `null`). Top-3 counts it when the expected one is among the first three, the chips Friend would offer. The Friend PRD targets 90% and 98%.

## Routing sets

A set with `"kind": "route"`, in `evals/assistant/`, scores which job the chat window's assistant starts for a message (U11). It needs no model: routing is rules only (`server/src/ai/assistant/route.ts`), and anything the rules don't catch goes to Friend. `npm run eval` exits with 1 when a routing set is below its `target`; the PRD asks for 9 in 10.

```json
{ "id": "expand-selected-id", "board": "fisika", "selected": ["f10"], "message": "jabarkan lebih detail", "expect": "expand_node", "node": "f10" }
```

- `board`: `empty`, or a find set board (`sample`, `demo`, `fisika`).
- `selected`: node ids selected when the message was sent. `files`: how many files were attached.
- `expect`: the job kind. `node`: for `expand_node` and `explain_term`, the node it should be about.

## Flow C sets

A set with `"kind": "friend_flow"` runs scripted Friend conversations for Study Friend Flow C (C2.3): what to study next (FR7), explaining and comparing from chat (FR8), quizzes in chat (FR9) and an upload mid-chat (FR10). Each turn says something and checks what came back. A case passes when every turn does.

```json
{
  "id": "en-quiz-box-right-answer",
  "turns": [
    { "say": "Quiz me on this box", "select": { "nodeIds": [], "clusterIds": ["c1"] }, "expect": { "chips": 3, "proposal": null } },
    { "say": "Tokens", "expect": { "actions": [{ "kind": "set_mastery", "nodeId": "n1", "status": "mastered" }] } }
  ]
}
```

- `board`: `demo` (the default), `sample` or `empty`.
- `progress`: the user's private mastery before the first turn, by node id. `tracking`: LX15 progress tracking; leave it out for "unknown".
- `files`: files the turns can attach, as `{ "name", "text", "mimeType"? }`. The type comes from the name's extension when it is left out.
- A turn: `say`, and optionally `select` (node and box ids), `attach` (file names) and `accept` (apply its proposal before the next turn).
- `expect`: `actions` (every action event, in order), `chips` (how many), `proposal` (`null` for none, `true` for any, or op counts such as `{ "update_node": 2 }`) and `warning` (text some warning contains). Every proposal must pass `checkBatch`.
- Mastery a turn sets is saved before the next turn, as the client does.

On the fake model this checks the engine end to end. With `--model` it also checks that a real model picks the intent each turn needs; how well it words replies and quiz questions is not scored yet.

## Friend sets

A set with `"kind": "friend"` runs whole Friend conversations (C1.11). A simulated student sends the goal, answers each question, and the case passes when a starter map that passes `checkBatch` arrives within `maxTurns` chat turns (Friend FG1: 3). The table shows turns, questions asked, and nodes in the map, and the total line gives the median turns.

```json
{ "id": "id-kalkulus-uts", "lang": "id", "goal": "Aku mau belajar kalkulus buat UTS bulan depan", "answers": ["Baru mulai"] }
```

- `lang`: `en` or `id`. When Friend neither asks nor builds, the student says "just show me" in this language.
- `answers`: what the student replies to each question, in order. Past the end they tap the first chip.
- `board`: `empty` or `sample`, as for job sets.

On the fake model this checks the engine, its memory and the map pipeline, not how good the questions are. Run it with `--model` for that.

## Fact-check sets

A set with `"kind": "factcheck"` runs U14's fact-check alone (`server/src/ai/check/factCheck.ts`): each case gives pages of course material and statements that cite them, and the model labels each statement. It isn't in `evals/sets/`, so a plain `npm run eval` skips it; run it on the cheap model the server uses, for well under a cent:

```
npm run eval -- ../evals/factcheck/planted.json --model anthropic:claude-haiku-5-5
```

```json
{ "title": "Ribosomes", "takeaway": "Store the cell's DNA.", "pages": [3], "expect": "unsupported" }
```

- `expect`: `unsupported` must be flagged (a planted error, or a claim the pages don't make); `supported` must not be (`partly` counts as not flagged); `partly` takes any verdict.
- A case passes when every statement in it is right. The table ends with how many planted statements were flagged and how many backed ones were flagged by mistake.

## Demo sets

A set with `"kind": "demo"` scripts a chat-window session on a course PDF and runs it through the same server code as `POST /ai/assistant` (`server/src/ai/eval/demoSet.ts`), on in-memory storage. The PDF is written from the set's own text, one string per page, so the material stays readable in the JSON. The fact-check runs on the server's check model (`AI_MODEL_CHECK`, Haiku for Anthropic), and the set fails when it adds more than `maxCheckShare` (default 30%) to a map's own cost.

It needs a real model, since the fake one can't read the file or answer about it, and it isn't in `evals/sets/`. On Haiku, `evals/demo/calvin.json` (demo step 3) costs about half a cent. Run it before a deploy:

```
npm run eval -- ../evals/demo/calvin.json --model anthropic:claude-haiku-5-5 --max-cost 0.10
```

```json
{ "say": "What is the Calvin cycle?", "expect": { "route": "explain", "fileSources": true, "factCheck": true } }
```

- A turn either says something (`say`) or answers the last turn's choices (`pick`: the first option matching this pattern, else the first option). `attach` sends the file with it; `accept` applies its proposal to the board, as the chat window's Accept does.
- `expect`, all optional: `route` (the routing rule, see `server/src/ai/assistant/route.ts`), `sourced` (every proposed node has a source or is marked general knowledge), `factCheck`, `fileSources` (the answer cites a page of the file), `choices`, and `action` (a Friend action kind, e.g. `set_mastery` for a graded answer).
- The table shows each turn's route, its cost and the fact-check's part of it, and what the chat would show: nodes, verdicts, chips and pages, choices, mastery.
