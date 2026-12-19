# Job Search Command Center

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

An open-source **TypeScript + React** app for managing your job search pipeline — track applications, communications, pipeline stages, and daily follow-up actions. Phase 1 adds **SQLite persistence** via a lightweight Express API (Drizzle ORM), with optional browser-only demo mode.

Live at [jobsearch.terapak.com](https://jobsearch.terapak.com/login), built by [Terapak Solutions](https://terapak.com/).

## Features

- **Application tracking** — company, role, URL, location/remote/hybrid, salary range, date applied, status, notes, interview dates
- **Pipeline dashboard** — kanban-style board with stages: Saved, Applied, Recruiter screen, Interviewing, Final round, Offer, Rejected, Ghosted/archived
- **Communication tracker** — recruiter/contact name, email, LinkedIn, last contact date, message notes, next action (linked to applications)
- **Follow-up reminders** (client-side rules):
  - Applied 7+ days with no contact → follow up
  - Recruiter screen, no reply in 3 business days → ping
  - Interview within 3 days → prep reminder
  - Stale saved/applied roles → review/archive
- **Daily action view** — "What should I do today?" with due reminders, upcoming interviews, and contact next actions
- **AI Daily Executive Brief** — personalized daily pipeline summary with AI recommendations, recruiter email activity, follow-ups, and historical briefings (API mode)
- **Inbound email viewer** — browse Postmark inbound recruiter emails, AI classification, suggested actions, filter, and mark as reviewed (API mode)
- **Intelligent pipeline automation** — match emails to applications, auto-create applications/contacts, pipeline status updates, draft replies, audit history, and pending approvals (API mode)
- **Settings** — export/import JSON backup, clear data, persistence mode info
- **SQLite backend** — applications, contacts, communications, follow-up tasks, interviews, documents (REST CRUD)
- **AI assist** — daily executive brief implemented; fit score, resume tailoring, etc. still deferred

## Tech stack

- [React 18](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/)
- [Vite](https://vitejs.dev/) for dev/build
- [Tailwind CSS](https://tailwindcss.com/) for styling
- [Zustand](https://github.com/pmndrs/zustand) for client state
- [Express](https://expressjs.com/) + [Drizzle ORM](https://orm.drizzle.team/) + [better-sqlite3](https://github.com/WiseLibs/better-sqlite3)
- [React Router](https://reactrouter.com/) for navigation

## Getting started

### Prerequisites

- Node.js 20+
- [pnpm](https://pnpm.io/) (recommended)

### Install

```bash
git clone <your-repo-url>
cd job-search-command-center
pnpm install
```

### Run locally (API + frontend)

Create a `.env` file in the project root (see [Authentication](#authentication) below), then start both the SQLite API server and Vite dev server:

```bash
pnpm dev:all
```

- Frontend: [http://localhost:5173/](http://localhost:5173/)
- API: [http://localhost:3001/api/health](http://localhost:3001/api/health)
- SQLite file: `./data/jobsearch.sqlite` (created automatically on first request)

Or run separately:

```bash
pnpm dev:server   # API on :3001
pnpm dev          # Vite on :5173 (proxies /api → :3001)
```

### Database migrations

Migrations run automatically when the server starts. To regenerate schema migrations after changing `server/db/schema.ts`:

```bash
pnpm db:generate
pnpm db:push      # optional: push schema directly in dev
```

### Demo mode (localStorage only)

No backend required — useful for quick demos or offline use:

```bash
# .env
VITE_PERSISTENCE_MODE=demo
pnpm dev
```

Data is stored under the localStorage key `job-search-command-center`.

### Other commands

```bash
pnpm typecheck   # Frontend + server TypeScript
pnpm build       # Production frontend build
pnpm start       # Production server (serves dist/ + API)
pnpm lint        # ESLint
pnpm test        # Jest unit tests
```

With the safe-run wrapper:

```bash
scripts/safe-run.sh "pnpm typecheck"
scripts/safe-run.sh "pnpm lint"
scripts/safe-run.sh "pnpm test"
```

## Project structure

```
server/
  db/             # Drizzle schema, migrations, SQLite connection
  routes/         # CRUD route factories per entity
  lib/            # Shared server helpers
  index.ts        # Express entry (API + static SPA)
src/
  api/            # REST client + persistence mode helpers
  types/          # Domain types
  lib/            # dates, reminders logic, id helper
  store/          # useJobSearchStore (API or localStorage)
  components/     # Forms, pipeline board, modal, AI placeholder
  pages/          # Today, Pipeline, Applications, Contacts, Inbound Emails, Settings
```

## Persistence modes

| Mode | Env var | Storage |
|------|---------|---------|
| **API** (default) | `VITE_PERSISTENCE_MODE=api` | SQLite via Express REST API |
| **Demo** | `VITE_PERSISTENCE_MODE=demo` | Browser localStorage (Zustand persist) |

In API mode the frontend loads data on startup and syncs mutations optimistically. If the API is unreachable, a banner suggests switching to demo mode.

## Authentication

API mode requires **Google sign-in**. On first login a user row is created in SQLite; all applications, contacts, communications, follow-up tasks, interviews, and documents are scoped to that user.

### Required env vars (API mode)

```bash
# Server
GOOGLE_CLIENT_ID=your-google-oauth-client-id
GOOGLE_CLIENT_SECRET=your-google-oauth-client-secret
SESSION_SECRET=long-random-string-for-signing-session-cookies

# OAuth redirect (dev defaults shown)
APP_URL=http://localhost:3001
FRONTEND_URL=http://localhost:5173
CORS_ORIGIN=http://localhost:5173
```

Register this redirect URI in Google Cloud Console:

`http://localhost:3001/auth/google/callback`

In production (single server serving API + SPA), set `APP_URL` and `FRONTEND_URL` to your public origin (e.g. `https://your-app.fly.dev`).

### Auth endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /auth/google` | Redirect to Google OAuth |
| `GET /auth/google/callback` | OAuth callback; sets HttpOnly session cookie |
| `GET /auth/me` | Current signed-in user (401 if not authenticated) |
| `POST /auth/logout` | Clears session cookie |

All `/api/*` routes (except `GET /api/health`) require a valid session cookie.

### Migrating existing SQLite data

Migration `0001_auth_users` adds a `users` table and `user_id` columns to all entity tables. **Existing rows without a `user_id` are orphaned** and will not appear after sign-in. Export JSON from Settings before upgrading, then re-import after logging in, or delete `./data/jobsearch.sqlite` for a fresh start.

## Analytics (GA4)

Google Analytics 4 property `561541850`, Measurement ID `G-MP6LG6VRQC`.

**Where it lives**

- `src/lib/analytics.ts`: the loader, Consent Mode defaults, the route table, the sanitizers, and the page_view sender. It is the only code that calls `window.gtag`.
- `src/components/AnalyticsTracker.tsx`: mounted once in `src/App.tsx`, inside `BrowserRouter` and above `AuthGate`, so `/login`, `/privacy` and the donation pages are measured as well as the signed-in app.
- The tag is injected at runtime, not from `index.html`, so it can be skipped outside production.

**When it loads**: only when the hostname is exactly `jobsearch.terapak.com`, the bundle is a production `vite build` (`import.meta.env.PROD`), and demo mode is off. So it never loads on localhost, `*.fly.dev`, the Vite dev server, or a demo build. Demo mode is browser-only test data, not the product.

**What is sent**

- `config` uses `send_page_view: false`, with Google signals and ad personalization off. The tracker then sends one manual `page_view` per route change, including the initial load. Redirect-only routes (`/`, `/dashboard`, and `/login` when signed in) and the auth check are skipped, so a navigation that passes through a `<Navigate>` counts once, for the page you land on.
- `page_location` is `https://jobsearch.terapak.com` + the route pattern. Unknown path segments (ids, UUIDs, emails, names) become `:id`. The query keeps only `utm_*` and `gclid`, and drops any value containing `@`. The hash is dropped.
- `page_title` is a static per-route title from the route table, never `document.title`.
- `page_referrer` is the previous sanitized page. On the first load it is the sanitized `document.referrer`: same site → sanitized, other sites → origin only.
- The same sanitized context is applied with `gtag('set', …)` before each page_view, so automatic events (user_engagement, scroll) never use the raw URL.
- Nothing else is sent: no user id, no store data, no form values.
- **Adding a route**: add it to `ROUTES` in `src/lib/analytics.ts`, with a `:param` pattern if it has ids, so it gets a real title.

**Consent Mode v2**: two `consent default` calls, both before `js` and `config`. First, a region-specific default denies `ad_storage`, `ad_user_data`, `ad_personalization` and `analytics_storage` for the EEA, UK and Switzerland (`ANALYTICS_COOKIE_DENIED_REGIONS`); visitors there get no `_ga` cookies and send cookieless pings only. Then the global default keeps the three ad signals denied and grants `analytics_storage`, so everyone else gets first-party `_ga` cookies and is counted in Realtime and standard reports. Nothing updates consent later (there is no cookie banner). Google signals and ad personalisation stay off in `config`. Change the region list or the defaults only together with the privacy page.

**GA admin settings**: gtag.js has no in-code switch for these. In Admin → Data streams → (web stream) → Enhanced measurement, turn off:

- **Page views → Show advanced settings → "Page changes based on browser history events"**. The app sends its own page_views; leaving this on duplicates them and sends the raw URL.
- **Form interactions**
- **Site search**
- **Outbound clicks**: `link_url` can be a contact's or employer's URL.
- **File downloads**: `link_url`/`file_name` can name an employer or a person.

Scrolls and Video engagement can stay on.

**Verifying**

1. `pnpm test -- analytics`: sanitizers, the one-page_view-per-navigation rule, the host and build gate, and the no-form-values check.
2. Locally (`pnpm dev`, or a build served on localhost): DevTools → Network shows no `googletagmanager.com` or `google-analytics.com` requests, and `window.gtag` is `undefined`.
3. On https://jobsearch.terapak.com after deploy:
   - Network shows one `gtag/js?id=G-MP6LG6VRQC` request.
   - Each navigation sends one `collect?…en=page_view` request, whose `dl` is a sanitized URL (e.g. `/applications`, never an id or email) and whose `dt` is the static title.
   - `document.cookie` has `_ga` and `_ga_MP6LG6VRQC` (outside the EEA, UK and Switzerland).
4. GA4 → Admin → DebugView (with the Google Analytics Debugger extension) should show the page_view events with sanitized paths. Realtime should show users from outside the EEA, UK and Switzerland; visits from those regions are cookieless and may not appear until Google's modeling thresholds are met.

Also turn off Admin → Data collection → Google signals. Code already sets `allow_google_signals: false`; the admin switch is a second layer.

## REST API

Base path: `/api`

| Resource | Endpoints |
|----------|-----------|
| Health | `GET /api/health` |
| Applications | `GET/POST /api/applications`, `GET/PUT/DELETE /api/applications/:id` |
| Contacts | `GET/POST /api/contacts`, `GET/PUT/DELETE /api/contacts/:id` |
| Communications | `GET/POST /api/communications`, `GET/PUT/DELETE /api/communications/:id` |
| Follow-up tasks | `GET/POST /api/follow-up-tasks`, `GET/PUT/DELETE /api/follow-up-tasks/:id` |
| Interviews | `GET/POST /api/interviews`, `GET/PUT/DELETE /api/interviews/:id` |
| Documents | `GET/POST /api/documents`, `GET/PUT/DELETE /api/documents/:id` |
| Daily briefings | `GET /api/daily-briefings/latest`, `GET /api/daily-briefings`, `GET /api/daily-briefings/:id`, `POST /api/daily-briefings/generate` |
| Inbound emails | `GET /api/inbound-emails`, `GET /api/inbound-emails/:id`, `PATCH /api/inbound-emails/:id`, `POST /api/inbound-emails/:id/classify`, `POST /api/inbound-emails/classify-unprocessed` |
| Email automation | `GET /api/inbound-emails/:id/automation`, `POST /api/inbound-emails/:id/automation/*`, `GET /api/email-automation/dashboard`, `GET /api/email-automation/audit`, `GET /api/email-automation/pending-approvals` |

### Inbound emails (Postmark)

Postmark inbound webhooks store emails in SQLite (`POST /webhooks/postmark/inbound`). The webhook path persists the raw payload, returns **200 immediately**, and schedules **background processing** (classification + safe automation). Manual **Re-analyze** and **Retry failed processing** remain available in the UI.

The **Inbound Emails** page (`/inbound-emails`) lets authenticated users browse emails matched to their account — by their sign-in email address or sender addresses that match their contacts. New emails are classified automatically after ingest. Each email shows a processing state (**Processing…**, **Processed**, **Failed**, **Needs approval**), extracted fields (company, role, recruiter), an AI summary, and a suggested next action.

| Endpoint | Auth | Description |
|----------|------|-------------|
| `GET /api/inbound-emails` | Session | Paginated list (newest first). Query: `limit`, `offset`, `processed`, `sender`, `subject`, `fromDate`, `toDate` |
| `GET /api/inbound-emails/:id` | Session | Full detail including plain text, HTML body, and classification fields |
| `PATCH /api/inbound-emails/:id` | Session | Mark reviewed/processed: `{ "processed": true }` |
| `POST /api/inbound-emails/:id/classify` | Session | Run AI/rule-based classification only. Body: `{ "force": true }` to re-classify |
| `POST /api/inbound-emails/:id/reanalyze` | Session | Re-run full processing (classification + safe automation, duplicate-safe) |
| `POST /api/inbound-emails/:id/retry-processing` | Session | Retry failed automatic processing |
| `GET /api/inbound-emails/:id/audit` | Session | Audit log entries for this email |
| `POST /api/inbound-emails/classify-unprocessed` | Session | Classify up to `limit` (default 20, max 50) emails without `processed_at` |

List responses include classification summary fields (`classification`, `classificationConfidence`, `suggestedAction`, `requiresResponse`, `processedAt`) and processing fields (`processingStatus`, `processingError`, `lastProcessedAt`, `needsApproval`). Detail responses add full extraction (`companyName`, `positionTitle`, `recruiterName`, `actionDueAt`, `interviewDetected`, `interviewDatetime`, `aiSummary`) plus processing timestamps (`processingStartedAt`, `processingCompletedAt`, `processingAttempts`). Emails belonging to other users return `404`.

**Classification behavior:** When AI is configured (see `AI_PROVIDER` below), the app calls the selected model with structured JSON output. If the LLM is unavailable or fails, a deterministic keyword-based fallback classifies common patterns (e.g. “thank you for applying” → Application Confirmation). Classification failures mark the email `processingStatus: failed` but never block email ingestion.

**Automatic processing:** After persist, a background worker classifies the email, matches applications, applies **safe** automation rules, and queues **risky** actions for approval. Safe auto-actions include LinkedIn application confirmations, high-confidence rejections, application-confirmation timeline events, and recruiter outreach contact/suggestion handling. Risky actions (ambiguous matches, low confidence, offers, salary negotiation, interview scheduling, outbound email, protected pipeline statuses) go to the pending-approval queue with audit records.

Optional webhook auth env vars: `POSTMARK_WEBHOOK_USER`, `POSTMARK_WEBHOOK_PASSWORD`.

### Intelligent pipeline automation

After an inbound email is classified, the automation engine can match it to existing applications, create new applications/contacts, update pipeline status, and generate draft replies — with full audit history.

**Workflow:**

1. Email arrives via Postmark webhook and is processed automatically in the background
2. Fetch automation analysis (`GET /api/inbound-emails/:id/automation`) — returns application matches with confidence scores, suggested next actions, and pipeline update proposals
3. Execute one-click actions or run full automation (`POST /api/inbound-emails/:id/automation/run`), or use **Re-analyze** / **Retry failed processing** when needed

**Matching:** Applications are scored by sender email (contact match), company name, role title, and recruiter name. Confidence ≥ 70% with a clear top match is auto-selected; ambiguous matches require manual selection in the UI.

**Pipeline status mapping:**

| Email classification | Proposed status |
|---------------------|-----------------|
| Application Confirmation | `applied` |
| Recruiter Outreach | `recruiter_screen` |
| Interview Request / Scheduling | `interviewing` |
| Offer | `offer` |
| Rejection | `rejected` |

**Confidence thresholds:**

- Pipeline auto-update: ≥ 75% classification confidence (below this → pending approval)
- Match auto-select: ≥ 70% with ≥ 15% gap to second match

| Endpoint | Auth | Description |
|----------|------|-------------|
| `GET /api/inbound-emails/:id/automation` | Session | Match results, next actions, pipeline proposal |
| `POST /api/inbound-emails/:id/automation/create-application` | Session | Create application from email fields |
| `POST /api/inbound-emails/:id/automation/create-contact` | Session | Body: `{ "applicationId": "..." }` — create/merge contact + log communication |
| `POST /api/inbound-emails/:id/automation/update-pipeline` | Session | Body: `{ "applicationId": "...", "force": true }` — update status or queue approval |
| `POST /api/inbound-emails/:id/automation/draft-reply` | Session | Generate template reply draft |
| `POST /api/inbound-emails/:id/automation/run` | Session | Run create contact + pipeline update (and create application if no match) |
| `GET /api/email-automation/dashboard` | Session | Recent AI actions, pending approvals, attention applications |
| `GET /api/email-automation/audit?limit=20` | Session | Audit log of all AI-generated actions |
| `GET /api/email-automation/pending-approvals` | Session | Low-confidence pipeline updates awaiting approval |
| `POST /api/email-automation/pending-approvals/:id/approve` | Session | Approve pending pipeline update |
| `POST /api/email-automation/pending-approvals/:id/reject` | Session | Reject pending pipeline update |

The **Today** dashboard shows pending approvals and recent AI actions in API mode. The **Inbound Emails** detail view shows matches, confidence scores, suggested actions, and one-click automation buttons.

### Daily executive brief

Each authenticated user receives at most **one briefing per calendar day (UTC)**. Briefings aggregate pipeline stats, recruiter emails (communications + Postmark inbound), applications submitted, upcoming interviews, follow-ups, inactive applications, and rule-based + AI recommendations.

| Endpoint | Auth | Description |
|----------|------|-------------|
| `GET /api/daily-briefings/latest` | Session | Latest briefing for current user |
| `GET /api/daily-briefings?limit=30` | Session | Historical briefings (newest first) |
| `GET /api/daily-briefings/:id` | Session | Single briefing by ID (user-scoped) |
| `POST /api/daily-briefings/generate` | Session | Generate today's briefing (`{ "force": true }` to regenerate) |
| `POST /api/cron/daily-briefings` | `CRON_SECRET` | Batch-generate for all users (external cron) |

**Automated generation:** On server start, an hourly scheduler runs once per day after `DAILY_BRIEFING_HOUR` in the server's local time (default `6`; production runs in Pacific time, see `TZ` in `fly.toml`). Set `DAILY_BRIEFING_AUTO_SCHEDULE=false` to disable. For production, prefer an external cron hitting `POST /api/cron/daily-briefings` with `Authorization: Bearer $CRON_SECRET`.

**Optional env vars:**

```bash
# AI provider: openai (default when unset) or gemini
AI_PROVIDER=openai

# OpenAI (AI_PROVIDER=openai)
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o-mini          # optional
OPENAI_BASE_URL=https://api.openai.com/v1  # optional
LLM_MODEL_EXTRACT=...             # optional, OpenAI model for email extraction
LLM_MODEL_BRIEF=...               # optional, OpenAI model for the brief

# Gemini on Vertex AI (AI_PROVIDER=gemini)
GOOGLE_CLOUD_PROJECT=your-project-id
GOOGLE_APPLICATION_CREDENTIALS_JSON='{"type":"service_account",...}'  # service-account key JSON
VERTEX_LOCATION=global            # optional, default global (gemini-3.8-flash is not served on us-central1)
GEMINI_MODEL=gemini-3.8-flash     # optional
AI_DAILY_BUDGET_USD=1.00          # optional Gemini daily spend cap (Pacific day); unset/0/invalid = 1.00

# Chat on the daily brief (Gemini only)
CHAT_ALLOWED_EMAILS=you@example.com   # comma-separated; unset = nobody can chat
AI_CHAT_DAILY_BUDGET_USD=0.25     # optional chat-only daily cap, also counted in AI_DAILY_BUDGET_USD
CHAT_DAILY_TURNS_PER_USER=50      # optional questions per user per Pacific day

# Scheduling
DAILY_BRIEFING_AUTO_SCHEDULE=true  # set false to disable in-process scheduler
DAILY_BRIEFING_HOUR=6
CRON_SECRET=long-random-string     # for POST /api/cron/daily-briefings

# Optional email delivery via Postmark
DAILY_BRIEFING_EMAIL_ENABLED=true
POSTMARK_SERVER_TOKEN=...
POSTMARK_FROM_EMAIL=briefings@yourdomain.com
```

Without AI configured (`OPENAI_API_KEY` for OpenAI; `GOOGLE_CLOUD_PROJECT` plus valid `GOOGLE_APPLICATION_CREDENTIALS_JSON` for Gemini), briefings use a deterministic rule-based summary fallback. With Gemini, once a Pacific day's spend reaches `AI_DAILY_BUDGET_USD`, AI pauses until the next Pacific day: briefs are marked paused and email is classified by rules. The running total is kept in the `ai_spend_daily` table, so a restart does not reset it. A chat question about the job market also runs a Google Search: at most 3 a day per user, and searches stop at 45% of `AI_CHAT_DAILY_BUDGET_USD`, which allows up to 2 a day at the default. The Today page displays the latest briefing in API mode.

### Report a problem

Signed-in users can send a short problem report from the header (warning icon beside Help). Each report is saved to the `feedback` table first; then optional notifiers run and their result is recorded on the row (`slack_notified_at` / `slack_error`, `email_notified_at` / `email_error`). A notifier that is unset is skipped; one that fails never fails the user's request.

**Ships dark.** Unless `FEEDBACK_ENABLED` is exactly `true`, the header control is hidden (`GET /auth/config` returns `feedbackEnabled: false`) and `POST /api/feedback` answers 404.

| Endpoint | Auth | Description |
|----------|------|-------------|
| `POST /api/feedback` | Session | `{ "message": "...", "pageUrl": "..." }`; message 1–4000 chars after trimming, pageUrl ≤ 500, optional appVersion ≤ 100, other fields rejected. Identity comes from the session. 5 reports per user per hour (in-memory, single machine) → 429. |

```bash
FEEDBACK_ENABLED=true                                   # anything else keeps the feature off
FEEDBACK_SLACK_WEBHOOK_URL=https://hooks.slack.com/...  # optional: Slack incoming webhook
FEEDBACK_EMAIL_TO=feedback@example.com                  # optional: email each report here...
# ...using the same Postmark settings as the daily brief (both required for email):
POSTMARK_SERVER_TOKEN=...
POSTMARK_FROM_EMAIL=app@example.com
```

The Slack message is plain text with `&`, `<` and `>` escaped in all user-supplied text, so a report can't ping a channel or post a disguised link. The email is plain text with `Reply-To` set to the reporter. Setting the Postmark token for feedback does not turn on the daily brief email, which has its own `DAILY_BRIEFING_EMAIL_ENABLED` gate.

## SQLite on Fly.io (cost-conscious deployment)

This project uses **embedded SQLite** instead of a managed Postgres instance to keep hosting costs low for a single-user / small-team job search tool.

### Why SQLite on Fly?

- **No separate database bill** — one Fly machine + one persistent volume
- **Simple ops** — single file at `/data/jobsearch.sqlite`, WAL mode enabled
- **Enough for this workload** — low write volume, one app instance

### Trade-offs

- Single-machine writes (no horizontal scaling without replication)
- You manage backups (export JSON from Settings, or snapshot the volume)
- Not ideal for high-concurrency multi-tenant SaaS

### Deploy

```bash
# One-time: create persistent volume (1 GB is plenty)
fly volumes create jobsearch_data --region sjc --size 1

fly launch   # or fly deploy after configuring fly.toml
fly deploy
```

`fly.toml` mounts volume `jobsearch_data` at `/data`. Production DB path: `/data/jobsearch.sqlite`.

**Estimated cost:** shared-cpu-1x (~$2–5/mo) + 1 GB volume (~$0.15/mo) — far less than managed Postgres.

### Production env

```
NODE_ENV=production
DATABASE_PATH=/data/jobsearch.sqlite
PORT=8080
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
SESSION_SECRET=...
APP_URL=https://your-app.fly.dev
FRONTEND_URL=https://your-app.fly.dev
CORS_ORIGIN=https://your-app.fly.dev
```

Build locally, then `pnpm build && pnpm start` — the server serves the Vite build and API on one port.

## Data & privacy

- **API mode:** data lives in your SQLite file on the server/volume you control
- **Demo mode:** data stays in the browser only
- Use **Settings → Export backup** for portable JSON backups in either mode

## Roadmap (not yet implemented)

- UI for communications, follow-up tasks, interviews, documents entities
- AI fit scoring and resume/cover letter assistance (beyond daily brief)
- Drag-and-drop pipeline board
- Persistent reminder dismissals
- Updated E2E tests for new persistence layer

## License

MIT — see [LICENSE](LICENSE).
