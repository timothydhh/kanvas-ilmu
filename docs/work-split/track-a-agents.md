# Track A: split between two agents

Track A (Canvas & UX, @timothydhh) is worked on by two AI agents. This file says who does what so they never edit the same files at once.
Parent: [README](./README.md) · Requirements: [PRD-track-a-canvas-ux.md](./PRD-track-a-canvas-ux.md)

| Agent | Label | Owns |
| --- | --- | --- |
| **Kiro** | `agent:kiro` | The canvas and the board data: everything that draws or changes a board |
| **Claude Code (Track A)** | `agent:claude-a` | The app around the canvas: routing shell, screens, mock API, i18n |

Track B's agent is a separate Claude Code session on @nathanaeljs23's machine, and Track C (@nicklj22) has its own. `agent:claude-a` is only Track A's.

Since the three-track split, `src/api/real/` (the real C-2 client) is Track B's, and its `ai.ts` is Track C's. `src/api/` here means the wiring and the mock.

> **Status: Track A's Claude Code (`agent:claude-a`) is paused** at @timothydhh's request, until he says otherwise. Kiro takes the `agent:claude-a` issues and may edit that agent's files (and `src/main.tsx`) in the meantime, one requirement ID per PR as usual. The ownership table below stays the target split for when it resumes.

## 1. File ownership

An agent edits only files it owns. To change another agent's file, open an issue with the other agent's label (§4).

| Kiro | Claude Code (Track A) |
| --- | --- |
| `src/App.tsx` (becomes `BoardView`), `src/useCanvasCamera.ts`, `src/camera.ts` | `src/main.tsx`, `src/app/` (routing shell, layout) |
| `src/RadialWheel.tsx`, `src/SubCanvas.tsx`, `src/NodeBrief.tsx`, `src/ZoomControls.tsx` | `src/auth/` (login screens, session) |
| `src/store/` (BoardStore, progress store, undo history) | `src/dashboard/` (folders, project cards) |
| `src/canvas/` (toolbar, editing tools: new code goes here) | `src/settings/` (project settings, share dialog, BYOK page later) |
| `src/data.ts`, `src/theme.ts`, `src/types.ts`, `src/index.css` | `src/api/` (C-2 client wiring, mock implementation) |
| `src/shared/types.ts`, `src/shared/ops.ts` (C-1, with Track B review) | `src/i18n/` (helper + English strings) |
| `.kiro/specs/` | `src/ui/` (shared buttons, inputs, dialogs; new code only) |

Shared by both, change only through a PR the other agent's human approves: `package.json`, `vite.config.ts`, `tsconfig.json`, `AGENTS.md`, this file.

## 2. The seam between them

`main.tsx` (Claude) renders the shell. The `/board/:boardId` route renders Kiro's canvas:

```tsx
<BoardView boardId={boardId} api={api} />   // exported by Kiro from src/App.tsx
```

- `api` is a `KanvasApi` (C-2). Claude provides it (mock now, real later). Kiro's store uses it only for `boards.get`, `boards.submitOps`, and `boards.setProgress`.
- Save status (A0.3): Kiro's store exposes `useSaveStatus()`; Claude's header shows it.
- Until the shell exists, `main.tsx` keeps rendering `<App />` directly. Claude switches it in the A0.7/A0.4 PR.

## 3. Phase 0 assignments

| ID | Task | Agent | Depends on |
| --- | --- | --- | --- |
| A0.1 | BoardStore + client op engine (spec: `.kiro/specs/board-store-ops/`) | Kiro | — |
| A0.2 | Undo / redo | Kiro | A0.1 |
| #10 | `ops.ts`: strict ISO dates + `fields` patch merge | Kiro | — |
| A0.7 | Mock API implementing C-2 (memory + localStorage), `VITE_API=mock` | Claude | — |
| A0.4 | Login screens + session (mock auth) | Claude | A0.7 |
| A0.5 | Dashboard: folders, project cards | Claude | A0.7 |
| A0.6 | Project settings + share dialog | Claude | A0.7 |
| A0.3 | Save-state indicator | Claude (UI), Kiro (`useSaveStatus`) | A0.1, A0.7 |
| A0.8 | i18n helper | Claude builds `src/i18n/` and uses it in its screens; Kiro converts canvas strings in its own files | — |

Phase 1 (preview): Kiro takes A1.1–A1.6 (toolbar, editing) and A1.8 (proposal preview); Claude takes A1.7 (AI prompt UI), A1.10 (upload/import UI), and the AI shortcut wiring in A1.9 is Kiro's because it lives in `NodeBrief`.

## 4. How the two agents coordinate

- One issue per task, labelled `track:canvas` + `agent:kiro` or `agent:claude-a`. An agent only picks up issues with its own label.
- Branches: `feat/<ID>-<short>` as usual. One agent per branch; never commit to the other agent's branch.
- Need something from the other agent: open an issue with **their** label plus `handoff`, same format as AGENTS.md §7. Keep working against a stub meanwhile.
- Before starting, `git pull` and check `gh pr list` for open PRs touching your files.
- Each agent's PR gets reviewed by @nathanaeljs23 (Track B) as usual.
