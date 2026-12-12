# Backlog

Items we have decided to do later, with enough detail to pick them up cold.

## Safe local testing of the real API

**Goal:** run real Quick Scans and Analyze Threat checks from `vercel dev` on a Mac without writing to the production database and without weakening production reCAPTCHA.

**Plan:** a separate Supabase dev project, a localhost-only reCAPTCHA v3 key in Vercel Development, and a dev-only hostname allowance in `api/_utils/recaptcha.js` that is ignored when `VERCEL_ENV=production`.

**Why it doesn't work today (as of 2026-12-12):**
- `api/_utils/recaptcha.js` only accepts tokens whose hostname is `phishscore.ai` or `www.phishscore.ai`. A token issued on `localhost` (or on a `*.vercel.app` preview) is refused with `hostname_mismatch` (403). The low-trust lane does not cover this, and Google's console settings alone cannot fix it.
- The `.env.local` created by the Vercel CLI points at the **production** Supabase project. Any local scan would write rows to `quick_scans`, `submissions` and `rate_limits`, which change the public stats and feed, and would make paid Anthropic and IPQS calls.

**Steps:**
1. **Supabase dev project.** Create a separate Supabase project and apply the migrations in `supabase/migrations/` to it. Put its URL, anon key and service key in Vercel's **Development** environment only (`REACT_APP_SUPABASE_URL`, `REACT_APP_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY`). Production and Preview keep the production project.
2. **reCAPTCHA dev key.** In the reCAPTCHA admin console, create a new **v3** key whose only domain is `localhost`. Put its site key and secret in Vercel's **Development** environment only (`REACT_APP_RECAPTCHA_SITE_KEY`, `RECAPTCHA_SECRET_KEY`). Do not add `localhost` to the production key.
3. **Dev-only hostname allowance.** In `api/_utils/recaptcha.js`, accept `localhost` as a hostname only when a local-only setting is on (for example `RECAPTCHA_ALLOW_LOCALHOST=1`), and always ignore that setting when `VERCEL_ENV=production`. Never set it in Vercel. Add tests:
   - localhost is accepted with the setting on;
   - it is refused with the setting off;
   - it is refused when `VERCEL_ENV=production`, even with the setting on;
   - `*.vercel.app` stays refused.
4. **Local run.**
   ```bash
   npm i -g vercel
   vercel link
   cp .env.local .env.local.before-pull   # env pull overwrites .env.local
   vercel env pull                        # Development environment
   vercel dev
   ```
   First confirm that `.env.local` points at the dev Supabase project, and check the project ref only, not any values.
5. **Checklist.** Run one real Quick Scan each for an email, a phone number and a bare domain (DOMAIN AGE should come back). Then hand a full message over to Analyze Threat: the sender should be filled in and "IPQS EMAIL n/100" should appear.
