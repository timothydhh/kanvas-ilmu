# KNOT

A spatial 2D knowledge-graph learning workspace (formerly Kanvas Ilmu). Syllabus topics become nodes on
an explorable canvas with game-inspired navigation: Apple-style kinetic camera,
fog of war, a radial inventory wheel, and nested material sub-canvases.

## Stack

- React + TypeScript
- Vite
- Custom DOM/SVG spatial viewport with a 60fps spring-damper camera loop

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
