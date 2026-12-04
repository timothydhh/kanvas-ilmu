# Deploying the API server (staging)

B0.9: the API server runs on [Fly.io](https://fly.io) as **staging**. Every push to `main` deploys it, and `GET /health` reports the commit it runs.

| Piece | Where |
| --- | --- |
| Image | `server/Dockerfile`, built from the **repo root** (the server imports `src/shared/`). Bundles the server with esbuild; the runtime stage is Node 22 Alpine plus one JS file |
| Build context filter | `.dockerignore` (allow-list: `server/` and `src/shared/` only) |
| Fly config | `fly.toml` at the repo root: app name, region `sin`, port 8080, health check on `/health` |
| Auto-deploy | `.github/workflows/deploy-staging.yml`: on push to `main` runs `flyctl deploy --build-arg GIT_SHA=<sha>`, then waits until `/health` reports that sha. Skips with a notice if `FLY_API_TOKEN` isn't set |
| Commit on `/health` | `GIT_SHA` is baked into the image as an env var; `/health` returns it as `version` |

```bash
curl https://kanvas-ilmu-staging.fly.dev/health
# {"status":"ok","version":"<commit sha>","uptimeSeconds":42}
```

## One-time setup (a human does this)

Nothing here can be done from CI or by an agent: it needs accounts and secrets.

### 1. Supabase (staging project)

1. Create a Supabase project for staging, region **Southeast Asia (Singapore)** (same region as the Fly app).
2. Apply the migrations (`supabase/README.md` → "Applying to a real project"):
   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npx supabase db push
   ```
3. Storage → New bucket → `files`, **private**.
4. Authentication → URL configuration: add the staging web app's URL to the redirect allow-list (for magic links and Google sign-in).
5. Note these values (Project Settings):
   - **API**: project URL (`https://<project-ref>.supabase.co`) and the `service_role` key.
   - **Database → Connection string**: the URI. The direct connection (`db.<project-ref>.supabase.co:5432`) is IPv6, which Fly supports; the session pooler URI also works.

### 2. Fly app

Install flyctl (`brew install flyctl`), then from the **repo root**:

```bash
fly auth login
# Creates the app from the existing fly.toml without deploying. Keep the config when asked.
# If "kanvas-ilmu-staging" is taken, pick another name and commit the changed `app = ...` line.
fly launch --no-deploy --copy-config --name kanvas-ilmu-staging --region sin
```

### 3. Secrets on Fly

Set them in one command (one release instead of several). Quote values; never paste them into git, issues, or PRs.

```bash
fly secrets set --stage \
  SUPABASE_URL="https://<project-ref>.supabase.co" \
  SUPABASE_SERVICE_ROLE_KEY="<service_role key>" \
  DATABASE_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres" \
  CORS_ORIGINS="https://<staging web app origin>,http://localhost:5173" \
  APP_ORIGIN="https://<staging web app origin>" \
  ANTHROPIC_API_KEY="<platform Anthropic key>"
```

`--stage` stores them without restarting; the first deploy picks them up. Check names (not values) with `fly secrets list`.

Every variable the server reads (`server/src/config.ts`, `server/src/ai/gateway.ts`):

| Variable | Needed on staging | Secret | What |
| --- | --- | --- | --- |
| `SUPABASE_URL` | **Yes** (the server refuses to start in production without it) | no, but set with the others | Supabase project URL; sign-in tokens are verified against its JWKS |
| `SUPABASE_SERVICE_ROLE_KEY` | **Yes** (file uploads) | **yes** | Bypasses RLS. Used only for Storage |
| `DATABASE_URL` | **Yes** (without it board/project routes answer 503) | **yes** | Postgres connection string |
| `CORS_ORIGINS` | **Yes** | no | Comma-separated browser origins allowed to call the API |
| `APP_ORIGIN` | **Yes** | no | Web app origin; invite links are built on it |
| `ANTHROPIC_API_KEY` | When AI routes are on | **yes** | Platform model key. Users' own keys (BYOK) override it |
| `PROVIDER_KEY_SECRET` | After PR #98 merges, to enable BYOK | **yes** | 32 bytes, base64: `openssl rand -base64 32`. Encrypts users' provider keys at rest. **Don't lose or rotate casually**: stored keys become unreadable |
| `AI_QUOTA_MONTHLY_JOBS`, `AI_QUOTA_MONTHLY_COST_USD` | Optional, after PR #99 merges | no | Free monthly AI allowance per user. Unset = no limit |
| `AI_MODEL`, `AI_MODEL_<KIND>`, `AI_EFFORT` | Optional | no | Model choice (`provider:model`) and effort. Defaults in `server/src/ai/gateway.ts` |
| `SUPABASE_JWT_SECRET` | Only for a legacy Supabase project that signs with HS256 | **yes** | New projects use signing keys; leave unset |
| `NODE_ENV`, `PORT`, `STORAGE_BUCKET` | Set in `fly.toml` `[env]` | no | `production`, `8080`, `files` |
| `MAX_BODY_BYTES`, `MAX_FILE_BYTES` | Optional | no | Defaults 5 MB and 50 MB |
| `GIT_SHA` | Set by the deploy (build arg) | no | Reported by `/health`. Don't set it as a secret: a secret would override the baked-in value |

### 4. GitHub: let `main` deploy

```bash
# A deploy token scoped to this one app (not your personal token). Expires in 1 year by default.
fly tokens create deploy -a kanvas-ilmu-staging
gh secret set FLY_API_TOKEN --repo <owner>/knot   # paste the whole "FlyV1 ..." value when prompted
```

### 5. First deploy and check

Either run the workflow (`gh workflow run "Deploy staging"`) or deploy from your machine at the repo root:

```bash
fly deploy --remote-only --build-arg GIT_SHA=$(git rev-parse HEAD)
curl https://kanvas-ilmu-staging.fly.dev/health   # "version" = that sha
```

Then point the web app at it: `VITE_API_URL=https://kanvas-ilmu-staging.fly.dev` (see the real client, B1.1).

## Day to day

| Task | Command |
| --- | --- |
| See what's running | `fly status`, `curl https://kanvas-ilmu-staging.fly.dev/health` |
| Logs | `fly logs` |
| Roll back | `fly releases`, then `fly deploy --image <image of a previous release>` |
| Change a secret | `fly secrets set NAME=value` (restarts the machines) |
| New migration | `npx supabase db push` against staging **before** merging code that needs it (deploys don't run migrations) |
| Build the image locally | `docker build -f server/Dockerfile --build-arg GIT_SHA=$(git rev-parse HEAD) -t knot-server .` |
| Run it locally | `docker run --rm -p 8080:8080 -e SUPABASE_URL=https://<ref>.supabase.co knot-server` |

## Notes

- **Migrations are manual.** The deploy only ships code. Apply new files in `supabase/migrations/` to staging first.
- **Deploys don't wait for CI on `main`.** `main` only takes PRs with green CI, so the commit was already tested. A failed deploy leaves the previous release running (Fly health-checks the new machines before switching).
- **One machine stays up** (`min_machines_running = 1`) so background jobs keep running. Staging costs roughly the price of one `shared-cpu-1x` / 512 MB machine.
- **Production** will be a second Fly app (e.g. `fly.production.toml`) deployed on tags or manually. Not part of B0.9.

## Free demo hosting: Render (API) + Vercel (web)

For the hackathon demo we host for free instead of Fly:

1. **Render** (API): New → **Blueprint** → this repo. `render.yaml` creates `kanvas-ilmu-api` on the free plan in Singapore. Type the four secrets when asked: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL` (Session pooler), `ANTHROPIC_API_KEY`. Check `https://<service>.onrender.com/health`.
   - The free plan sleeps after ~15 min idle; the first request after that takes ~30 s, and queued jobs (thumbnails, file extraction) wait until it wakes. Open the site a minute before demoing.
   - `AI_MODEL` is Haiku 5.5 with low effort for maps, and `AI_QUOTA_MONTHLY_JOBS=30` caps what each user can spend on the platform key, since the link is public.
2. **Vercel** (web): Project → Settings → Environment Variables: `VITE_API=real`, `VITE_API_URL=https://<service>.onrender.com`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (the publishable key). Redeploy. `vercel.json` sends every path to `index.html`, so refreshing on `/projects/...` works.
3. **Supabase** → Authentication → URL Configuration: Site URL `https://kanvas-ilmu-main.vercel.app`, and add `https://kanvas-ilmu-main.vercel.app/**` to Redirect URLs.

**Names.** The GitHub repository is now `knot`, but the deployed resources keep their original names: the Fly app `kanvas-ilmu-staging`, the Render service `kanvas-ilmu-api`, and the Vercel project `kanvas-ilmu-main`. Renaming those is a dashboard action (and changes their URLs), so these docs keep the live names. The local Docker tag and package names use `knot`.
