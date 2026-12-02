# Contributing

## Branch model

- `main` — always deployable. No direct pushes; merge via PR.
- `feat/<short-name>` — new features.
- `fix/<short-name>` — bug fixes.
- `chore/<short-name>` — tooling, deps, docs.

## Workflow

1. Branch off the latest `main`:
   ```bash
   git switch main && git pull
   git switch -c feat/radial-wheel
   ```
2. Commit in small, logical chunks.
3. Push and open a PR:
   ```bash
   git push -u origin feat/radial-wheel
   gh pr create --fill
   ```
4. Request a review. Merge after approval + green CI.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(camera): add space-to-pan keybind
fix(wheel): center cursor on open
chore: bump vite to 5.4
```

## Before opening a PR

- `npm run lint` passes (type-check clean).
- `npm run build` succeeds.
- Describe the change and how you tested it in the PR body.

## Keeping in sync

Rebase your branch on `main` before merging to keep history linear:

```bash
git fetch origin
git rebase origin/main
```
