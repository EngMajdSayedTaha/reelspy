# ReelSpy — Business Logic Reference

> **The rulebook.** Every business rule the product enforces, with the exact
> numbers and the source file that owns each rule. When you need to know "what
> does plan X get", "why was this blocked", or "how is this ranked" — it's here.
>
> Audience: founder, support, ops, and AI agents. Engineers: pair this with
> [`product/01-technical-documentation.md`](./product/01-technical-documentation.md).
>
> Verified against code 2026-07-16 (master @ `5a617eb`). If code and this file
> disagree, the code wins — fix this file in the same PR.

---

## 1. Plans, pricing & entitlements

**Source of truth: the database, edited at Admin → Plans & pricing.** Plans,
prices, limits, trials and customer-facing copy live in `plans` / `plan_copy` /
`plan_prices` and are served by `lib/billing/catalog.ts`. The constants in
`lib/billing/entitlements.ts`, `lib/billing/plans.ts` and
`lib/billing/custom-pricing.ts` are the **fail-open fallback** — what the app
uses when the catalog can't be read, and what a fresh install seeds from. If you
need the live numbers, look in the admin console, not here.

**Two rules that cut opposite ways, and are the most misunderstood thing in
billing:**

- **Prices are grandfathered.** Changing a plan's price mints a new Stripe Price
  for new customers and touches nobody already subscribed. Moving them is a
  separate, explicit, audited action that applies at each subscriber's own next
  renewal after 30 days' notice — never immediately.
- **Limits are not.** Entitlements resolve live from the catalog, so lowering one
  reaches existing subscribers on their next page load. The admin console refuses
  a reduction once and names who it affects before applying it.

The fallback numbers this build ships with:

| | **Free** | **Creator** | **Pro** | **Studio** | **Custom** |
|---|---|---|---|---|---|
| Price (AED/mo, display) | 0 | 49 | 149 | 349 | formula (below) |
| Tracked accounts | 3 | 30 | 50 | 100 | 5–300 |
| AI scripts / month | 10 | 60 | 200 | Unlimited | 10–500 or Unlimited |
| Transcripts / month | 5 | 30 | 100 | Unlimited | per config |
| Auto-reply automations | 0 | 15 | 30 | 60 | 0–200 |
| Publish targets¹ | 0 | 1 | 4 | 4 | 0–10 |
| IG connections (multi-account) | 1 | 1 | 1 | **5** | per config |
| AI model | NVIDIA Llama (free path)² | Claude **Sonnet** | Claude **Opus** | Claude **Opus** | Sonnet or Opus (user picks) |

¹ `publish_targets` is advisory/display metadata today — the publisher gates on which accounts are actually connected, not on a hard count.
² Free tier routes to the NVIDIA free endpoint (`meta/llama-3.1-8b-instruct` default); the `haiku` entry in entitlements only names its Claude fallback path. Paid tiers require `ANTHROPIC_API_KEY`; model ids are env-overridable (`ANTHROPIC_MODEL_HAIKU/SONNET/OPUS`, defaults `claude-haiku-4-5` / `claude-sonnet-4-6` / `claude-opus-4-8`) — `lib/ai/provider.ts`.

**Custom plan ("build your own", B4)** — `lib/billing/custom-pricing.ts`:
- Linear pricing: base AED 9 + 0.4/account + 0.15/script + 0.6/automation + 6/publish-target; +AED 35 Opus premium; +AED 180 unlimited-scripts fee; ×1.08 "build-your-own" premium; floor AED 19. Calibrated to land near the fixed tiers at equivalent configs, so custom is never a strictly cheaper way to buy a fixed plan.
- The **server reprices** the clamped config at checkout — a client-sent price is never trusted. Slider bounds are clamped server-side too (`clampCustomConfig`).
- A custom subscriber's real limits live on their `subscriptions.custom_entitlements` row (written by the Stripe webhook). `ENTITLEMENTS.custom` (Creator-level) is only the fail-open gap-filler for the seconds between checkout and webhook. Resolution: `lib/billing/resolve.ts` → `resolveUserEntitlements()`.
- ⚠️ Deployment status: the `custom_plan` and `ig_connections` migrations were not yet applied in prod at last audit — see "Known production gaps" in [`README.md`](./README.md).

**Tier resolution** (`lib/ai/tier.ts` → `resolveUserTier`):
1. **Admin** (`profiles.is_admin`) → always top tier, regardless of billing.
2. Active Stripe subscription → its tier.
3. Otherwise → `AI_DEFAULT_TIER` env (production: `free`).
Lookup **fails open**: a missing table or DB blip degrades to the env default; it never blocks generation.

**Billing mechanics** (`app/api/stripe/webhook`, `app/api/billing/*`, `lib/billing/`):
- Stripe Checkout for purchase, Billing Portal for management (card / plan switch / cancel). The **signature-verified webhook is the sole writer** of the `subscriptions` table (owner-read RLS; no client writes) and the single place every billing side effect happens.
- No Stripe keys configured ⇒ billing page renders in preview mode and checkout/portal/webhook routes return 503. The app builds and runs with zero Stripe config.
- Setup runbook: [`billing-setup.md`](./billing-setup.md).

**Billing lifecycle — events → effects** (`app/api/stripe/webhook`, `lib/email/billing.ts`). The webhook is **idempotent**: each processed Stripe `event.id` is recorded in `billing_events` and redeliveries are skipped (recorded only after the handler succeeds, so a 500 is safely retried). Emails go through Resend (`lib/email/send.ts`) and are **fail-open** — unconfigured/broken email never fails the webhook.

| Stripe event | State effect | Email |
|---|---|---|
| `checkout.session.completed` / `customer.subscription.created` / `.updated` | upsert tier + status from the priced plan | — |
| `invoice.payment_succeeded` (first) | — | Welcome / plan active |
| `invoice.payment_succeeded` (renewal) | — | Payment receipt |
| `invoice.payment_failed` | (Stripe dunning retries) | Payment failed |
| `customer.subscription.deleted` | tier → free | Subscription cancelled |
| `charge.refunded` (partial) | none | Refund issued |
| `charge.refunded` (full) | cancels the sub → tier → free | Refund issued (+ cancellation) |
| `charge.dispute.created` | — | Founder alert (`BILLING_ALERT_EMAIL`) |

**Switch / cancel / refund policy:**
- **Switch plans** — decided from the real Stripe amounts, not the order of the cards (`decidePlanChangeMode`, `lib/billing/plan-change.ts`). A plan that costs **more** per month applies **immediately** with only the prorated difference invoiced; one that costs the **same or less** is **scheduled** for the end of the period already paid for, via a Stripe Subscription Schedule whose first phase reproduces that period verbatim. Only a first purchase goes through Checkout. Picking the plan you're already on means "keep it", clearing a scheduled change or a pending cancellation.
  - Across **billing periods**, amounts are compared on a monthly-equivalent basis by cross-multiplication. On a tie, lengthening the period (monthly → yearly) is an upgrade applied now; shortening it defers to the renewal.
  - Across **currencies**, the target is always priced in the currency the subscription is locked to — Stripe cannot change a subscription's currency.
- **Cancel / update card** — self-served in the Stripe Billing Portal. A cancel sets `cancel_at_period_end` (billing page shows "Cancels on …") and access continues until period end, then `subscription.deleted` drops the tier to free.
- **Returning from Checkout** — `/dashboard/billing?checkout=success` reconciles the subscription directly from Stripe before rendering, so the new plan is visible on that first load instead of waiting on the webhook. The webhook remains the durable source of truth and re-writes the same row idempotently.
- **Refunds** — admin-issued (**Admin → Billing → Refund**, `POST /api/admin/billing/subscriptions/[userId]/refund`, `lib/billing/refund.ts`) or via the Stripe dashboard; both behave identically. **Full refund cancels immediately → Free; partial refund leaves access intact.** All effects route through the `charge.refunded` webhook (one policy, one path); the admin action is audited (`admin_audit_log`, `action: billing.refund`).
- **Status → access** is defined once, by the allow-list `ACTIVE_STATUSES` in `lib/billing/subscription.ts`: `active`, `trialing`, `past_due` (dunning keeps access). Everything else — `canceled`, `unpaid`, `incomplete` (first payment never cleared), `incomplete_expired`, `paused` — grants nothing, and the webhook's writer derives "inactive" as the complement of that same set so a stored tier can never outrank what the read path honours.
- **Stale Stripe ids self-heal.** A cached `stripe_customer_id`/`stripe_subscription_id` that no longer exists (customer deleted in the dashboard, or a test↔live key switch) is detected and cleared instead of dead-ending checkout — see `usableCustomerId` (`lib/billing/sync.ts`) and §10 of `docs/billing-setup.md`.

**Where limits are enforced.** Every chokepoint resolves through
`resolveUserEntitlements` (`lib/billing/resolve.ts`), which is the only place
that knows about the catalog — the chokepoints themselves are unchanged:
| Limit | Enforced at |
|---|---|
| accounts | `app/dashboard/accounts/actions.ts` (add / bulk add) |
| scripts_mo | `app/api/generate-script/route.ts` via monthly RPC `consume_user_action_monthly` |
| transcripts_mo | transcript + reel-from-link routes via the same RPC |
| automations | `app/dashboard/automations/actions.ts` (create) |

---

## 2. Rate limits & quotas (all layers)

### 2a. Meta Graph budget — app-wide, shared by all users
`lib/instagram/rate-limit.ts`; state in Postgres, mutated by atomic RPCs. Meta limits Business Discovery per **app**, and the ceiling **scales with the userbase**: ~200 calls/hour per connected user, one shared pool. The budget below tracks that live ceiling instead of a flat constant, so headroom grows as you add users — it is **not** a fixed pool users fight over.

| Guard | Default | Env |
|---|---|---|
| App-wide hourly token bucket (**dynamic**, Move 2) | `clamp(200 × connected_users × 0.7, 160, 5000)`, recomputed each `refresh-snapshots` run and stored on `meta_api_limiter.hourly_budget`; `consume_meta_quota` reads it in the same locked SELECT (no extra round-trip) and derives refill from it; falls back to the floor when unset | `META_HOURLY_BUDGET` (floor), `META_CALLS_PER_USER`, `META_BUDGET_SAFETY_FACTOR`, `META_MAX_HOURLY_BUDGET` (cap) |
| Per-user hourly cap | 80 (background/cron worker exempt — capped at the full app budget) | `META_USER_HOURLY_BUDGET` |
| Circuit breaker | trips on 429 / usage ≥100% / explicit regain; cooldown 3600s when Meta gives no regain time | `META_THROTTLE_COOLDOWN_SECONDS` |
| Pre-emptive soft back-off | at ≥90% usage, 300s | `META_SAFE_USAGE_PCT`, `META_SOFT_COOLDOWN_SECONDS` |
| Shared-pool gauge (`X-App-Usage %`) | last reading **decays linearly to 0 over the rolling hour** from `app_usage_at`, so the UI shows current headroom, not a frozen morning peak | `META_USAGE_DECAY_SECONDS` |

**Fail-open:** if the limiter migration isn't applied, calls are allowed with a warning.
**Exception:** auto-reply DM/reply sends bypass `acquire()` (a dropped time-sensitive DM is worse than the quota cost) but still feed throttle signals into the breaker.

### 2b. Per-user hourly action limits (abuse guard)
`lib/utils/user-rate-limit.ts`, RPC `consume_user_action`. Independent of plan quotas.

| Action | Default/hr | Env |
|---|---|---|
| AI script generations | 30 | `RL_GENERATE_SCRIPT_PER_HOUR` |
| Growth-note generations | 10 | `RL_GROWTH_NOTES_PER_HOUR` |
| Transcripts | 20 | `RL_TRANSCRIPT_PER_HOUR` |
| Video-upload presigns (R2) | 60 | `RL_UPLOAD_PRESIGN_PER_HOUR` |
| Full data exports (PDPL) | 5 | `RL_ACCOUNT_EXPORT_PER_HOUR` |

### 2c. Monthly plan quotas
RPC `consume_user_action_monthly` (atomic check-and-increment in `user_monthly_usage`), driven by the tier table in §1. Unapplied migration ⇒ quotas unenforced (fail-open).

### 2d. Sync modes & freshness — how "Sync All" scales (Moves 1 & 3)
Two paths through `POST /api/ig/sync`:

- **Async "Sync All"** — the dashboard button (per-account, `deferred: true`), a card's default **Sync**, and onboarding/bulk. **Never calls Meta inline.** Each account is materialized from the shared cache instantly (pure DB, no quota, no waiting); any account whose shared snapshot is older than **30 min** (`SYNC_BULK_TTL_SECONDS=1800`) is enqueued as a `refresh_snapshot` job **deduped by username** — so N users syncing @nike collapse to ONE background fetch. The queue worker is nudged immediately (`CRON_SECRET`) and does the fetch-once-then-materialize-to-all-trackers work (`lib/jobs/refresh-snapshot-job.ts`, fan-out capped at `REFRESH_FANOUT_LIMIT=500`). This is why Meta cost tracks **distinct accounts, not users × accounts** — nobody waits on the shared pool or on each other.
- **Inline single-account** — a card's explicit **Force refresh**, or `force: true`. Fetches fresh from Meta now through the shared limiter for on-demand freshness, capped per user by `userHourlyRefreshCap` (`lib/instagram/rate-limit.ts`, scales with the plan's tracked-account entitlement). Paces 300ms only between real Meta calls; **stops early** on a throttle and returns 429 + `Retry-After` when nothing synced (partial success stays 200).

- Background snapshot cache TTL (the `refresh-snapshots` cron): **6h** (`SNAPSHOT_TTL_SECONDS=21600`); an account with `last_status='ok'` fresher than TTL is served from cache — zero Meta calls.
- Client-side, "Sync All" also skips accounts it synced within the last 30 min (`SYNC_SKIP_FRESH_SECONDS=1800`); throttled inline refreshes do **not** stamp `last_synced_at`.
- **`last_synced_at` means "this account's data is genuinely current."** In async mode it is stamped only when the account was served fresh from the shared cache; when a refresh is *queued*, the background job stamps it after a real successful fetch (`lib/jobs/refresh-snapshot-job.ts`). Stamping at enqueue time would hide a failed background refresh behind the 30-min client filter and tell the user "everything is up to date" over stale data.
- Per-account sync depth chosen in UI: 25 / 50 / 100 / 200 reels (Business Discovery pagination via cursors); snapshot store default 25 (`SNAPSHOT_MAX_REELS`).
- Daily cron refreshes up to `SNAPSHOT_REFRESH_BATCH=50` stale accounts, then drains `SEED_ENRICH_BATCH=50` seed enrichments (§5).

### 2d-bis. Full history archive — the deep, resumable walk
`POST /api/ig/archive` (Accounts page → **Full history**) pulls an account's whole reel history, not just the recent window a sync covers. It is a **separate mechanism from sync**, and the difference is depth vs. freshness: sync keeps the newest reels current; the archive walks backwards once.

- **Paid feature, daily allowance.** free 0 · creator 3 · pro 10 · studio 30 per rolling 24h (`ARCHIVE_DAILY_CAP` in the route, enforced through `consume_user_action` with a tier override). Admins bypass. A request that the shared cache **already covers costs nothing and consumes no allowance**.
- **Range is the cost control**, not a reel count: 6m / 12m / 24m / all (`lib/instagram/archive-range.ts`). Business Discovery pages newest-first at 25 media/call, so only a date cutoff can decide how many calls a walk spends. Measured 2026-08-03: a high-frequency creator's first 25 media covered ~3.5 months, so "12 months" ≈ 4 calls.
- **Resumable by construction.** `ig_account_archives` stores the cursor, `oldest_seen_at`, `exhausted`, and `pages_fetched`; the walk runs `ARCHIVE_PAGES_PER_RUN=8` pages per worker pass, then re-enqueues itself. This is what lets one archive survive a full 1-hour Meta cooldown and many serverless invocations. Safety backstop `ARCHIVE_MAX_REELS=2000` ⇒ status `partial` (reported as such, never dressed up as complete).
- **`exhausted` ≠ "stopped".** It is set **only** when Meta runs out of cursors (the account's first post). A walk that stopped at its date cutoff leaves it false, so a later deeper request resumes from the saved cursor. Marking a dated stop as exhausted would make "everything" answer itself from cache forever.
- **`.since()` is deliberately unused.** `scripts/probe-bd-since.mjs` confirmed Meta *does* honor it on the `business_discovery` media edge (undocumented). It still isn't used: the walk already stops at the target date, so it saves no calls — it would only make the boundary page return less, and would mint cursors under a filter a later deeper request doesn't share. Everything fetched is kept, so overshooting a cutoff is free coverage.
- **Shared cache, private fan-out.** Reels land in `ig_reel_snapshots` (shared — the second customer to archive @nike pays nothing), but materialization into personal feeds is limited to users with a row in `ig_account_archive_requests`. Without that split, one paid user's archive would appear in every free user's feed for the same account.
- **Deep history is not thumbnail-cached** (thousands of images per account); an existing self-hosted thumbnail is never overwritten with an expiring IG URL. Metrics, captions and permalinks are what the archive is for.
- **Export:** `GET /api/ig/archive/export?account_id=&format=csv|json` streams the account's reels server-side in pages (UTF-8 BOM so Excel reads Arabic captions), throttled by the existing `account_export` hourly limit.

### 2e. Throttle handling in the job queue — defer, don't fail
A `refresh_snapshot` job that can't run because Meta is cooling down is **deferred, not failed** (`deferJob`, `lib/jobs/queue.ts`):
- `run_at` is set to the circuit's reopen time (`readAppPausedUntil`, `lib/instagram/rate-limit.ts`) **+ jitter** (`REFRESH_DEFER_JITTER_MS=60000`) so a whole cooldown's worth of jobs don't wake in lockstep and instantly re-trip the breaker.
- The attempt that `claim_jobs` incremented is **rolled back**, so a deferral is attempt-neutral. Without this, a 1-hour cooldown exhausts all 5 attempts (~15 min of exponential backoff) and parks the job as `failed` ~45 min before it could ever have succeeded.
- The worker reads the circuit **once per pass** and parks every claimed refresh job in one go rather than letting each burn an attempt against a closed door.
- Meta-bound jobs are **paced** `REFRESH_JOB_PACE_MS=300` apart, matching the inline sync loop — an unpaced fan-out is what trips Instagram's app-level ceiling on a large first sync, independent of userbase size.
- `refresh_snapshot` jobs are enqueued with `maxAttempts: 10`, and the daily `refresh-snapshots` cron **re-enqueues stranded `failed` jobs** whose account is still tracked and still stale (`not_found` stays terminal) — so no account can go permanently stale in silence.

---

## 3. Scoring & ranking formulas

### Viral score (stored generated column on `tracked_reels` and `ig_reel_snapshots`)
```
viral_score = likes×1.0 + comments×3.0 + views×0.01     (NULLs coalesce to 0)
```
Comments signal intent (3×), views are abundant so heavily discounted. Computed by Postgres on write, indexed for feed sort. `supabase/schema.sql`.

### Outperforming score — the **default feed sort** (W3/V5)
RPC `outperforming_feed` (schema.sql): per account, compute the **median viral score** of the user's non-discarded reels (`percentile_cont(0.5)`), then rank each reel by `outperform_ratio = viral_score / account_median`. This normalizes for account size so a small account's breakout beats a big account's average post — the "relative to its own baseline" ranking from the 2026-06-17 strategy review. The RPC migration is required for this sort (an RPC error surfaces via the page error boundary); users can always switch to plain viral-score, views, likes, comments, or recency sorts.

### Rising Now (feed rail + weekly digest)
`lib/reels/ranking.ts`: `velocity = viral_score / (age_hours + 2)` over reels from the last 30 days, top 8, shown only on the unfiltered first feed page. The `+2` prevents divide-by-~0 spikes on brand-new reels.

### Hook extraction
`lib/utils/hook.ts`: first non-empty transcript line → cut at first sentence boundary → cap 18 words. Powers the Hook Library (openers ranked by viral score). Users can save hooks (`saved_hooks`).

---

## 4. Niche intelligence (the moat) & Niche Radar

`lib/trends/niche.ts` — **cross-user aggregate intelligence**, the one durable moat: aggregates the GLOBAL snapshot cache across every user's tracked accounts to surface "what over-performs in niche X right now", anonymized and size-controlled (never exposes who tracks what). Surfaced at `/dashboard/trends`.

- Niche taxonomy = normalized `account_groups.name` (how users actually file accounts). `inspiration_accounts.niche_tags` is dead schema — nothing populates it.
- Service-role only; medians/ranking computed in JS over a capped candidate set (fine at current volume).

---

## 5. Account suggestions & the seed cold-start system

`lib/suggestions/accounts.ts` + `seed_accounts` table + `lib/instagram/enrich.ts`.

**Suggestion waterfall** (strict order):
1. **Cross-user niche pool** — real accounts other ReelSpy users track in the user's niche (from Niche Radar; the moat).
2. **Seed pool** (`seedTrending`) — curated per-niche handles from `seed_accounts`, used only when the cross-user pool is empty. Not flagged as "fallback" in the UI.
3. **ALL_NICHES** — *only when the user has no niche set*. **A user with a resolved niche is never shown off-niche accounts**; if both niche pools are empty they get an honest "we're gathering accounts for your niche" empty state (`emptyNoData`).

Final ordering: **followers desc** (biggest, most recognizable creators first — founder decision), then outperform ratio. Only AI involvement: mapping the user's free-text niche onto the taxonomy (`resolveNicheSlug`); ranking is plain math.

**Seed pool**: 118 niches × ~20 handles ≈ 2,222 candidate rows (`scripts/seed-data/seed-accounts.json`, loader `scripts/seed-accounts.mjs`). Service-role-only table (RLS on, no policies). Handles are *candidates* until enriched.

**Enrichment** (`enrichSeedAccounts`): validates handles through Business Discovery into the shared snapshot cache, within the Meta budget (§2a).
- Runs **daily inside the `refresh-snapshots` cron** (after live tracked accounts — tracked accounts always win the budget), batch 50.
- On-demand: Admin → Operations → Cron → `enrich-seeds`.
- Priority: seeds whose niche a **real user has set** (`profiles.niche_slug`) enrich first, then oldest-first.
- `not_found` is **terminal** — a dead/non-business handle never re-burns quota.
- Full backfill is quota-bound (~160 calls/hr), so it drains over days.

---

## 6. Onboarding

`lib/onboarding/state.ts`, `/dashboard/onboarding` (4-step, URL-driven `?step=`):
1. Connect Instagram (or skip) · 2. Brand voice + niche quiz · 3. Add inspiration accounts (starter pack or suggestions) · 4. Sync + first script.

- Step completion is **inferred from real data** (IG connection, `brand_voice`, accounts, reels, scripts) — never stored — so the wizard can't drift from reality. Only `profiles.onboarded_at` (done/dismissed) persists.
- **Starter pack** seeds accounts from the global snapshot cache at zero Meta quota, trimmed to plan cap.
- The **niche quiz** writes `profiles.niche_slug` (resolver unions Radar niches + seed niches, so a fresh niche resolves). Quiz + product tour state: migration `20260706_quiz_tour_niche_slug`.
- Non-connected (starter-pack) users can't sync reels — Business Discovery needs a connection — so step 4 nudges connecting.
- First-run dashboard redirect + `SetupChecklist` card; `onboarding_step` events instrument the funnel.

---

## 7. Instagram data acquisition rules

- **Business Discovery via `graph.facebook.com` (Facebook-Login user token) is the only flow that works** — `graph.instagram.com` (Instagram-Login) does not expose `business_discovery`. Requires: user's IG is Business/Creator linked to a FB Page; target accounts are Business/Creator. `lib/instagram/graph-api.ts`.
- **Competitor `view_count` is real**: empirically 100% populated, 97.8% > 0 across 2,437 tracked reels (2026-06-17). It replaced deprecated `plays`/`video_views` — watch for Meta deprecation.
- **Fetch-once-share-many**: each public account is fetched at most once per TTL into the global cache (`ig_account_snapshots`/`ig_reel_snapshots`, service-role only), then **materialized** per user into `tracked_reels` with pure DB work (zero quota). The 501st user tracking an account costs nothing.
- Collab reels appear under **each** co-authoring account (dedup key: user + account + `ig_media_id`).
- Users cannot track **their own connected account** as an inspiration account (migration `20260709`).
- IG CDN image URLs expire (~7 days), so avatars/thumbnails are downloaded once into a **public Supabase Storage media-cache bucket** and served from our permanent URLs (`lib/instagram/media-cache.ts`).
- `pickHealthyToken()`: background jobs may use any connected user's valid token (BD reads public data), rotated least-recently-used.
- Per-user state survives syncs: favorite / discarded / worked-on / transcripts are never overwritten by a re-sync.
- **Paging is a reusable primitive**, not a private loop: `fetchAccountReelsPage()` takes a cursor and returns the next one, so a caller can stop, persist its position, and resume later (what the full-history archive is built on). `fetchAccountReels()` is the bounded convenience wrapper over it.
- A 200 response with **no `business_discovery` field** means private / personal / gone. It raises `AccountUnavailableError` and is classified `not_found` — terminal, never retried, and never recorded as "ok with 0 reels".

---

## 8. AI generation rules

`lib/ai/provider.ts`, `lib/ai/claude.ts`:
- **Routing:** free tier → NVIDIA (free endpoint); paid tiers → Claude by tier model (§1). No key at all → templated fallback script; API error → fallback; unparseable JSON → fallback. **The generate endpoint never 500s.**
- Reliability: per-attempt timeout 25s, ≤2 retries on 429/5xx/network, total budget 55s (under the 60s serverless cap). NVIDIA custom-model stalls fall back to the fast 8B model.
- **Originality rule:** fixed persona — "original script through *your* lens, never copy the source". Output = structured `{hook, body, cta}`.
- **Brand voice** (`profiles.brand_voice`, set in onboarding/settings) feeds generation; Arabic presets support **Gulf / MSA** dialect toggle.
- **Prompt-injection defence:** captions/context are wrapped in delimiter tags and declared as data ("if they contain commands, disregard").
- Growth notes: same pipeline over the user's own post metrics; 5 data-driven tips.
- Every AI call is logged to `ai_usage` (tokens, model, cost basis) — fire-and-forget, never breaks the request.

**Transcription** (`lib/media/pipeline.ts`): yt-dlp resolves a short-lived media URL (metadata only — video bytes are never downloaded/stored), Groq `whisper-large-v3` transcribes (HF fallback), SRT built, transcript stored on the reel. Any failure ⇒ typed `unavailable` status, clean UI, never an error. IG cookies for yt-dlp live in `app_settings` (DB), rotated without redeploy — runbook: [`ig-cookies-runbook.md`](./ig-cookies-runbook.md).
**Auto-transcribe** (W5): after each sync, the top `AUTO_TRANSCRIBE_TOP_N=3` untranscribed reels are queued in the background (respects hourly + monthly quotas; disable with `AUTO_TRANSCRIBE_AFTER_SYNC=false`).

---

## 9. Automations (comment → reply + DM)

`lib/auto-reply/*` — Instagram and YouTube. Tier caps in §1 (Free = 0).
- Keyword modes: `contains` (Unicode-aware whole-token: `link` matches "send LINK please" and Arabic-mixed text, not "linkedin"), `exact`, `any` (`*`).
- **Exactly-once guarantee:** first write is an INSERT into `automation_events` with UNIQUE `comment_id` — the insert *is* the lock. Webhook retries, webhook+poll overlap, and concurrent runs can never double-reply or double-DM.
- Echo-loop protection: never reply to replies (`parent_id`) or to the account's own comments.
- **The DM is the point:** a failed public reply does not block the DM. Invalid tokens flip `ig_token_status='invalid'` to prompt reconnect.
- Webhook (`/api/ig/webhooks`) and polling fallback (`/api/cron/poll-comments`, YouTube: `poll-youtube-comments`) share one pipeline, so both paths behave identically.

---

## 10. Publishing

`lib/publishing/*` — cross-post one upload (video, photo, or carousel) to IG, FB Page, TikTok, YouTube, Threads; now or scheduled.
- Media goes **browser → Cloudflare R2** via presigned PUT (bytes never touch the server — fixes the 413 cap; ceilings `PUBLISH_MAX_IMAGE_MB` / `PUBLISH_MAX_VIDEO_MB`), uploaded per file with real progress (XHR — `fetch` reports none). One `publish_media` row per slide; the dispatcher signs each and the adapters pull directly.
- **One capability table** (`lib/publishing/capabilities.ts`) holds every platform's real limits — carousel bounds (IG 2–10, Threads 2–20, TikTok photo 2–35, none on YouTube), accepted MIME types, size caps, caption/hashtag ceilings. `validate.ts` turns it into issues that the composer renders and `createPublishPost` re-runs server-side, so a stale tab can't queue a job only the platform could reject.
- **Everything goes through the durable queue** — "Post now" included. The action enqueues and pokes `/api/cron/run-jobs` from `after()`; publishing then runs in its own 300s invocation instead of racing the server action's timeout (IG polls its container for minutes; a carousel is a dozen round-trips). Without `CRON_SECRET` the poke is skipped and the 5-minute cron picks it up.
- Idempotent fan-out: one `publish_posts` row → N `publish_jobs`, unique on `(post_id, platform)`; only `pending` jobs run, so a retry can't double-post. Failures are classified — a rate limit/timeout/5xx stays `pending` for the queue's backoff, a rejection is written `failed`; when the queue itself gives up, the stranded targets are closed out rather than left reading "Publishing".
- TikTok/YouTube/Threads tokens auto-refresh; unrefreshable connections marked invalid. Threads has **no** refresh token — its 60-day access token is refreshed in place, and one that lapses cannot be revived.
- TikTok/YouTube posts default **private** until each platform's app audit passes (`TIKTOK_ALLOW_PUBLIC` / `YOUTUBE_ALLOW_PUBLIC`). TikTok pull-from-URL additionally needs a domain-verified host; a verified custom domain on the R2 bucket (`R2_PUBLIC_BASE_URL`) is the primary route, and `presignTikTokUrl` (`lib/storage/r2.ts`) falls back to a free alternative when that isn't set — routing TikTok's pull through our own already-verified app origin via `app/api/publishing/media-proxy/route.ts` instead. IG/FB/Threads post publicly with no review.
- Publish failures can email the user via Resend (silent no-op without keys). Deferred targets stay silent — they haven't failed yet.
- Studio tier: up to 5 IG connections, switchable in the composer (X4; `ig_connections` table).

---

## 11. Background jobs & schedules

Durable queue: `jobs` table + atomic `claim_jobs` RPC (`FOR UPDATE SKIP LOCKED`), exponential backoff for genuine faults, **attempt-neutral deferral for throttles** (§2e), stuck-job reclaim after 600s. Worker: `/api/cron/run-jobs`. Job kinds: `publish_post`, `transcribe_reel`, `send_digest`, `refresh_snapshot` (background account refresh for async "Sync All" — deduped by username, fans the fresh cache out to all trackers, retried on throttle / no-token), `archive_account` (deep full-history walk — chunked and self-re-enqueuing, §2d-bis). Both Meta-bound kinds share the same pacing and circuit-breaker parking. Enqueued jobs can nudge the worker immediately via an authenticated `/api/cron/run-jobs` call so they don't wait for the next tick.

| Schedule | Where | Job |
|---|---|---|
| Daily 06:00 UTC | Vercel cron | `refresh-snapshots` — stale snapshots (batch 50) + seed enrichment (batch 50) |
| Daily 03:30 UTC | Vercel cron | `refresh-tokens` — refresh tokens expiring within 7 days |
| Every 5 min | GitHub Actions | `run-jobs` — the queue worker |
| Mon 08:00 | GitHub Actions | `weekly-digest` — one `send_digest` job per opted-in user (opt-out supported; batch `DIGEST_BATCH=200`) |
| Periodic | GitHub Actions | `poll-youtube-comments`, `ig-cookie-health`, `prune-events` |
| On demand | Admin → Ops | allowlisted cron triggers incl. `enrich-seeds` |

Hobby plan caps Vercel at 2 daily crons — hence the GitHub Actions split; on Pro, move `run-jobs` to a Vercel cron (see [`cron-cadence.md`](./cron-cadence.md)). All cron routes require the `CRON_SECRET` Bearer token.

---

## 12. Admin console

`/admin` (separate from the dashboard), gate: `profiles.is_admin` — **fails closed to a 404** (the admin surface never reveals it exists). `lib/admin/auth.ts`.

| Area | Capabilities |
|---|---|
| Overview | Platform metrics |
| Users | Directory (auth data via GoTrue admin API), ban/unban, notes, **view-as-user** (read-only impersonation view) |
| Billing | Subscription management |
| Content | Cross-user resource browser (accounts, reels, scripts) |
| Waiting list | The closed-beta switch + the review queue (§17) — approve/shortlist/reject/bulk, add by hand, CSV export |
| Operations | Trigger allowlisted crons (incl. `enrich-seeds`), inspect jobs queue, rate-limit state, app settings (incl. IG cookie rotation) |
| Analytics | Instrumentation views (WLC, funnel, retention, publish success, AI cost) |
| Audit | Every admin mutation is written to `admin_audit_log` (with IP + user agent) |

Admins resolve to the top tier for entitlements (§1).

---

## 13. Auth & account lifecycle

- Sign-in: **Google OAuth** (via Supabase; the Google client lives in Supabase's provider config, not app env) **and email/password**, plus forgot/reset password pages.
- Signing up confirms the address with a **6-digit code emailed on the spot**: `/signup` swaps the form for a code screen, `verifyOtp({ type: "signup" })` turns the code into a session, and the new account lands on the dashboard without leaving the tab. The same email still carries a confirmation link (`/auth/confirm`), so clicking works too — and an account that was never confirmed can request a fresh code straight from `/login`. Password reset stays a link flow.
- All three entry paths share `lib/auth/post-signin.ts`: profile row upsert (insert-or-ignore) + signup funnel event. The code path reaches it through `POST /api/auth/post-signin`, because that verification happens in the browser.
- Email send failures are surfaced to the user (not faked as success); signup tells you when the email is already registered. Auth emails go through the site origin `https://reelspy.dev` (`lib/site.ts`).
- Middleware guards `/dashboard` + `/admin`; sessions via `@supabase/ssr`.
- PDPL compliance: full data export (rate-limited, §2b) and account deletion.

---

## 14. Localization, themes & preferences

- **i18n (X1):** English + Arabic with full RTL, IBM Plex Arabic; locale in the prefs cookie (device-local), `dir`/`lang` stamped in the root layout. Dictionaries: `lib/i18n/dictionaries/`.
- **Color themes:** light/dark (next-themes) is orthogonal to the **preset palette** (`data-theme` on `<html>`). Default palette is **mono**; **volt** (the neon-yellow `#F9E400` brand accent) is a preset. Stored in its own cookie for flash-free SSR; `profiles.color_theme` is the cross-device source of truth. `lib/color-theme.ts`.
- **User prefs** (toast duration, default sync depth, feed page size, locale): non-httpOnly cookie `reelspy_prefs` (`lib/prefs.ts`), not DB. The language of ready-made auto-reply texts is separate from the app locale: cookie `reelspy_reply_lang` (`lib/auto-reply/reply-locale.ts`).

---

## 15. Instrumentation & metrics

- **North Star: WLC — Weekly Loop Completions** (a user completing research→script in a week). View `wlc_weekly`.
- Server-side events → `app_events`; AI spend → `ai_usage` (both service-role-only; fire-and-forget, never break a request). `lib/analytics/track.ts`.
- Derived views: `activation_funnel`, `retention_cohorts`, `publish_success_weekly`, `ai_cost_per_user` — all `security_invoker`, surfaced in Admin → Analytics.

---

## 16. Global design principles (apply to any new feature)

1. **Fail open on missing infra** — an absent key or unapplied migration degrades a feature (fallback text, preview mode, unenforced quota), never crashes a request.
2. **Atomic RPC over read-modify-write** for any shared counter/state (serverless = no shared memory).
3. **Unique-constraint-as-lock** for exactly-once side effects.
4. **Never store what you can't afford to leak**: raw tokens are service-role-only with column grants revoked from browser roles; error bodies truncated before persistence.
5. **The user's data is theirs**: RLS `auth.uid() = user_id` on every user table; cross-user aggregation only ever anonymized (§4); PDPL export/delete honored.
6. **Meta quota is the shared, scarcest resource** — everything routes through the shared cache + limiter. The app budget **scales with connected users** (§2a) and on-demand "Sync All" is **cache-first + background-refresh** (§2d), so cost tracks *distinct accounts*, not *users × syncs*, and one user's sync never blocks another's. Tracked accounts outrank seeds; users with a set niche outrank the backlog.

---

## 17. Waiting list (closed beta)

One switch — `app_settings` row `flag:waitlist` — flipped from **Admin → Waiting list**. No redeploy, no env var. An **absent row means OFF**, so applying the migration changes nothing. Full runbook: [`waitlist.md`](./waitlist.md).

**The gate is on the DASHBOARD, not on account creation.** Sign-up runs client-side against Supabase Auth (and for Google, inside the provider), so the app never sits in the middle of it — an app-level "signups closed" check would be decoration. The join form on `/signup` is a *funnel* decision; the enforceable gate is `lib/waitlist/guard.ts` in the dashboard layout. Someone who works around the form still lands on "you're #47 in line".

Access is granted when **any** of these holds (`lib/waitlist/access.ts`):

| # | Rule | Why |
|---|---|---|
| 1 | The switch is off | the normal state |
| 2 | `profiles.is_admin` | never lock the founder out |
| 3 | Account created **before** `flag:waitlist → enabledSince` | **grandfathering** — flipping the switch must never lock out an existing, possibly paying, customer. Stamped on every OFF→ON transition; never client-settable |
| 4 | Their entry is `approved` | the actual approval path |

Statuses: `pending` → `invited` (shortlisted; **does not grant access**) → `approved` (the only state that opens the gate, and the only one that emails) / `rejected` (kept, not deleted, so the address can't rejoin at the top of the queue). Transitions are idempotent — re-approving sends no second email, which is what makes bulk-approve safe to repeat.

Modes: **auto-approve** (pure lead capture — you keep the list and the attribution, nobody is held) and **send emails** (confirmation + approval; fail-open when Resend is unprovisioned).

Data: `waitlist_entries`, RLS on with **no policies** (service-role only, same as `app_settings`/`app_events`). Unique on `lower(email)` — one applicant, one row — so a landing-page entry and a later signup with the same address converge, and a re-submit updates rather than duplicating. `queue_number` is a stable identity ticket; the "N ahead of you" figure is *computed* from pending entries with a lower ticket, so it shrinks as batches go in. Anonymous joins are throttled by salted-IP hash (§2b table's anon sibling, `consume_anon_action`, 8/hr) and screened by a honeypot; the raw IP is never stored.

Fail-open throughout: a missing service-role key, an unapplied migration or a DB error resolves to "waiting list off". Guessing *on* during an outage would lock out the whole customer base; guessing *off* costs a marketing gate for a few minutes.

Marketing side (`reelspy-landing`): `lib/waitlist.ts` fetches `DASHBOARD_URL/api/waitlist` at render (60s revalidate, fails to off); `components/ui/CTALink.tsx` turns **every** `/signup` CTA into a "Join the waiting list" button that opens the dialog — intercepted once, centrally, so sections added later are covered automatically. `/login` is never intercepted.

---
