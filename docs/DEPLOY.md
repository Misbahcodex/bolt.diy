# ORIX Studio — Cloudflare Workers & Supabase Deployment Guide

This guide covers deploying ORIX Studio to **Cloudflare Workers** backed by **Supabase Postgres & Auth**.

> **Plan Requirement — Cloudflare Workers Paid:**
> Long-running streaming AI responses (`/api/chat`, `/api/llmcall`, `/api/enhancer`, and multi-step tool continuations) and the SSR bundle size require the **Workers Paid** plan (up to 10 MiB compressed Worker upload limit vs. 3 MiB Free, plus higher CPU time budgets for SSE streaming).

---

## 1. Environment Variables & Secrets

### 1.1 Runtime Secrets (`wrangler secret put`)
Set sensitive server-only credentials as encrypted Cloudflare Worker secrets (never put these in `wrangler.jsonc` or `VITE_*` variables):

```powershell
# Required — Supabase platform connection & privileged RPCs (billing, chat_turns, rate limits, maintenance)
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_ANON_KEY

# Required — Managed AI Gateway primary provider
npx wrangler secret put DEEPSEEK_API_KEY

# Optional — GitHub starter template zip download rate-limit elevation (never returned to clients)
npx wrangler secret put GITHUB_TOKEN

# Optional — Server-side user bug report submission
npx wrangler secret put GITHUB_BUG_REPORT_TOKEN

# Optional — Fallback managed provider (only if ORIX_AI_PROVIDER_ORDER includes qwen)
npx wrangler secret put QWEN_API_KEY
```

### 1.2 Plain Configuration Variables
Set non-secret configuration in `wrangler.jsonc` (`"vars"`) or the Cloudflare Dashboard (**Workers & Pages -> orix-studio -> Settings -> Variables and Secrets**), and set client-bundled `VITE_*` variables in your build environment before running `npm run build`:

| Variable | Where to set | Required | Purpose |
| :--- | :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | Build env (CI / `.env.production` untracked) | Yes | Public Supabase project URL for browser client & SSR fallback |
| `VITE_SUPABASE_ANON_KEY` | Build env (CI / `.env.production` untracked) | Yes | Public Supabase anonymous key (RLS-protected) |
| `VITE_PUBLIC_APP_URL` | Worker `vars` + Build env | Yes | Canonical production origin (`https://your-domain.com`) for CORS/CSRF origin checks |
| `ORIX_AI_MODE` | Worker `vars` | Recommended (`managed`) | Defaults to `managed`; keep `managed` in production |
| `VITE_ORIX_AI_MODE` | Build env | Recommended (`managed`) | Keeps client UI in managed mode (hides BYOK/user-MCP UI) |
| `ORIX_RATE_LIMIT_BACKEND` | Worker `vars` | Optional (`postgres`) | Uses Postgres `consume_rate_limit` automatically when `SUPABASE_SERVICE_ROLE_KEY` is configured |
| `ORIX_FREE_RPM` / `ORIX_FREE_RPH` | Worker `vars` | Optional (`3` / `15`) | Override Free plan per-minute / per-hour limits |
| `ORIX_PRO_RPM` / `ORIX_PRO_RPH` | Worker `vars` | Optional (`10` / `120`) | Override Pro plan per-minute / per-hour limits |
| `BUG_REPORT_REPO` | Worker `vars` | Optional (`owner/repo`) | Target repository when `GITHUB_BUG_REPORT_TOKEN` is enabled |

---

## 2. Database Backup & Migration Order (Hosted Supabase)

### 2.1 Take a Backup First
Before applying any migration to the hosted project, confirm your link and dump the current schema/data:

```powershell
npx supabase migration list
npx supabase db dump --linked -f supabase-pre-deploy-backup.sql
```

### 2.2 All Migrations in Chronological Order (Oldest First)
All migrations in `supabase/migrations/` in exact application order:

1. `supabase/migrations/20261124000001_core_schema.sql` — Profiles, credit accounts/transactions/reservations, audit logs, conversations
2. `supabase/migrations/20261124000002_credit_lifecycle.sql` — Atomic credit reservation/settlement/cancellation RPCs & signup trigger
3. `supabase/migrations/20261202000001_storage_user_projects.sql` — Cloud project storage bucket & RLS policies
4. `supabase/migrations/20261203000001_fix_credit_rpc_jwt_claims.sql` — Service-role JWT claim verification fix
5. `supabase/migrations/20261208000001_backfill_and_ensure_user_account.sql` — `ensure_user_account_and_credits` & welcome bonus backfill
6. `supabase/migrations/20261208000002_chat_turns.sql` — Server-tracked `chat_turns` table & atomic continuation RPCs
7. `supabase/migrations/20261209000001_cache_token_metrics.sql` — Prompt cache hit/miss token accounting columns & RPC update
8. `supabase/migrations/20261209000002_billing_settlement_and_stuck_reservations.sql` — 20-minute TTL, `refund_reason`, and `_sweep_expired_credit_reservations_locked`
9. `supabase/migrations/20261209000003_audit_client_conversation_id.sql` — Nullable text `client_conversation_id` on `api_audit_logs`
10. `supabase/migrations/20261210000001_postgres_rate_limiter.sql` — Unlogged `rate_limit_counters` table & atomic `consume_rate_limit` RPC
11. `supabase/migrations/20261210000002_sweep_all_maintenance.sql` — Global `sweep_all_maintenance` RPC for scheduled cron cleanup

### 2.3 Dry-Run, Push, and Verify
```powershell
npx supabase db push --remote --dry-run
# Review the pending migration list carefully, then apply:
npx supabase db push --remote
npx supabase migration list
```

---

## 3. Supabase Authentication Settings Checklist

In **Supabase Dashboard -> Authentication**:
1. **URL Configuration -> Site URL:** Set to `https://your-domain.com`.
2. **URL Configuration -> Redirect URLs:** Add `https://your-domain.com/auth/callback` (and preview URLs if used).
3. **Providers -> Email:** Ensure Email provider is enabled and **Confirm email** matches your onboarding policy (users cannot bypass confirmation on login).
4. **OAuth Providers (if `ORIX_AUTH_GOOGLE_ENABLED` / `ORIX_AUTH_GITHUB_ENABLED` are `true`):** Configure Client ID/Secret in Supabase and authorize `https://<project-ref>.supabase.co/auth/v1/callback`.

---

## 4. Scheduled Maintenance Cron (`*/15 * * * *`)

`wrangler.jsonc` configures a 15-minute cron trigger:

```jsonc
"triggers": {
  "crons": ["*/15 * * * *"]
}
```

Every 15 minutes, the Worker's `scheduled` handler in `workers/app.ts` invokes `public.sweep_all_maintenance()` with `SUPABASE_SERVICE_ROLE_KEY`, which:
- Expires pending `credit_reservations` past `expires_at + 60s` grace across up to 500 accounts per run using advisory + `SKIP LOCKED` protection.
- Deletes `rate_limit_counters` older than 2 hours.
- Deletes `chat_turns` older than 30 days.

Monitor cron executions with:

```powershell
npx wrangler tail --format pretty
```

---

## 5. Build, Dry-Run, Local Smoke, and Deploy

```powershell
# 1. Build client + Worker server bundle
npm run build

# 2. Verify Worker bundle & bindings without deploying
npx wrangler deploy --dry-run --outdir dist-check

# 3. Optional local Worker runtime smoke test (requires .dev.vars or Cloudflare bindings)
npx wrangler dev
# In a second terminal:
#   curl.exe -i http://127.0.0.1:8787/api/health
#   curl.exe -i -X POST http://127.0.0.1:8787/api/chat -H "Content-Type: application/json" -d "{}"

# 4. Production deploy
npx wrangler deploy
```

---

## 6. Post-Deploy Smoke-Test Checklist

- [ ] `GET https://your-domain.com/api/health` returns `200` JSON (`{ "status": "healthy" }`).
- [ ] Unauthenticated `POST https://your-domain.com/api/chat` returns `401` JSON (`AUTH_REQUIRED`), never `500` or `503`.
- [ ] Unauthenticated `POST https://your-domain.com/auth/logout` returns `403` when `Origin` mismatches and never reads forged `X-Forwarded-For` headers.
- [ ] Signing up / signing in at `/auth/login` redirects to `/studio` and loads authenticated session + credits.
- [ ] Sending a `/studio` prompt streams a build, updates `chat_turns` + `rate_limit_counters`, and settles credits once per turn.
- [ ] Triggering or waiting for the `*/15 * * * *` cron shows `[scheduled.maintenance] sweep_all_maintenance completed` with zero errors in `npx wrangler tail`.

---

## Testing

- `npm test` — Runs the default `node` and `dom` Vitest suites (`vitest --run --project node --project dom`).
- `npm run test:db` — Runs database integration tests (`vitest run tests/db`); requires Docker with local Supabase running (`npx supabase start`).
- `npm run test:perf` — Runs performance tests (`vitest --run tests/performance`), separated from `npm test` so frame-timing budgets are not skewed by parallel test execution.
