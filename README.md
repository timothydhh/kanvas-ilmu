# KNOT

A spatial 2D knowledge-graph learning workspace (formerly Kanvas Ilmu). Syllabus topics become nodes on
an explorable canvas with game-inspired navigation: Apple-style kinetic camera,
fog of war, a radial inventory wheel, and nested material sub-canvases.

## Features

**The canvas**
- Boards are made of boxes (clusters) and typed nodes — concepts, tasks, milestones, notes, files and links — joined by a fixed vocabulary of edges: *prerequisite of*, *part of*, *used in*, *example of*, *contrasts with*, *blocks*, or a custom label.
- A fast spatial viewport: cursor-anchored zoom, kinetic panning, a minimap, a hold-**Shift** radial wheel, a command palette, fog of war, and nested sub-canvases for course material.
- Direct manipulation: draw boxes, place nodes and sticky notes, connect nodes, rename inline, and undo/redo. Every AI change arrives as a proposal you can accept in full, accept in part, or reject.

**Studying and planning**
- A brief for every node: takeaway, notes, page-cited source passages from uploaded files, connections, and a quick-check question.
- Tasks and milestones carry status, priority, assignees, start/due dates and a checklist; *blocked by* links show what is still in the way.
- Private mastery per node (not started, learning, understood, needs review) and a board coverage ring. Mastery is never part of the shared board.

**Workspace**
- A dashboard of projects and folders with pinned, recent and today sections, search, previews, archive and trash.
- Study-guide and sprint templates to start a board in one click.
- Share a project with an invite link and owner, editor, commenter or viewer roles; Supabase handles magic-link and Google sign-in.

**AI**
- Build a map from a topic, pasted text, or an uploaded file — PDF, Word, PowerPoint, Markdown, plain text, and screenshots/photos read by a vision model.
- Expand a node deeper, with a real example or a simple analogy, and import a Markdown outline. Progress streams while the map builds.
- AI changes are proposals, never direct writes; nodes taken from your material keep page-cited sources.
- The server routes each job to a configured Anthropic or OpenAI model with per-task effort, and enforces a monthly per-user quota on the platform key.

**Two ways to run it**
- **Browser-only demo**: a mock API keeps boards in the browser, so the app runs with no backend.
- **Full stack**: a Hono + Zod API on Postgres/Supabase (auth, RLS, sharing, file storage, job queue) plus the AI gateway.

## Stack

- React 18 + TypeScript + Vite
- Custom DOM/SVG spatial viewport with a 60fps spring-damper camera loop
- Hono + Zod API on Node 22, Postgres/Supabase with row-level security, and Supabase Storage
- A Postgres-backed job queue and Anthropic/OpenAI adapters that stream job progress as NDJSON
- Vitest for unit and contract tests; GitHub Actions for CI

## Getting started

```bash
npm install
npm run dev
```

Open the URL Vite prints (default http://localhost:5173).

### Scripts

| Script          | Purpose                          |
| --------------- | -------------------------------- |
| `npm run dev`   | Start the dev server             |
| `npm run build` | Type-check and produce a build   |
| `npm run lint`  | Type-check only (`tsc --noEmit`) |

## Controls

| Action                    | Control                                   |
| ------------------------- | ----------------------------------------- |
| Pan (grab)                | Drag the canvas                           |
| Pan without holding mouse | Hold **Space**, then move the mouse       |
| Zoom (cursor-anchored)    | Scroll wheel / trackpad                   |
| Select node              | Click                                     |
| Node brief               | Double-click                              |
| Radial wheel             | Hold **Shift** (cursor centers the wheel) |

## Working together

See [CONTRIBUTING.md](./CONTRIBUTING.md) for branch naming, commit style, and the
PR flow. The `main` branch is the integration branch; do feature work on
`feat/*` branches and open a PR.
