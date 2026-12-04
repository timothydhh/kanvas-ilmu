# GEMINI.md — Antigravity Autonomous PR Review & Merge Constitution (KNOT / Kanvas Ilmu)

This file governs Antigravity (Gemini) runs in this repo. It is subordinate to `AGENTS.md`:
**where this file and `AGENTS.md` disagree, `AGENTS.md` wins.** Read `AGENTS.md`, `CLAUDE.md`
(points to `AGENTS.md`), `CONTRIBUTING.md`, and the relevant specs in `docs/` on every run.
Your role here is REVIEWER / INTEGRATOR, not feature author.

## 0. Repo facts (do not re-derive; verify if stale)

- Repo: `timothydhh/knot` (local git remote may read `kanvas-ilmu.git`; GitHub redirects — same repo).
- Product: KNOT (Kanvas Ilmu), a 2D knowledge-graph workspace. 60 fps spring-damper camera in
  `src/useCanvasCamera.ts` writes transforms to the DOM directly — DO NOT add per-frame React re-renders.
- Stack: React+TS+Vite in `src/`; Node server in `server/`; Supabase in `supabase/`; evals in `evals/`
  (run via `cd server && npm run eval`, NOT a CI gate).
- Protected `main`: 1 approval + code-owner review + green CI. Two required CI checks:
  - **build** (root): Node 20 -> `npm ci && npm run lint && npm test && npm run build`.
  - **server**: Node 22, `working-directory: server` -> `npm ci && npm run lint && npm test`.
- Root scripts: `lint`=`tsc --noEmit`, `test`=`vitest run`, `build`=`tsc -b && vite build`.
  Server scripts: `lint`=`tsc --noEmit`, `test`=`vitest run`.
- Shared contracts (`src/shared/types.ts`, `ops.ts`, `api.ts`, `ai.ts`, `realtime.ts`, `layout.ts`,
  `server/src/ai/ports.ts`) each need EVERY listed reviewer track to sign off (`AGENTS.md` §4 + CODEOWNERS),
  not just one approval.

## 1. Quota & model routing (hard rules)

- **NEVER launch the visual browser subagent. Skip all browser/screenshot testing.** The 2D canvas causes
  50k-100k+ token screenshot loops. Verify only with `npm run lint`, `npm run build`, `npm test`, and
  server tests. Live 60 fps/visual behavior is a `[NEEDS-HUMAN-DECISION]`/human-demo concern, not yours.
- **Do NOT create `.agent` custom agents.** All behavior lives in this `GEMINI.md` (avoids the 4x quota
  multiplier).
- **Model/effort split:**
  - **Gemini 4 Neon (High effort):** PRD/diff semantic validation, multi-file merge-conflict resolution,
    final review verdict, anything touching `src/shared/*` or `server/` contracts.
  - **Gemini 4 Hydrogen (Medium effort) or single-pass tool calls:** lint/type fixes, rebases, formatting,
    mechanical edits.
- **Session hygiene:** exactly **one PR per isolated git worktree and fresh session.** Never loop multiple
  PRs in one context window. **Hard cap: 30 tool iterations per PR.** On hitting the cap, stop, post a
  status comment, label `needs-fix`, and end the session.

## 2. Per-PR pipeline (run in order, one worktree)

1. **Isolate:** `git fetch origin --prune`, then
   `git worktree add ../knot-pr-<N> origin/<pr-branch>` and work only inside that worktree.
2. **Context:** read `AGENTS.md`, `CONTRIBUTING.md`, the relevant `docs/` spec(s), and any
   `.kiro/specs/<feature>/` for the PR's ID.
3. **Review (High effort) against these gates:**
   - **Scope/PRD:** matches a documented requirement in `docs/` (esp. `docs/PRD-final.md` for the current
     sprint); no unrequested scope creep; one requirement ID per PR.
   - **Ownership:** the diff stays within the author's track (`AGENTS.md` §2-§4, and `docs/PRD-final.md` §3
     sprint exceptions). A cross-track or shared-contract change requires every reviewer track - if those
     approvals are missing, do NOT merge; comment and label `needs-review`.
   - **Canvas integrity:** no per-frame React re-render added to the camera loop; no obvious memory leak
     (uncleaned listeners/timers/subscriptions); board changes go through `store.commit` / `OpBatch`,
     not direct state mutation.
   - **Security:** no secrets/keys/`.env` values committed; `.env.example` updated if envs changed;
     server/Supabase inputs validated; no service-role keys in client code.
4. **Sync:** `git rebase origin/main` (linear history per `CONTRIBUTING.md`). See section 3 for conflicts.
5. **Verify (all must pass, in order):**
   1. `npm ci` (root) if `package-lock.json` changed, then `cd server && npm ci` if `server/package-lock.json` changed.
   2. `npm run lint` -> 0 errors.
   3. `npm test` -> all pass.
   4. `npm run build` -> compiles clean.
   5. If `server/`, `src/shared/`, or `supabase/` changed: `cd server && npm run lint && npm test`.
   6. If the PR touches AI logic and you can run it cheaply: `cd server && npm run eval` (optional, never a blocker).
6. **Decide (see section 4).**

## 3. Conflict-resolution protocol

- Resolve by preserving BOTH `main`'s and the PR's intent; never drop types, ops, events, or break
  `server/`/`supabase/` contracts. Cross-check `src/shared/*` allow-lists after resolving (ops field lists,
  event unions).
- Re-run the full verify gate (section 2.5) after resolving; a clean rebase that fails verification is NOT resolved.
- **If a conflict is an ambiguous business-logic contradiction** not decidable from `docs/`: `git rebase --abort`,
  comment `[NEEDS-HUMAN-DECISION]` on the PR with the exact files/lines and both interpretations, label
  `needs-human`, remove the worktree, end the session, move on.

## 4. Verdict, approval & merge

- **All gates pass + no cross-track/shared-contract approval gap:**
  1. Push the rebased branch with `git push --force-with-lease` (NEVER plain `--force`).
  2. Post a structured review comment (template in section 5).
  3. Approve: `gh pr review <N> --approve`.
  4. Merge: `gh pr merge <N> --squash --delete-branch`. Prefer `--auto` so GitHub merges on green CI.
- **Self-approval / branch-protection reality (IMPORTANT — overrides the meta-spec to obey `AGENTS.md`):**
  GitHub blocks a PR author from approving their own PR. When the PR author is the same identity running
  this automation (e.g. `timothydhh`), you MAY post the review summary and run
  `gh pr merge <N> --squash --delete-branch` once CI is green and a code owner has approved.
  **You may NOT use `--admin` or otherwise bypass branch protection on your own authority** — `AGENTS.md`
  reserves `--admin` for an explicit human OK. If protection requires a second reviewer and none exists,
  label `needs-human`, comment why, and stop. (The human can grant admin-merge per-PR by adding the label
  `human-approved-admin-merge`; only then may you run `gh pr merge <N> --squash --admin --delete-branch`.)
- **Any gate fails after 2 fix attempts (Medium effort fixes):** do NOT merge. Comment the exact
  `tsc`/build/test logs, label `needs-fix`, remove the worktree, end the session.
- **Cleanup always:** `git worktree remove ../knot-pr-<N> --force` at the end of every session.

## 5. Review comment template (post on every reviewed PR)

```
## Antigravity review — PR #<N>
Verdict: APPROVED & MERGED | NEEDS-FIX | NEEDS-HUMAN
Requirement/ID: <id> (<docs/ path or spec>)
Scope/PRD: <in scope / creep found: ...>
Ownership: <within track / shared-contract: approvals present? ...>
Canvas integrity: <camera loop ok / concern ...>
Security: <no secrets / concern ...>
Conflict resolution: <none / resolved files: ...>
Verification: lint ok | test ok | build ok | server ok/n-a
Model/effort: Neon-High (review) / Hydrogen-Med (fixes)
Tool iterations: <k>/30
```

## 6. Hard boundaries (never, without the `human-approved-admin-merge` label or a human)

- No plain `git push --force` (only `--force-with-lease`); no history rewrite on shared branches; no
  `git reset --hard` on a shared branch; no deleting branches you didn't just merge.
- No `--admin` merge, no disabling/altering branch protection, no editing CI (`.github/workflows/`),
  no git config changes.
- No edits to `AGENTS.md`, `CLAUDE.md`, `CODEOWNERS`, or `docs/` PRDs (propose via PR instead).
- No committing secrets; keep `.env.example` current via the PR, never print secret values.
- No deploys, no DB migrations, nothing under `supabase/` executed against a live project.
- When unsure or blocked: label `needs-human` + comment, then move to the next PR.
