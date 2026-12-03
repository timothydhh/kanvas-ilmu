# Kanvas server (Track B)

Backend API for Kanvas Ilmu: auth, persistence, sharing, and the AI gateway.
Scope and roadmap: [`docs/work-split/PRD-track-b-backend-ai.md`](../docs/work-split/PRD-track-b-backend-ai.md).

Stack: Node 22 · [Hono](https://hono.dev) · [Zod](https://zod.dev) · TypeScript · Vitest.

## Run locally

```bash
cd server
npm install
cp .env.example .env   # optional; defaults work for local dev
npm run dev            # http://localhost:8787/health
```

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start with reload on change |
| `npm start` | Start once |
| `npm run build` | Bundle server + `src/shared` into `dist/index.js` (esbuild) for production |
| `npm run start:prod` | Run the bundle (what the Docker image runs) |
| `npm run lint` | Type-check |
| `npm test` | Unit tests |

## Deploy

Staging runs on Fly.io; every push to `main` deploys it. Image: `server/Dockerfile` (built from the repo root). Setup, secrets and commands: [`docs/deploy.md`](../docs/deploy.md).

## Layout

| Path | What |
| --- | --- |
| `src/index.ts` | Process entry: loads config, starts the HTTP server |
| `src/app.ts` | `createApp(config)`: middleware, routes, error handling. No `listen`, so tests call `app.request()` |
| `src/config.ts` | Environment variables, validated with Zod at startup |
| `src/errors.ts` | `HttpError` → the C-2 `ApiError` body (types imported from `src/shared/api.ts`) |
| `src/auth.ts` | Verifies Supabase access tokens; `requireUser` middleware sets `c.var.user` |
| `src/boards/` | `submitOps` (validation, idempotency, conflicts), `BoardRepo` (in-memory and Postgres), routes `GET /boards/:id` and `POST /boards/:id/ops` |
| `src/projects/` | Workspaces, folders, projects (B0.6): `service.ts` (SQL + role checks), `routes.ts` (Zod-validated HTTP) |
| `src/sharing/` | Members, email + link invites, roles, leave, accept, claim on sign-in (B0.7) |
| `src/files/` | Uploads (B1.3): `ObjectStorage` (Supabase Storage / memory), `POST /projects/:id/files`, `GET /files/:id` with 1-hour signed URLs |
| `src/queue/` | Background jobs on Postgres (B1.4): `enqueue`, `handle(kind, fn)`, retries with backoff, crash recovery, dedupe keys |
| `src/db/` | `Sql` interface + `pg` pool (`DATABASE_URL`); `testDb.ts` runs the migrations on PGlite for tests |

## Conventions

- Every error response is the C-2 `ApiError` (`src/shared/api.ts`): `{ kind: "api_error", code, message, retryable, batchErrors? }`. Throw `HttpError` in handlers. Malformed JSON and framework errors become 4xx; anything unexpected becomes `internal` (500) without leaking details and is logged with the request id.
- Request bodies are capped by `MAX_BODY_BYTES` (default 5 MB); file uploads by `MAX_FILE_BYTES` (default 50 MB).
- CORS only allows origins in `CORS_ORIGINS`.
- Routes that need a user use the `requireUser` middleware: `Authorization: Bearer <Supabase access token>`. Only `role: authenticated` tokens from our project pass; the anon and service_role keys are rejected. Without `SUPABASE_URL` these routes answer 401 (and production refuses to start).
- Shared logic (op validation, types) is imported from `../src/shared`, never copied.
- The server connects to Postgres as the owner (row-level security doesn't apply to it), so **every route checks the caller's role first** (`requireBoardRole`). Non-members get `not_found`, members below the needed role get `forbidden`.
