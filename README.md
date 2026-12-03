# Zeta Connect

Multi-tenant WhatsApp automation SaaS (MERN): businesses get private workspaces to run a shared inbox, contacts/CRM, broadcasts, flow automations and an AI agent on their own WhatsApp Business number.

```
backend/    Express 5 + Mongoose 8 + TypeScript API   (own package.json, package-lock.json, node_modules)
frontend/   React 19 + Vite + Tailwind 4 dashboard   (own package.json, package-lock.json, node_modules)
scripts/    dev.mjs: starts both apps together
```

`backend/` and `frontend/` are independent npm projects. The root `package.json` has no dependencies, only helper scripts, so the root never gets a `node_modules` folder.

## Status

**Phase 1: Foundation** (done)

- Email/password auth: short-lived JWT access token (in memory) + httpOnly refresh cookie, rotated on every refresh, with stolen-token reuse detection
- Workspaces (tenants) with onboarding, settings and a workspace switcher
- Roles: owner, admin, manager, agent, analyst, enforced on the server (`backend/src/modules/roles.ts`)
- Team invitations by link, role changes, remove/leave, last-owner protection; audit log
- Super Admin panel: all tenants, stats, suspend/reactivate (suspended workspaces become read-only)
- **Tenant isolation guard**: a Mongoose plugin makes any query on tenant-owned data throw unless it filters by `workspaceId` (`backend/src/db/tenantPlugin.ts`)

**Phase 2: WhatsApp core** (done)

- Provider-independent `WhatsAppProvider` interface with a Meta Cloud API implementation and a **sandbox** provider for local development
- Connect a number (WABA ID + phone number ID + token, validated with Meta; token AES-256-GCM encrypted); health refresh; auto-pause on rejected tokens
- Webhook receiver: verify handshake, `X-Hub-Signature-256` check on the raw body, store-then-ack, async processing via BullMQ, replay-safe
- Message lifecycle `queued → submitted → sent → delivered → read | failed`, out-of-order receipts reconciled, idempotency keys, retry with backoff for transient/rate-limit errors
- 24-hour customer service window enforced for free-form text; templates allowed any time
- Templates: sync from WhatsApp, create with validation + live preview, review status via webhook

**Phase 3: CRM + Team Inbox** (done)

- Contacts: search, tag/stage filters, lifecycle pipeline, owner, consent (opted-out contacts can't be messaged), custom fields
- Tags (case-insensitive, coloured); CSV import with column mapping, skip / fill-empty / overwrite duplicate strategies and a per-row error report; CSV export (admins, audited, formula-injection safe)
- Team inbox: one thread per contact, open / pending / resolved (customer replies reopen), unread counts, priority, assignment (managers assign anyone; agents claim/release and auto-take a thread when they reply), internal notes, template replies when the 24h window is closed
- Visibility: owners/admins/managers see everything, analysts read-only, agents see unassigned + their own
- Realtime: Socket.io + Redis pub/sub change signals (ids only; clients refetch through the permission-checked API)

**Phase 4: Broadcast campaigns** (done)

- Saved segments (tags any/exclude, lifecycle stages, opt-in only) with live reachable counts
- Campaign editor: audience, approved template, per-variable mapping (contact field / custom field / static text, with fallback), send rate, quiet hours, send now or schedule in the workspace timezone
- Preview shows exactly who gets it and why others are skipped (opted out, no opt-in, missing variable), with rendered sample messages
- Launch snapshots recipients; a BullMQ dispatcher sends rate-limited batches with atomic claims + idempotency keys (re-runs never duplicate), pauses itself if the connection breaks or the template stops being approved
- Pause / resume / cancel; recipient-level report (sent, delivered, read, replied, failed, skipped) that always reconciles
- Customers can text STOP / START to opt out or back in

**Phase 5: Flow builder + automation engine** (done)

- Visual builder (React Flow): drag/click steps, connect labelled outputs, settings panel per step, live "contacts are here" markers, runs tab with step-by-step logs, test runs
- Triggers: keyword (exact/contains), any message (fallback), new contact, tag added
- Steps: send text, template (variable mapping), reply buttons (branch per button + no-reply timeout), CTA URL button, question (validated, saved to contact/custom field/flow variable), condition, wait/delay, update contact (tags, stage, fields), human handoff (pauses the bot until resolved), end/goal
- Draft vs immutable published versions; runs stay on the version they started with
- Publish validation: required config, reachability, one connection per output, loops without a wait, template/tag/assignee references, keyword conflicts between live flows
- Engine: persisted executions, BullMQ wake-ups with stale-token guard (delays survive restarts), per-execution locking, loop guards, exit on reply, deactivate ends runs, STOP never triggers flows

**Phase 6: WhatsApp Forms + AI Agent** (done)

- AI agent per workspace: tone, language, business context, instructions, handoff/fallback messages, escalation keywords, reply cap per conversation, model choice (Claude Opus / Sonnet / Haiku 5.5, default `claude-opus-5-5`), optional own Anthropic key (encrypted)
- Knowledge base: text, FAQ and URL sources (SSRF-guarded fetch), chunked and searched per workspace with MongoDB text search; answers cite their sources
- Auto-reply when no flow matches; hands off to the team (bot paused + internal note) when unsure, on escalation keywords or at the reply cap; customer and knowledge text is fenced against prompt injection
- Inbox "Suggest reply" drafts, AI-labelled bubbles, usage stats (answered / handed off / errors / tokens), test chat; `AI_PROVIDER=sandbox` for local dev without a key
- WhatsApp Forms (Meta Flows): field builder (text, email, phone, number, long text, dropdown, choice, date, opt-in) with Meta's limits, preview, versioned publish, send from the form page or a flow
- Submissions validated against the version that was sent, stored once per flow token, mapped onto contact fields, with a success reply
- Flow builder: new "Send form" (submitted / no reply) and "AI answer" (answered / handoff) steps, "Form submitted" trigger, `form_*` and `ai_answer` variables

**Phase 7: Integrations (REST API + webhooks)** (done)

- Developers page: scoped workspace API keys (`zc_live_…`, SHA-256 hashed, shown once, optional expiry, last-used tracking, 24h-overlap rolling, revoke)
- Public REST API at `/api/v1` (contract version `2026-10-01`): contacts (upsert by phone, tags by name, custom-field merge), messages (templates by name, status), templates, conversations, campaigns + reports, flows, forms + submissions, webhooks; cursor pagination, `Idempotency-Key` replay, per-key rate limit, `{ error: { code, message, request_id } }`
- Outgoing webhooks: 10 event types (messages, contacts, opt-outs, assignment, resolve, forms, campaigns, flows, AI handoff), HMAC-SHA256 `Zeta-Signature` with timestamp, secret rotation with 24h dual signing, durable BullMQ retries (8 attempts over ~11h) then dead-letter, auto-disable after repeated failures, pause/resume, test pings, manual resend, 30-day delivery log with personal data masked
- Flow builder: "Started by API" trigger (`POST /v1/flows/:id/runs` with variables) and an "HTTP request" step (placeholders, JSON-escaped bodies, response → `{{vars.*}}`, success/failed branches)
- SSRF guard on every customer URL (https only, public IPs, no redirects, timeouts, size caps); `ALLOW_PRIVATE_OUTBOUND_URLS=true` allows localhost in development only

**WhatsApp onboarding**

- Businesses connect with **"Connect WhatsApp with Facebook"** (Meta Embedded Signup: the server exchanges the 30-second code for the business token, subscribes our app to their WABA and registers the number with a two-step PIN) or **manually** with WABA ID + phone number ID + permanent token
- Embedded Signup needs `META_APP_ID` + `META_ES_CONFIG_ID` (Facebook Login for Business configuration); it works for your own Meta business in development mode and for other businesses after Tech Provider approval

**Phase 8: Billing, quotas & analytics** (done)

- Plan catalog (Free trial, Starter, Growth, Pro; prices in paise, editable by platform admins) with limits (contacts, seats, messages and AI replies per billing period, live flows, forms, API rate) and feature flags
- Subscriptions per workspace: `trialing → active → past_due (grace) → suspended`, `cancelled` (at period end), `expired` (trial over); 14-day trial created automatically
- Razorpay Subscriptions: hosted checkout, signed webhooks (`/api/webhooks/razorpay`, deduped by event id), plan switch only after payment, failed renewals with grace days, invoice history; `BILLING_PROVIDER=sandbox` simulates checkout for development
- Server-side enforcement everywhere: sends (inbox, API, flows, AI, broadcasts) count against the message allowance atomically; broadcasts pause at the limit; seats, contacts, flows, forms, AI and API gated by plan. Lapsed plans are read-only for messaging (data and export stay available), automations stop, running broadcasts pause
- Durable hourly billing job (BullMQ job scheduler): trial/grace/period transitions and reminder emails (each sent once)
- Billing & usage page with quota bars and counting rules, app-wide banner for trials ending, failed payments and lapsed plans
- Analytics page (7/30/90 days, workspace timezone): sends, delivery/read/failure rates, daily chart, inbox first-response and resolution times, agent workload, broadcasts, flow runs with drop-off steps, AI resolution rate
- Message pricing report (Insights): incoming/outgoing counts and billable outgoing by Meta pricing type and category, from the `pricing` object on status webhooks (stored raw on each message); estimated INR cost from the Super Admin rate card (per recipient country + category, dated, plus an optional per-business fee %); daily/weekly/monthly chart, CSV export. Finished days are summed into `MessageDailyRollup` (hourly job + on demand) and recounted when late pricing arrives
- Sequences (Automation): per-contact drip series of approved templates. One trigger (manual/API, tag, lifecycle stage, list, new contact, field change, date field, inactive), entry filter, message / wait / wait-until-date / action / branch steps, goal and stop conditions, sending rules (quiet hours, days, daily cap, delivered-only, 131049 retry). Due-time scheduler (`sequences.tick` every 30 s leases due enrollments; exact delayed jobs for near runs), immutable published versions pinned per enrollment, test mode (20 s waits), STOP exits everything, public API under `/api/v1/sequences` (scope `sequences:run`). Contact changes reach it through internal domain events (`modules/events`): document saves emit them automatically, bulk writes use `contacts/contactEvents.ts`
- Facebook Ads (Automation > Facebook Leads > Ads): Meta OAuth (Facebook Login for Business config or scopes), long-lived token encrypted, pick/change ad account, verify, disconnect. Sync job pulls campaigns, ad sets, ads, creatives, custom audiences and pixels with paging into `FbEntity` (missing = deleted), backs off above 80% Meta usage, auto-syncs every 6 h, logs every call (`FbApiLog`, last 500 in the UI). List pages with search/status/row actions; create campaign, ad set (location/interest search), creative (image/video upload, website or Click-to-WhatsApp), ad, custom audience from contacts (SHA-256 hashed) or lookalike, pixel. `ADS_PROVIDER=sandbox` fakes an ad account for development and tests
- Lead Ads + AI follow-up (Automation > Facebook Leads > Lead forms): list the login's Pages and subscribe them (`POST /{page_id}/subscribed_apps`, field `leadgen`; page tokens encrypted in `FbPage`). Meta posts leads to `POST /api/webhooks/meta/leadgen` (signature checked against `META_APP_SECRET`, `GET` handshake uses `META_WEBHOOK_VERIFY_TOKEN`); the webhook only stores the lead and queues `fbleads.process`. The job reads `/{leadgen_id}`, runs the AI step (name, E.164 phone with +91 default, language, spam, 0-100 score, WhatsApp draft in the lead's language; one AI credit per lead, rule-based clean-up only when none are left), creates/updates the contact with tags `fb-lead` + the form name (these can start a Sequence), then per form: **Auto-send** the chosen approved template, **Draft only** (chat marked Waiting in the Team Inbox with the AI draft as a note) or **Contact only**. Leads page (filters, Send WhatsApp: template, or the draft as text inside the 24 h window) and an inbox banner to review and send. "Send test lead" uses Meta's `/{form_id}/test_leads`. Meta app setup: Webhooks → Page → callback `{PUBLIC_API_URL}/api/webhooks/meta/leadgen`, subscribe the `leadgen` field; App Review for `leads_retrieval`, `pages_manage_metadata`, `pages_read_engagement`, `pages_show_list`
- Insights (Facebook Ads > Insights): reach, impressions, spend, clicks, CTR, CPC, leads and cost per lead for a date range, live from `/act_{id}/insights` (totals, a daily chart, and a table by campaign, ad set or ad)
- Super Admin: plan editor, per-tenant plan/status overrides (audited), MRR estimate, operations view (queues, failures, backlogs, trials ending, overdue payments)

**Date reminders (Automation → Date reminders)**

- 11 event types (birthdays, anniversaries, payments, EMI/SIP, appointments, offers, document expiry, contracts, healthcare, employees, custom), each with its own fields, repeat options, timing and message (`backend/src/modules/reminders/categories.ts`)
- CSV/Excel import with column matching and a dry-run check; records can be paused, resumed, marked paid/renewed, edited and deleted
- A `reminders.tick` job (every 30s) logs each due reminder once (`event + person + rule` is unique, so nothing is ever sent twice) and sends it as an approved template; late, opted-out and paused cases are skipped with a reason; fixable problems (template in review, WhatsApp disconnected, plan limit) are retried
- Optional one-time unlock: price, discount, wording and scope are set in Super Admin → Platform settings; payments use Razorpay Orders. Subscribe the Razorpay webhook to `order.paid` as well

**Template status sync**

- Statuses come only from Meta: webhooks (`message_template_status_update`, `template_category_update`, `message_template_components_update`), a background check (every 2 min while something is in review, hourly otherwise) and the Sync button
- Failures are stored and shown on the Templates page; "Check setup" names the exact missing piece (server secrets, account subscription or webhook field). Needs a token with `whatsapp_business_management`

Not yet: email verification, password reset, a real email provider, media messages, routing rules/SLA alerts, GST tax invoices (PDF), multi-screen forms / Flow endpoints, native Google Sheets/Shopify/Zoho adapters (use webhooks + API via Zapier/Make for now), and Phase 9 (catalog, payments, OTP, Click-to-WhatsApp ads, Instagram).

## Getting started

Requirements: Node 20+, MongoDB (Atlas free tier, a local install, or `docker compose up -d`) and Redis (for BullMQ).

```bash
npm run install:all                    # = npm install in backend/ and in frontend/
cp backend/.env.example backend/.env   # set MONGODB_URI, JWT_ACCESS_SECRET, ENCRYPTION_KEY
npm run dev                            # API on :4000 (with queue workers), web app on http://localhost:5173
```

Each app can also be run on its own: `cd backend && npm run dev`, `cd frontend && npm run dev`.

Set `WHATSAPP_PROVIDER=sandbox` to try everything without a Meta account (fake numbers, simulated receipts and template approval). With `meta`, configure the webhook in your Meta app using `PUBLIC_API_URL/api/webhooks/whatsapp`, `META_WEBHOOK_VERIFY_TOKEN` and `META_APP_SECRET` (use an ngrok/cloudflared tunnel locally).

In production run the worker separately: `RUN_WORKERS=false` on the API and `npm --prefix backend run start:worker`.

Make yourself Super Admin (sign up first):

```bash
npm --prefix backend run make-admin -- you@example.com
```

## Scripts

| Command (from the repo root) | What it does |
|---|---|
| `npm run install:all` | Installs backend and frontend dependencies (each in its own folder) |
| `npm run dev` | API (tsx watch) + web app (Vite) together |
| `npm test` | Backend tests (Vitest + Supertest + in-memory MongoDB) |
| `npm run typecheck` | TypeScript checks for both apps (run before pushing: production builds skip them) |
| `npm run build` | Production builds without type-checking (`backend/dist` via esbuild, `frontend/dist` via Vite) |

## Multi-tenancy rules

- Every tenant-owned schema declares `workspaceId: workspaceIdField` and uses `schema.plugin(tenantScoped)`.
- Workspace routes live under `/api/workspaces/:workspaceId/...`. `loadWorkspace` resolves the workspace **through the user's membership** (non-members get 404), and `requirePermission(...)` checks the role.
- Deliberate cross-tenant reads must opt out explicitly with `.setOptions({ skipTenantScope: true })`.
- API errors always look like `{ "error": { "code", "message", "details?", "request_id" } }`.
