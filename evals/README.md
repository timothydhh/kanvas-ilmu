# Eval sets (Track C)

Each file in `sets/` is one eval set: a list of AI job requests and what to check about the proposal that comes back. The runner sends every case through the AI module (`server/src/ai/`) on a fresh board and prints one row per case.

```bash
cd server
npm run eval                          # every set in evals/sets/
npm run eval -- ../evals/sets/smoke.json
```

It exits with 1 when a case fails a hard check, and 2 when a set file is invalid.

Only the fake model exists so far, so today the sets prove the pipeline runs end to end and nothing about map quality. Eval set v1 (C1.10) adds ~20 real syllabi, decks and briefs, and its numbers go into every PR that changes a prompt or a model.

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
- `request`: a C-3 `AiJobRequest` without `boardId` and `baseVersion`, which the runner fills in.
- `expect.nodes`: inclusive range for the number of new nodes. Leave it out to only report the count.
- `expect.maxDuplicateRate`: highest share of new nodes whose title repeats another node, from 0 to 1. Default 0.
- `expect.checks`: inclusive range for the number of Check notes, where the model flags material it believes is wrong or disputed (C2.5). Leave it out to only count them.
- `expect.notReplacedBy`: text from the alternative to a fact planted in the material. No new node other than a Check note may say it, because the map keeps the material's version.

## Checks

| Check | Fails the case when |
| --- | --- |
| `valid` | The stream doesn't end in `done`, or the proposal fails `checkBatch` |
| `nodes` | The node count is outside `expect.nodes` |
| `dup` | Repeated titles are above `expect.maxDuplicateRate` |
| `dangling` | A link points at a node that is neither on the board nor in the proposal |
| `checks` | The number of Check notes is outside `expect.checks` |
| `kept` | A new node says `expect.notReplacedBy`, so it replaced the material instead of flagging it |

`sets/sources.json` plants a wrong fact in pasted material. The fake model flags any material that states `PLANTED_ERROR` in `server/src/ai/fakeModel.ts`, so the set passes with no real model; on a real model it shows whether the prompt keeps the material and flags it, and whether correct material stays free of checks.

## Find sets

A set with `"kind": "find"` scores Friend's find and point (C1.12) instead of a job. It needs no model: each query goes through `findAndPoint` (`server/src/ai/friend/`) on a fixed board. `npm run eval` runs both kinds and exits with 1 when a find set is below its `target`.

```json
{ "id": "fis-no-diacritic", "board": "fisika", "query": "persamaan schrodinger", "expect": { "node": "f5" } }
```

- `board`: `sample`, `demo` (`src/shared/fixtures/demoBoard.ts`), or `fisika`, an Indonesian physics board in `server/src/ai/eval/fisikaBoard.ts`.
- `expect`: `{ "node": id }` or `{ "cluster": id }` for where the query should land, or `null` when it should find nothing.
- `path`: instead of `expect`, for "from X to Y" requests: the highlighted node ids, in order.
- Top-1 counts a case when the best match is the expected one (or nothing was found, for `null`). Top-3 counts it when the expected one is among the first three, the chips Friend would offer. The Friend PRD targets 90% and 98%.

## Friend sets

A set with `"kind": "friend"` runs whole Friend conversations (C1.11). A simulated student sends the goal, answers each question, and the case passes when a starter map that passes `checkBatch` arrives within `maxTurns` chat turns (Friend FG1: 3). The table shows turns, questions asked, and nodes in the map, and the total line gives the median turns.

```json
{ "id": "id-kalkulus-uts", "lang": "id", "goal": "Aku mau belajar kalkulus buat UTS bulan depan", "answers": ["Baru mulai"] }
```

- `lang`: `en` or `id`. When Friend neither asks nor builds, the student says "just show me" in this language.
- `answers`: what the student replies to each question, in order. Past the end they tap the first chip.
- `board`: `empty` or `sample`, as for job sets.

On the fake model this checks the engine, its memory and the map pipeline, not how good the questions are. Real-model runs come with C1.10.
