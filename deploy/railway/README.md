# Railway deployment — prepare first, cut over later

This folder and the root `Dockerfile`, `.dockerignore`, and `env.railway.example`
are preparation only. They do not change the current production site, DNS, or
Aiven database.

## What the Dockerfile does

- uses Node.js 22 and `npm ci` from the committed lockfile;
- runs `npm run build`;
- starts the Next.js production server on `0.0.0.0` and Railway's `PORT`;
- does not set `SERVERLESS_MODE`, `VERCEL`, or `NETLIFY`, so the application's
  persistent background loops remain enabled.

Railway automatically detects a root `Dockerfile`. No Railway Postgres service
is needed: the application continues to use the existing Aiven `DATABASE_URL`.

## 1. Review and publish the preparation commit

The files must be committed and pushed to the branch that Railway will import.
Do not include real `.env` files, diagnostic dumps, or credentials. The working
tree may also contain unrelated application changes, so inspect it before staging.

```bash
git status --short
git add Dockerfile .dockerignore env.railway.example deploy/railway/README.md
git diff --cached --check
git diff --cached --stat
git commit -m "Prepare Railway deployment"
git fetch origin
git status --short --branch
git log --oneline --decorate -5
```

If other uncommitted application changes are intended for this deployment,
review and include them explicitly instead of using a blanket `git add -A`.

After the review, push only with explicit approval and only if the remote branch
is a fast-forward. If `git push` reports non-fast-forward divergence, stop and
reconcile the histories explicitly. Never use `git reset --hard` or `git push --force`
to make the preparation commit publishable.

## 2. Create the Railway service

1. Open [Railway Dashboard](https://railway.com/dashboard).
2. Create a project, then choose **Deploy from GitHub repo**.
3. Connect/authorize GitHub if asked and select `ramsey26111994-dev/prognoz-sport`.
4. Select the branch containing the preparation commit.
5. Leave the root directory empty (the repository root is the app root).
6. Railway should detect the root `Dockerfile` and start the first build.

## 3. Add environment variables

Open **your Railway service → Variables** and add values from
`env.railway.example`:

- `DATABASE_URL`: the existing Aiven PostgreSQL service URI, including
  `sslmode=require`. Do not paste it into chat or commit it.
- `NEXT_PUBLIC_SITE_URL`: initially the Railway-provided URL after it is generated;
  later replace it with the final custom domain if one is configured.
- `CRON_SECRET`: the same secret used by the GitHub Actions cron workflows.
- Optional provider keys: `ODDS_API_KEY`, `MOVIODDS_API_KEY`,
  `LIVETENNISAPI_KEY`, `ODDSPAPI_KEY`, `API_FOOTBALL_KEY`, `FOOTBALL_API_KEY`.

Do **not** set `SERVERLESS_MODE`, `VERCEL`, or `NETLIFY` for this service.

## 4. Generate and test the public URL

1. Open **Service settings → Networking**.
2. Choose **Generate Domain**.
3. Wait for the deployment to become healthy and open:
   - `/api/health` — expect HTTP 200 and `"db":"ok"` when Aiven is configured;
   - `/` — expect the site HTML;
   - `/stats` — expect the stats page.
4. Check Railway logs for database or external-source errors. Do not treat a
   healthy page without `db: ok` as a completed database migration.

## 5. Move scheduled jobs only after verification

The existing GitHub workflows contain hard-coded Vercel/Netlify URLs. After the
Railway URL is known and verified, update the relevant workflow URLs or introduce
a repository variable such as `SITE_URL`, then test one manual cron run before
switching the schedule. Keep the old production deployment as rollback until the
new service has run successfully for at least a week.

## 6. Cut over DNS only with explicit approval

Do not change the production domain or remove Vercel/Netlify during this
preparation step. A later cutover requires the Railway production URL, verified
`/api/health`, working cron, and a rollback plan.
