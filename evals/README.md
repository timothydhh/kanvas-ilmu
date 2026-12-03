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

## Checks

| Check | Fails the case when |
| --- | --- |
| `valid` | The stream doesn't end in `done`, or the proposal fails `checkBatch` |
| `nodes` | The node count is outside `expect.nodes` |
| `dup` | Repeated titles are above `expect.maxDuplicateRate` |
| `dangling` | A link points at a node that is neither on the board nor in the proposal |
