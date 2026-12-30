-- ReelSpy database schema — full snapshot regenerated from the live Supabase
-- project (bsyzjlvgcpdxtdchkiva) on 2026-06-29.
--
-- This file is the authoritative picture of the deployed `public` schema:
-- tables, constraints, indexes, row-level security, policies, the column-level
-- token lockdown grants, functions, the auth trigger, and the publishing
-- storage bucket. It is reconstructed from the catalog (not a verbatim
-- pg_dump), so it is hand-formatted for readability but matches production.
-- Tables are ordered so foreign-key targets are created before their referrers.
--
-- To recreate from scratch you also need the Supabase-managed `auth` schema
-- (profiles.id and user_action_usage.user_id reference auth.users).

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ profiles — one row per auth user. Holds Instagram/Facebook OAuth tokens.   ║
-- ║ Token columns are locked down to SERVER-ONLY via column grants below.      ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text,
  ig_access_token text,                 -- SERVER ONLY (revoked from browser roles)
  ig_user_id text,
  created_at timestamptz default now(),
  ig_token_expires_at timestamptz,
  ig_token_status text not null default 'active',
  ig_token_refreshed_at timestamptz,
  fb_page_id text,
  fb_page_name text,
  fb_page_access_token text,            -- SERVER ONLY (revoked from browser roles)
  -- Which Meta OAuth flow produced ig_access_token (picks the Graph host).
  ig_auth_flow text not null default 'facebook_login'
    check (ig_auth_flow in ('facebook_login', 'instagram_login')),
  webhook_subscribed_at timestamptz,
  brand_voice jsonb,                    -- per-user AI persona (niche/audience/offer/tone/language)
  onboarded_at timestamptz,             -- first-run wizard completion marker (L7); null = not done
  digest_opt_out boolean not null default false, -- weekly digest unsubscribe (V3/W6)
  is_admin boolean not null default false, -- founder bypass of all plan caps; SQL/service-role only
  color_theme text not null default 'volt', -- preset color theme (lib/color-theme.ts)
  quiz_completed_at timestamptz,        -- onboarding quiz done/dismissed marker (one-shot, like onboarded_at)
  tour_completed_at timestamptz,        -- product tour done/dismissed marker
  niche_slug text,                      -- resolved Niche Radar taxonomy key (lib/trends/niche.ts)
  last_seen_version text,               -- last product version acknowledged in "What's new" (lib/release/)
  force_password_reset boolean not null default false, -- admin-forced reset gate; SQL/service-role only
  force_password_reset_at timestamptz,
  force_password_reset_reason text
);

alter table profiles enable row level security;
create policy "Users can manage own profile"
  on profiles for all using (auth.uid() = id) with check (auth.uid() = id);

-- Token lockdown: browser roles never see ig_access_token / fb_page_access_token.
-- Tokens are read/written only by the service-role client (which bypasses grants).
revoke all on table profiles from anon, authenticated;
grant select (id, username, ig_user_id, ig_token_expires_at, ig_token_status,
              ig_token_refreshed_at, fb_page_id, fb_page_name,
              webhook_subscribed_at, created_at, brand_voice, onboarded_at,
              digest_opt_out, is_admin, color_theme,
              quiz_completed_at, tour_completed_at, niche_slug, last_seen_version,
              force_password_reset, force_password_reset_at, force_password_reset_reason,
              ig_auth_flow)
  on profiles to authenticated;
grant insert (id, username) on profiles to authenticated;
grant update (id, username, brand_voice, onboarded_at, digest_opt_out, color_theme,
              quiz_completed_at, tour_completed_at, niche_slug, last_seen_version)
  on profiles to authenticated;

-- Auto-create a profile row when a new auth user signs up.
create or replace function public.handle_new_user()
  returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  insert into public.profiles (id, username)
  values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- Admin-forced session revocation. GoTrue exposes no admin API to revoke an
-- arbitrary user's still-valid access token; the documented workaround is
-- deleting their auth.sessions rows, which breaks refresh and forces a fresh
-- sign-in. auth.sessions isn't in PostgREST's exposed schema list, so these
-- SECURITY DEFINER functions bridge the gap for the service-role client.
-- Execute is granted to service_role only.
create or replace function public.admin_revoke_user_sessions(target_user uuid)
returns void
language plpgsql
security definer
set search_path = auth, public
as $$
begin
  delete from auth.sessions where user_id = target_user;
end;
$$;

revoke all on function public.admin_revoke_user_sessions(uuid) from public, anon, authenticated;
grant execute on function public.admin_revoke_user_sessions(uuid) to service_role;

-- Bulk variant for "reset all" — exclude_user_id lets the acting admin keep
-- their own live session instead of being logged out mid-operation.
create or replace function public.admin_revoke_all_sessions(exclude_user_id uuid default null)
returns void
language plpgsql
security definer
set search_path = auth, public
as $$
begin
  if exclude_user_id is null then
    delete from auth.sessions;
  else
    delete from auth.sessions where user_id <> exclude_user_id;
  end if;
end;
$$;

revoke all on function public.admin_revoke_all_sessions(uuid) from public, anon, authenticated;
grant execute on function public.admin_revoke_all_sessions(uuid) to service_role;

-- ── account_groups — user-defined folders for inspiration accounts ───────────
create table account_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references profiles(id) on delete cascade,
  name text not null,
  created_at timestamptz default now(),
  unique (user_id, name)
);

alter table account_groups enable row level security;
create policy "Users can manage own groups"
  on account_groups for all using (auth.uid() = user_id);

-- ── inspiration_accounts — public IG accounts a user tracks for ideas ────────
create table inspiration_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references profiles(id) on delete cascade,
  ig_username text not null,
  display_name text,
  avatar_url text,
  followers_count bigint,
  niche_tags text[],
  last_synced_at timestamptz,
  is_active boolean default true,
  created_at timestamptz default now(),
  group_id uuid references account_groups(id) on delete set null,
  unique (user_id, ig_username)
);

alter table inspiration_accounts enable row level security;
create policy "Users can manage own accounts"
  on inspiration_accounts for all using (auth.uid() = user_id);

create index inspiration_accounts_user_active_idx
  on inspiration_accounts (user_id, is_active);

-- ── tracked_reels — individual reels saved from inspiration accounts ─────────
create table tracked_reels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references profiles(id) on delete cascade,
  account_id uuid references inspiration_accounts(id) on delete cascade,
  ig_media_id text,
  ig_permalink text not null,
  caption text,
  thumbnail_url text,
  view_count bigint default 0,
  like_count bigint default 0,
  comment_count bigint default 0,
  is_worked_on boolean default false,
  worked_on_at timestamptz,
  posted_at timestamptz,
  transcript text,
  transcript_lang text,
  transcript_source text,
  transcript_status text default 'none',
  transcript_generated_at timestamptz,
  created_at timestamptz default now(),
  is_discarded boolean default false,
  discarded_at timestamptz,
  is_favorite boolean default false,
  favorited_at timestamptz,
  transcript_srt text,
  -- NULL-safe stored virality score (coalesce keeps partially-synced reels rankable).
  viral_score numeric generated always as (
    (coalesce(like_count, 0) * 1.0)
    + (coalesce(comment_count, 0) * 3.0)
    + (coalesce(view_count, 0) * 0.01)
  ) stored
);

alter table tracked_reels enable row level security;
create policy "Users can manage own reels"
  on tracked_reels for all using (auth.uid() = user_id);

create index tracked_reels_user_viral_idx on tracked_reels (user_id, viral_score desc);
create index tracked_reels_user_posted_idx on tracked_reels (user_id, posted_at desc);
-- The account dossier filters by (user_id, account_id) and orders by posted_at.
-- The index above scans every reel the user owns and discards the ones from
-- other accounts — fine at ten accounts, not at a hundred.
create index tracked_reels_account_posted_idx
  on tracked_reels (account_id, posted_at desc nulls last);
-- Backs the ig_media_id lookups used by per-user sync and the cross-user
-- thumbnail propagation (bulk_propagate_reel_thumbnails below).
create index tracked_reels_ig_media_id_idx on tracked_reels (ig_media_id);

-- ── generated_scripts — AI-generated scripts, optionally tied to a reel ──────
create table generated_scripts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references profiles(id) on delete cascade,
  reel_id uuid references tracked_reels(id) on delete set null,
  hook text,
  body text,
  cta text,
  platform text default 'instagram_reels',
  status text default 'draft',
  scheduled_date date,
  created_at timestamptz default now()
);

alter table generated_scripts enable row level security;
create policy "Users can manage own scripts"
  on generated_scripts for all using (auth.uid() = user_id);

-- ── saved_hooks — persistent hook library (W4/V1) ────────────────────────────
-- User-curated opening lines (from a transcript or typed manually), tagged and
-- reusable when generating scripts. reel_id SET NULL so a hook outlives its reel.
create table saved_hooks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  reel_id uuid references tracked_reels(id) on delete set null,
  text text not null,
  tags text[] not null default '{}',
  source text not null default 'manual' check (source in ('transcript', 'manual')),
  created_at timestamptz not null default now(),
  unique (user_id, text)
);
alter table saved_hooks enable row level security;
create policy "Users can manage own saved hooks"
  on saved_hooks for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index saved_hooks_user_created_idx on saved_hooks (user_id, created_at desc);
create index saved_hooks_tags_idx on saved_hooks using gin (tags);

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Global snapshot cache — shared dedup layer. Each public account/reel is    ║
-- ║ fetched from Meta at most once per TTL and shared across all users.        ║
-- ║ RLS is on with NO policies: reachable only via the service-role client.    ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
create table ig_account_snapshots (
  ig_username text primary key,
  display_name text,
  followers_count bigint,
  avatar_url text,
  last_fetched_at timestamptz,
  refresh_started_at timestamptz,
  last_status text not null default 'pending',
  last_error text,
  created_at timestamptz default now()
);
alter table ig_account_snapshots enable row level security;

create table ig_reel_snapshots (
  ig_username text not null references ig_account_snapshots(ig_username) on delete cascade,
  ig_media_id text not null,
  permalink text,
  caption text,
  thumbnail_url text,
  view_count bigint default 0,
  like_count bigint default 0,
  comment_count bigint default 0,
  posted_at timestamptz,
  last_seen_at timestamptz default now(),
  primary key (ig_username, ig_media_id)
);
alter table ig_reel_snapshots enable row level security;
create index ig_reel_snapshots_username_idx on ig_reel_snapshots (ig_username);
-- Materializing an archive reads a whole account's reels newest-first, and an
-- archived account holds thousands rather than the 25 a sync deals with.
create index ig_reel_snapshots_username_posted_idx
  on ig_reel_snapshots (ig_username, posted_at desc nulls last);

-- ── ig_account_archives / _requests — full-history Business Discovery walk ────
-- Two tables because two things have two lifetimes: the walk itself is per
-- ACCOUNT and shared by everyone (the second person to ask for @nike pays
-- nothing for history the first already pulled), while the REQUEST is per
-- (account, user) so one paid user's deep pull doesn't land in the feed of
-- every free user tracking the same account.
-- Service-role only: RLS on with no policies, like the snapshot tables.
create table ig_account_archives (
  ig_username text primary key
    references ig_account_snapshots(ig_username) on delete cascade,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'partial', 'failed')),
  -- Opaque Meta cursor for the NEXT page of the backwards walk; null means
  -- "start from newest". The walk spans many worker passes and a full Meta
  -- cooldown, so its position has to outlive the process holding it.
  cursor text,
  -- True once Meta stopped handing out cursors: the walk reached the account's
  -- first post, so a later "everything" ask is answered from cache for free.
  exhausted boolean not null default false,
  -- Oldest media SEEN across all media types, not just reels — a page of
  -- carousels still moves the walk backwards. Coverage is [oldest_seen_at, now].
  oldest_seen_at timestamptz,
  target_since timestamptz,             -- cutoff the current walk heads for; null = everything
  reels_found int not null default 0,
  pages_fetched int not null default 0,
  started_at timestamptz,
  finished_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
alter table ig_account_archives enable row level security;

create table ig_account_archive_requests (
  ig_username text not null
    references ig_account_snapshots(ig_username) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  since timestamptz,                    -- how deep this user asked; null = everything
  requested_at timestamptz not null default now(),
  -- When the finished archive was last copied into this user's tracked_reels.
  -- Tells "already yours" apart from "cached, but you've never received it".
  materialized_at timestamptz,
  reels_materialized int not null default 0,
  primary key (ig_username, user_id)
);
alter table ig_account_archive_requests enable row level security;
-- "Which archives has this user asked for?" — read per user on the accounts
-- page; the account-first primary key can't serve it.
create index ig_account_archive_requests_user_idx
  on ig_account_archive_requests (user_id);

-- ── ig_account_metric_history — daily follower/metric history per account ─────
-- The only time-series in the product. Everything else (followers_count,
-- view_count) is overwritten in place on each sync, so without this table
-- "did this account grow?" is unanswerable rather than merely unanswered.
-- Keyed by username, not user: a follower count is a property of the public
-- account. Per-user rows would write N copies for one shared fetch and would
-- show an empty chart to anyone who added the account yesterday.
create table ig_account_metric_history (
  ig_username text not null
    references ig_account_snapshots(ig_username) on delete cascade,
  -- One row per UTC day, upserted — twenty force-refreshes make one data point.
  captured_on date not null,
  followers_count bigint,
  -- Aggregates over the reels fetched in THIS pass. A sync fetches 25, an
  -- archive walk fetches thousands, so rows are only comparable at equal
  -- sample_size. v1 charts followers_count only, which always is comparable.
  sample_size int,
  sample_views bigint,
  sample_likes bigint,
  sample_comments bigint,
  captured_at timestamptz not null default now(),
  primary key (ig_username, captured_on)
);
alter table ig_account_metric_history enable row level security;   -- no policies
create index ig_account_metric_history_recent_idx
  on ig_account_metric_history (ig_username, captured_on desc);

-- ── seed_accounts — curated cold-start pool for niche suggestions ─────────────
-- Per-niche pool of real IG handles used ONLY as a fallback while the cross-user
-- account_groups pool is still empty (lib/suggestions/accounts.ts). Kept OUT of
-- the cross-user aggregate (nicheTrending/listNiches) so it never pollutes the
-- real trend intelligence. Records only intent (handle → niche); enrichment
-- status and metrics live in ig_account_snapshots / ig_reel_snapshots above.
create table seed_accounts (
  ig_username text primary key,        -- normalized: lowercased, no leading @
  niche_slug  text not null,           -- slugifyNiche() form, e.g. "real estate"
  priority    int  not null default 0, -- optional manual ranking within a niche
  added_at    timestamptz default now()
);
create index seed_accounts_niche_idx on seed_accounts (niche_slug);
-- RLS on with NO policies = service-role only (seed script + enrich cron +
-- server-side suggestion engine), matching the snapshot cache above.
alter table seed_accounts enable row level security;

-- ── ig_my_insights_cache — per-user cache of the owner's own IG insights ─────
create table ig_my_insights_cache (
  user_id uuid primary key references profiles(id) on delete cascade,
  payload jsonb not null,
  fetched_at timestamptz not null default now(),
  refresh_started_at timestamptz
);
alter table ig_my_insights_cache enable row level security;

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Meta API rate limiter — guards the shared APP-level Business Discovery     ║
-- ║ pool (token bucket + circuit breaker) plus a per-user hourly window.       ║
-- ║ RLS on, no policies: mutated only via the SECURITY DEFINER functions.      ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
create table meta_api_limiter (
  id smallint primary key default 1 check (id = 1),  -- singleton row
  tokens numeric not null default 160,
  bucket_updated_at timestamptz not null default now(),
  throttled_until timestamptz,
  app_usage_pct integer not null default 0,
  app_usage_at timestamptz not null default now(),  -- when app_usage_pct was observed (for decay)
  hourly_budget numeric,                            -- dynamic app-wide budget; null = caller default
  updated_at timestamptz not null default now()
);
alter table meta_api_limiter enable row level security;

create table meta_api_user_usage (
  user_id uuid primary key,
  window_start timestamptz not null default now(),
  call_count integer not null default 0
);
alter table meta_api_user_usage enable row level security;

-- ── user_action_usage — per-user throttle for expensive AI/transcription ─────
-- actions (generate_script, growth_notes, transcript). RLS on, no policies:
-- mutated only via consume_user_action() below.
create table user_action_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  window_start timestamptz not null default now(),
  call_count integer not null default 0,
  primary key (user_id, action)
);
alter table user_action_usage enable row level security;

-- ── app_settings — service-role-only key/value store for app infrastructure ──
-- state. First use: runtime-rotatable Instagram cookies for the yt-dlp
-- transcript pipeline (key 'ig_cookies', see lib/media/ig-cookies.ts).
-- RLS on, no policies: reachable only through the service-role client.
create table app_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table app_settings enable row level security;
revoke all on table app_settings from anon, authenticated;

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Auto-Reply (Instagram comments → public reply + DM)                        ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
create table reel_automations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  ig_media_id text not null,
  media_caption text,
  media_permalink text,
  media_thumbnail_url text,
  keywords text[] not null,
  match_mode text not null default 'contains'
    check (match_mode in ('contains', 'exact', 'any')),
  public_reply_templates text[] not null default '{"Check your DMs 📩"}'::text[],
  dm_message text not null,
  dm_link text,
  follow_gate boolean not null default false,  -- link only after the person follows
  is_active boolean not null default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (user_id, ig_media_id)
);
alter table reel_automations enable row level security;
create policy "Users can manage own automations"
  on reel_automations for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index reel_automations_media_idx on reel_automations (ig_media_id);

create table automation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  automation_id uuid references reel_automations(id) on delete set null,
  comment_id text not null unique,        -- idempotency lock against webhook retries
  ig_media_id text,
  comment_text text,
  commenter_id text,
  commenter_username text,
  matched_keyword text,
  public_reply_text text,                 -- the reply picked for this comment
  public_reply_status text not null default 'pending',
  public_reply_error text,
  dm_status text not null default 'pending',
  dm_error text,
  created_at timestamptz default now(),
  processed_at timestamptz
);
alter table automation_events enable row level security;
create policy "Users can read own automation events"
  on automation_events for select using (auth.uid() = user_id);
create index automation_events_user_created_idx
  on automation_events (user_id, created_at desc);

-- ── DM automations (Instagram DM keyword → auto reply) ───────────────────────
create table dm_automations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  keywords text[] not null,
  match_mode text not null default 'contains'
    check (match_mode in ('contains', 'exact', 'any')),
  reply_message text not null,
  reply_link text,
  is_active boolean not null default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table dm_automations enable row level security;
create policy "Users can manage own dm automations"
  on dm_automations for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table dm_automation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  automation_id uuid references dm_automations(id) on delete set null,
  message_id text not null unique,        -- idempotency lock
  sender_id text,
  sender_username text,
  message_text text,
  matched_keyword text,
  reply_status text not null default 'pending',
  reply_error text,
  created_at timestamptz default now(),
  processed_at timestamptz
);
alter table dm_automation_events enable row level security;
create policy "Users can read own dm automation events"
  on dm_automation_events for select using (auth.uid() = user_id);
create index dm_automation_events_sender_idx
  on dm_automation_events (user_id, sender_id, created_at desc);
create index dm_automation_events_user_created_idx
  on dm_automation_events (user_id, created_at desc);

-- ── Follow gate (reel_automations.follow_gate) — per-person flow state ───────
-- status doubles as the link-delivery lock (conditional UPDATE, winner sends).
create table follow_gate_flows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  automation_id uuid not null references reel_automations(id) on delete cascade,
  sender_id text not null,                -- Instagram-scoped id
  comment_id text,
  status text not null default 'awaiting_follow'
    check (status in ('awaiting_follow', 'sending_link', 'link_sent')),
  attempts integer not null default 0,
  last_attempt_at timestamptz,
  link_sent_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (automation_id, sender_id)
);
alter table follow_gate_flows enable row level security;
create policy "Users can read own follow gate flows"
  on follow_gate_flows for select using (auth.uid() = user_id);
create index follow_gate_flows_sender_idx
  on follow_gate_flows (user_id, sender_id, updated_at desc);

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Publishing — cross-post one upload to IG/FB/TikTok/YouTube.                ║
-- ║ social_connections token columns are SERVER-ONLY (column grants below).    ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
create table social_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  platform text not null
    check (platform in ('instagram', 'facebook', 'tiktok', 'youtube', 'threads')),
  account_id text not null,
  account_name text,
  account_username text,
  avatar_url text,
  access_token text,                       -- SERVER ONLY
  refresh_token text,                      -- SERVER ONLY
  token_expires_at timestamptz,
  token_status text not null default 'active',
  scopes text,
  is_active boolean not null default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (user_id, platform, account_id)
);

alter table social_connections enable row level security;
create policy "Users can read own connections"
  on social_connections for select using (auth.uid() = user_id);
create policy "Users can update own connections"
  on social_connections for update
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users can delete own connections"
  on social_connections for delete using (auth.uid() = user_id);
create index social_connections_user_platform_idx
  on social_connections (user_id, platform);

-- Browser roles: metadata only, never the token columns.
revoke all on table social_connections from anon, authenticated;
grant select (id, user_id, platform, account_id, account_name, account_username,
              avatar_url, token_status, token_expires_at, scopes, is_active,
              created_at, updated_at)
  on social_connections to authenticated;
grant update (is_active) on social_connections to authenticated;
grant delete on table social_connections to authenticated;

-- ── ig_connections — multi-account research credentials (X4) ─────────────────
-- One row per connected IG *research* account; the active one (pointed at by
-- profiles.active_ig_connection_id) drives Business Discovery / sync / insights /
-- auto-reply. Back-compatible with the legacy single profiles.ig_* credential —
-- the app fail-opens to profiles when there's no active connection. Token
-- columns follow the H3 posture: revoked from browser roles, service-role only.
create table ig_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  ig_user_id text not null,
  username text,
  display_name text,
  avatar_url text,
  access_token text,                       -- SERVER ONLY
  token_expires_at timestamptz,
  token_status text not null default 'active',
  token_refreshed_at timestamptz,
  fb_page_id text,
  fb_page_name text,
  fb_page_access_token text,               -- SERVER ONLY
  webhook_subscribed_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (user_id, ig_user_id)
);
alter table ig_connections enable row level security;
create policy "Users can read own ig connections"
  on ig_connections for select using (auth.uid() = user_id);
create index ig_connections_user_idx on ig_connections (user_id);
revoke all on table ig_connections from anon, authenticated;
grant select (id, user_id, ig_user_id, username, display_name, avatar_url,
              token_status, token_expires_at, token_refreshed_at,
              fb_page_id, fb_page_name, webhook_subscribed_at,
              is_active, created_at, updated_at)
  on ig_connections to authenticated;

alter table profiles
  add column if not exists active_ig_connection_id uuid
    references ig_connections(id) on delete set null;
grant select (active_ig_connection_id) on profiles to authenticated;

create table publish_posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  title text,
  caption text,
  hashtags text,
  video_path text,                         -- legacy single-video R2 key; null for image/carousel posts
  thumbnail_path text,
  duration_seconds integer,
  status text not null default 'draft'
    check (status in ('draft', 'scheduled', 'publishing', 'done', 'partial', 'failed')),
  media_kind text not null default 'video'
    check (media_kind in ('video', 'image', 'carousel')),
  cover_index integer not null default 0,  -- carousel cover slide (TikTok photo_cover_index)
  cover_ms integer,                        -- video cover frame in ms (Instagram thumb_offset)
  scheduled_at timestamptz,                -- null = publish immediately
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table publish_posts enable row level security;
create policy "Users can manage own posts"
  on publish_posts for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index publish_posts_user_created_idx on publish_posts (user_id, created_at desc);
create index publish_posts_due_idx on publish_posts (status, scheduled_at);

-- One row per slide, ordered by `position`. The source of truth for a post's
-- media since 20260822021155 (photos + carousels); `video_path` above is the
-- legacy single-video column, kept populated for pre-existing posts.
create table publish_media (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references publish_posts(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  position integer not null,               -- 0-based; slide 0 is the single-media fallback
  kind text not null check (kind in ('image', 'video')),
  storage_path text not null,              -- Cloudflare R2 object key
  mime_type text not null,
  byte_size bigint,
  width integer,
  height integer,
  duration_seconds numeric,
  alt_text text,                           -- IG alt_text / FB alt_text_custom
  created_at timestamptz not null default now(),
  unique (post_id, position)
);
alter table publish_media enable row level security;
create policy "Users can manage own publish media"
  on publish_media for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index publish_media_post_idx on publish_media (post_id, position);

create table publish_jobs (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references publish_posts(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  connection_id uuid references social_connections(id) on delete set null,
  platform text not null
    check (platform in ('instagram', 'facebook', 'tiktok', 'youtube', 'threads')),
  privacy text not null default 'public',
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'published', 'failed')),
  remote_id text,
  remote_url text,
  error_message text,
  attempts integer not null default 0,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  caption text,
  platform_options jsonb                   -- per-platform composer choices (TikTok compliance panel); null elsewhere
);
alter table publish_jobs enable row level security;
create policy "Users can read own jobs"
  on publish_jobs for select using (auth.uid() = user_id);
create index publish_jobs_post_idx on publish_jobs (post_id);
create index publish_jobs_user_status_idx on publish_jobs (user_id, status);
-- Idempotency: never double-post a target. Keyed on platform, not connection_id
-- — IG/FB keep their credentials on `profiles`, so connection_id is NULL for
-- both and NULLs are distinct in a unique constraint (fixed 20260822021155).
create unique index publish_jobs_post_platform_key on publish_jobs (post_id, platform);

-- ── YouTube auto-reply (comment keyword → public reply) ──────────────────────
create table youtube_automations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  connection_id uuid references social_connections(id) on delete set null,
  video_id text not null,
  video_title text,
  keywords text[] not null,
  match_mode text not null default 'contains'
    check (match_mode in ('contains', 'exact', 'any')),
  public_reply_templates text[] not null default '{}'::text[],
  is_active boolean not null default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (user_id, video_id)
);
alter table youtube_automations enable row level security;
create policy "Users can manage own youtube automations"
  on youtube_automations for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table youtube_automation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  automation_id uuid references youtube_automations(id) on delete set null,
  comment_id text not null unique,         -- idempotency lock
  video_id text,
  comment_text text,
  commenter_name text,
  matched_keyword text,
  reply_status text not null default 'pending',
  reply_error text,
  created_at timestamptz default now(),
  processed_at timestamptz
);
alter table youtube_automation_events enable row level security;
create policy "Users can read own youtube automation events"
  on youtube_automation_events for select using (auth.uid() = user_id);
create index youtube_automation_events_user_created_idx
  on youtube_automation_events (user_id, created_at desc);

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Functions (RPCs)                                                           ║
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- Per-user fixed-window throttle for expensive actions. Atomically enforces the
-- quota and records the call. Returns allowed + seconds until the window resets.
create or replace function public.consume_user_action(
  p_user_id uuid,
  p_action text,
  p_limit integer,
  p_window_seconds integer
) returns table(allowed boolean, retry_after_seconds integer)
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_count int;
  v_window timestamptz;
  v_age numeric;
begin
  select call_count, window_start into v_count, v_window
  from user_action_usage
  where user_id = p_user_id and action = p_action
  for update;

  if not found then
    insert into user_action_usage(user_id, action, window_start, call_count)
      values (p_user_id, p_action, v_now, 0)
      on conflict (user_id, action) do nothing;
    v_count := 0; v_window := v_now;
  end if;

  v_age := extract(epoch from (v_now - v_window));
  if v_age >= p_window_seconds then
    v_count := 0; v_window := v_now;
  end if;

  if v_count + 1 > p_limit then
    return query select false, greatest(1, ceil(p_window_seconds - v_age)::int);
    return;
  end if;

  update user_action_usage
    set call_count = v_count + 1, window_start = v_window
    where user_id = p_user_id and action = p_action;

  return query select true, 0;
end;
$$;
grant execute on function public.consume_user_action(uuid, text, integer, integer)
  to authenticated, service_role;

-- Bulk metric refresh: apply a whole batch of reel metrics in one statement.
-- SECURITY INVOKER + auth.uid() predicate => runs under the caller's RLS.
create or replace function public.bulk_update_tracked_reel_metrics(
  p_account_id uuid,
  p_rows jsonb
) returns integer
  language plpgsql
  security invoker
  set search_path = public
as $$
declare
  v_count integer;
begin
  with updated as (
    update tracked_reels t
    set view_count = coalesce((r->>'view_count')::bigint, 0),
        like_count = coalesce((r->>'like_count')::bigint, 0),
        comment_count = coalesce((r->>'comment_count')::bigint, 0),
        thumbnail_url = r->>'thumbnail_url'
    from jsonb_array_elements(p_rows) as r
    where t.user_id = auth.uid()
      and t.account_id = p_account_id
      and t.ig_media_id = (r->>'ig_media_id')
    returning 1
  )
  select count(*) into v_count from updated;
  return v_count;
end;
$$;
grant execute on function public.bulk_update_tracked_reel_metrics(uuid, jsonb)
  to authenticated;

-- Cross-user thumbnail propagation: pushes a freshly-fetched thumbnail_url to
-- EVERY user's copy of a reel (matched by ig_media_id, no ownership check), so
-- expired signed CDN URLs get healed for all trackers of an account, not just
-- whoever triggered the fetch. Service-role only for that reason.
create or replace function bulk_propagate_reel_thumbnails(p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count integer;
begin
  with updated as (
    update tracked_reels t
    set thumbnail_url = r->>'thumbnail_url'
    from jsonb_array_elements(p_rows) as r
    where t.ig_media_id = (r->>'ig_media_id')
      and r->>'thumbnail_url' is not null
      and t.thumbnail_url is distinct from (r->>'thumbnail_url')
    returning 1
  )
  select count(*) into v_count from updated;
  return v_count;
end;
$$;
revoke all on function bulk_propagate_reel_thumbnails(jsonb) from public, authenticated, anon;
grant execute on function bulk_propagate_reel_thumbnails(jsonb) to service_role;

-- Meta API token-bucket limiter: circuit breaker + app-wide budget + per-user
-- hourly window, enforced atomically. Server-only (service_role).
create or replace function public.consume_meta_quota(
  p_user_id uuid,
  p_cost integer,
  p_capacity numeric,
  p_refill_per_sec numeric,
  p_user_cap integer
) returns table(allowed boolean, retry_after_seconds integer, reason text)
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_tokens numeric;
  v_bucket_at timestamptz;
  v_throttled timestamptz;
  v_hourly_budget numeric;
  v_capacity numeric;
  v_refill numeric;
  v_elapsed numeric;
  v_user_count int;
  v_user_window timestamptz;
  v_window_age numeric;
begin
  -- Lock the singleton limiter row (create it on first use).
  select tokens, bucket_updated_at, throttled_until, hourly_budget
    into v_tokens, v_bucket_at, v_throttled, v_hourly_budget
  from meta_api_limiter where id = 1 for update;

  if not found then
    insert into meta_api_limiter(id, tokens, bucket_updated_at)
      values (1, p_capacity, v_now)
      on conflict (id) do nothing;
    v_tokens := p_capacity; v_bucket_at := v_now; v_throttled := null;
    v_hourly_budget := null;
  end if;

  -- Effective capacity: stored dynamic budget when set, else the caller default.
  -- Refill tracks capacity so a full bucket always refills in one hour.
  v_capacity := coalesce(nullif(v_hourly_budget, 0), p_capacity);
  v_refill := v_capacity / 3600.0;

  -- 1) Circuit breaker — short-circuit while Meta is (or may be) blocking us.
  if v_throttled is not null and v_throttled > v_now then
    return query select false,
      greatest(1, ceil(extract(epoch from (v_throttled - v_now)))::int),
      'circuit_open'::text;
    return;
  end if;

  -- 2) Refill the app-wide token bucket from elapsed time.
  v_elapsed := greatest(0, extract(epoch from (v_now - v_bucket_at)));
  v_tokens := least(v_capacity, v_tokens + v_elapsed * v_refill);

  -- 3) Per-user fixed hourly window.
  select call_count, window_start into v_user_count, v_user_window
  from meta_api_user_usage where user_id = p_user_id for update;

  if not found then
    insert into meta_api_user_usage(user_id, window_start, call_count)
      values (p_user_id, v_now, 0)
      on conflict (user_id) do nothing;
    v_user_count := 0; v_user_window := v_now;
  end if;

  v_window_age := extract(epoch from (v_now - v_user_window));
  if v_window_age >= 3600 then
    v_user_count := 0; v_user_window := v_now;
  end if;

  if v_user_count + p_cost > p_user_cap then
    update meta_api_limiter
      set tokens = v_tokens, bucket_updated_at = v_now, updated_at = v_now
      where id = 1;
    return query select false,
      greatest(1, ceil(3600 - v_window_age)::int), 'user_quota'::text;
    return;
  end if;

  -- 4) App-wide budget (token bucket).
  if v_tokens < p_cost then
    update meta_api_limiter
      set tokens = v_tokens, bucket_updated_at = v_now, updated_at = v_now
      where id = 1;
    return query select false,
      greatest(1, ceil((p_cost - v_tokens) / nullif(v_refill, 0))::int),
      'app_budget'::text;
    return;
  end if;

  -- Allowed: spend a token and record the user's call.
  update meta_api_limiter
    set tokens = v_tokens - p_cost, bucket_updated_at = v_now, updated_at = v_now
    where id = 1;

  update meta_api_user_usage
    set call_count = v_user_count + p_cost, window_start = v_user_window
    where user_id = p_user_id;

  return query select true, 0, 'ok'::text;
end;
$$;
grant execute on function
  public.consume_meta_quota(uuid, integer, numeric, numeric, integer)
  to service_role;

-- Set the dynamic app-wide budget (called by the refresh cron with a value
-- scaled to the live connected-user count).
create or replace function public.set_meta_hourly_budget(p_budget numeric)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  update meta_api_limiter
    set hourly_budget = greatest(1, p_budget), updated_at = now()
  where id = 1;
end;
$$;
grant execute on function public.set_meta_hourly_budget(numeric) to service_role;

-- Record Meta's reported app-usage % (from response headers).
create or replace function public.record_meta_usage(p_usage integer)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  update meta_api_limiter
    set app_usage_pct = p_usage, app_usage_at = now(), updated_at = now()
  where id = 1;
end;
$$;
grant execute on function public.record_meta_usage(integer) to service_role;

-- Trip the circuit breaker for p_seconds (Meta hard-throttled us).
create or replace function public.trip_meta_circuit(
  p_seconds integer,
  p_usage integer default null
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  update meta_api_limiter
    set throttled_until = greatest(coalesce(throttled_until, now()),
                                   now() + make_interval(secs => greatest(1, p_seconds))),
        tokens = 0,
        bucket_updated_at = now(),
        app_usage_pct = coalesce(p_usage, app_usage_pct),
        app_usage_at = case when p_usage is not null then now() else app_usage_at end,
        updated_at = now()
  where id = 1;
end;
$$;
grant execute on function public.trip_meta_circuit(integer, integer) to service_role;

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Instrumentation (L5) — event + AI-usage logs. Service-role only (RLS on,   ║
-- ║ no policies). Written via lib/analytics/track.ts; derived metrics are      ║
-- ║ plain SQL views in migration 20260703c_instrumentation_views.sql.          ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
create table app_events (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  event text not null,
  props jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index app_events_user_event_idx on app_events (user_id, event, created_at desc);
create index app_events_event_time_idx on app_events (event, created_at desc);
alter table app_events enable row level security;  -- no policies: service-role only

create table ai_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  action text not null,                 -- 'script' | 'growth_notes'
  provider text not null,               -- 'nvidia' | 'anthropic'
  model text not null,
  input_tokens int,
  output_tokens int,
  created_at timestamptz not null default now()
);
create index ai_usage_user_time_idx on ai_usage (user_id, created_at desc);
alter table ai_usage enable row level security;  -- no policies: service-role only

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Durable job queue (H1 / V4)                                               ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
-- Worked by /api/cron/run-jobs. Producers: scheduled publishing, post-sync
-- auto-transcribe, weekly digest fan-out. Service-role only (RLS on, no
-- policies); claim_jobs is the atomic `for update skip locked` claim.
create table jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null,                     -- 'publish_post' | 'transcribe_reel' | 'send_digest'
  payload jsonb not null default '{}',
  user_id uuid references profiles(id) on delete cascade,
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  max_attempts int not null default 5,
  locked_at timestamptz,
  locked_by text,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed')),
  last_error text,
  dedup_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table jobs enable row level security;  -- no policies: service-role only
create index jobs_due_idx on jobs (status, run_at)
  where status in ('queued', 'running');
create unique index jobs_dedup_active_idx on jobs (dedup_key)
  where dedup_key is not null and status in ('queued', 'running');
-- Backs the stranded-job self-heal scan (app/api/cron/refresh-snapshots/route.ts),
-- which looks for refresh_snapshot jobs stuck in `failed`.
create index jobs_refresh_status_idx on jobs (kind, status, run_at)
  where kind = 'refresh_snapshot' and status in ('queued', 'running', 'failed');
-- Maps jobs back to accounts by `refresh:<username>`; the unique index above is
-- partial over queued/running only, so it can't serve the failed rows.
create index jobs_refresh_dedup_key_idx on jobs (dedup_key)
  where kind = 'refresh_snapshot' and dedup_key is not null;

create or replace function claim_jobs(
  p_worker text,
  p_kinds text[],
  p_limit int,
  p_lock_timeout_seconds int default 600
) returns setof jobs
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update jobs j
    set status = 'running',
        locked_at = now(),
        locked_by = p_worker,
        attempts = j.attempts + 1,
        updated_at = now()
  where j.id in (
    select id from jobs c
    where c.kind = any(p_kinds)
      and (
        (c.status = 'queued' and c.run_at <= now())
        or (
          c.status = 'running'
          and c.locked_at < now() - make_interval(secs => p_lock_timeout_seconds)
        )
      )
    order by c.run_at
    for update skip locked
    limit greatest(1, p_limit)
  )
  returning j.*;
end;
$$;
revoke all on function claim_jobs(text, text[], int, int) from public, anon, authenticated;
grant execute on function claim_jobs(text, text[], int, int) to service_role;

-- Derived analytics views (L5). security_invoker=on so the querying role's RLS
-- applies (authenticated → 0 rows; service-role/SQL editor → all); browser access
-- revoked. See migration 20260703c_instrumentation_views.sql for full notes.
create or replace view wlc_weekly as
with research as (
  select user_id, created_at from app_events
  where event in ('feed_synced', 'transcript_ready')
),
output as (
  select user_id, created_at from app_events
  where event = 'script_generated'
     or (event = 'publish_job_finished' and props->>'status' = 'success')
)
select date_trunc('week', r.created_at) as week, count(distinct r.user_id) as loop_completers
from research r
where exists (
  select 1 from output o
  where o.user_id = r.user_id
    and o.created_at >= r.created_at
    and o.created_at < r.created_at + interval '7 days'
)
group by 1 order by 1;

create or replace view activation_funnel as
select
  user_id,
  min(created_at) filter (where event = 'signed_up')       as signed_up_at,
  min(created_at) filter (where event = 'ig_connected')     as ig_connected_at,
  min(created_at) filter (where event = 'account_added')    as account_added_at,
  min(created_at) filter (where event = 'feed_synced')      as feed_synced_at,
  min(created_at) filter (where event = 'script_generated') as first_script_at,
  min(created_at) filter (where event = 'script_generated')
    - min(created_at) filter (where event = 'signed_up')    as time_to_first_script,
  (min(created_at) filter (where event = 'script_generated')
    - min(created_at) filter (where event = 'signed_up')) < interval '10 minutes' as met_sla
from app_events group by user_id;

create or replace view retention_cohorts as
with signup as (
  select user_id, date_trunc('week', min(created_at)) as cohort_week
  from app_events where event = 'signed_up' group by user_id
),
activity as (
  select distinct user_id, date_trunc('week', created_at) as active_week from app_events
)
select s.cohort_week, a.active_week, count(distinct a.user_id) as active_users
from signup s join activity a on a.user_id = s.user_id
group by 1, 2 order by 1, 2;

create or replace view publish_success_weekly as
select
  date_trunc('week', created_at) as week,
  props->>'platform' as platform,
  count(*) filter (where props->>'status' = 'success') as succeeded,
  count(*) as total,
  round(count(*) filter (where props->>'status' = 'success')::numeric
        / nullif(count(*), 0), 3) as success_rate
from app_events where event = 'publish_job_finished'
group by 1, 2 order by 1, 2;

create or replace view ai_cost_per_user as
select
  user_id,
  count(*) as calls,
  sum(coalesce(input_tokens, 0))  as input_tokens,
  sum(coalesce(output_tokens, 0)) as output_tokens,
  round(sum(
    case
      when model like 'claude-haiku%'  then coalesce(input_tokens,0)/1e6*1.0 + coalesce(output_tokens,0)/1e6*5.0
      when model like 'claude-sonnet%' then coalesce(input_tokens,0)/1e6*3.0 + coalesce(output_tokens,0)/1e6*15.0
      else 0
    end
  )::numeric, 4) as est_usd
from ai_usage group by user_id order by est_usd desc;

alter view wlc_weekly             set (security_invoker = on);
alter view activation_funnel      set (security_invoker = on);
alter view retention_cohorts      set (security_invoker = on);
alter view publish_success_weekly set (security_invoker = on);
alter view ai_cost_per_user       set (security_invoker = on);
revoke all on wlc_weekly, activation_funnel, retention_cohorts,
              publish_success_weekly, ai_cost_per_user
  from anon, authenticated;

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Billing (L6/B1) — see migration 20260703d_billing.sql for full notes.      ║
-- ║ subscriptions is written ONLY by the Stripe webhook (service-role); owners  ║
-- ║ may read but never write their row. user_monthly_usage + the RPC enforce    ║
-- ║ per-tier monthly quotas (scripts/transcripts).                              ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
create table subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  stripe_customer_id text,
  stripe_subscription_id text,
  tier text not null default 'free',
  status text not null default 'inactive',
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now(),
  custom_entitlements jsonb,           -- tier='custom' limits, set by the Stripe webhook
                                       -- (lib/billing/custom-pricing.ts); overrides ENTITLEMENTS
  -- Deferred plan change (20260729120000): the plan that takes over at the NEXT
  -- renewal. Mirrors the Stripe Subscription Schedule; never gates access — the
  -- columns above still describe what the user can do today.
  stripe_schedule_id text,
  pending_tier text,
  pending_effective_at timestamptz,
  pending_price_aed int,               -- legacy: AED only, MAJOR units (superseded below)
  pending_custom_entitlements jsonb,
  -- Billing dimensions (20260809080100). stripe_price_id records the EXACT price
  -- a subscriber is on, not just their tier — that is what makes grandfathering
  -- answerable and what the price-migration job selects on. currency/interval are
  -- locked by Stripe for a subscription's lifetime, so every price quoted to this
  -- subscriber must be resolved in the currency recorded here.
  stripe_price_id text,
  billing_currency text,
  billing_interval text,
  trial_ends_at timestamptz,
  trial_used_at timestamptz,           -- trials are once per customer, enforced by us
  pending_price_id text,
  pending_amount_minor int,
  pending_currency text,
  pending_interval text
);
create index subscriptions_stripe_customer_idx on subscriptions (stripe_customer_id);
create index subscriptions_price_idx on subscriptions (stripe_price_id);

alter table subscriptions enable row level security;
create policy "Users can read own subscription"
  on subscriptions for select using (auth.uid() = user_id);
revoke all on table subscriptions from anon, authenticated;
grant select on table subscriptions to authenticated;

create table user_monthly_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  period_month date not null,
  call_count int not null default 0,
  primary key (user_id, action, period_month)
);
alter table user_monthly_usage enable row level security;  -- no policies: RPC-only

create or replace function consume_user_action_monthly(
  p_user_id uuid,
  p_action text,
  p_limit int
) returns table(allowed boolean, used int, remaining int, period_end timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_period date := date_trunc('month', now() at time zone 'utc')::date;
  v_end timestamptz := ((v_period + interval '1 month')::timestamp at time zone 'utc');
  v_count int;
begin
  select call_count into v_count
  from user_monthly_usage
  where user_id = p_user_id and action = p_action and period_month = v_period
  for update;

  if not found then
    insert into user_monthly_usage(user_id, action, period_month, call_count)
      values (p_user_id, p_action, v_period, 0)
      on conflict (user_id, action, period_month) do nothing;
    v_count := 0;
  end if;

  if p_limit >= 0 and v_count + 1 > p_limit then
    return query select false, v_count, 0, v_end;
    return;
  end if;

  update user_monthly_usage
    set call_count = v_count + 1
    where user_id = p_user_id and action = p_action and period_month = v_period;

  return query select
    true,
    v_count + 1,
    case when p_limit < 0 then -1 else greatest(0, p_limit - (v_count + 1)) end,
    v_end;
end;
$$;
revoke execute on function consume_user_action_monthly(uuid, text, int) from public, anon;
grant execute on function consume_user_action_monthly(uuid, text, int)
  to authenticated, service_role;

-- billing_events — Stripe webhook idempotency + event log (see migration
-- 20260724101832_billing_events.sql). One row per fully-processed Stripe event id;
-- the webhook dedupes on it. Service-role write only; RLS on, no policies, no
-- anon/authenticated grants.
create table billing_events (
  id text primary key,                       -- Stripe event id (evt_…)
  type text not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz                    -- set once the handler completes
);
create index billing_events_received_idx on billing_events (received_at desc);
alter table billing_events enable row level security;  -- no policies: webhook-only
revoke all on table billing_events from anon, authenticated;

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Plan catalog — admin-managed plans, prices, copy and promotions.          ║
-- ║ See migration 20260809080000_plan_catalog.sql for the full notes.         ║
-- ║ Source of truth for what a plan costs, grants and is called; the hardcoded ║
-- ║ constants in lib/billing/ survive only as the fail-open fallback.          ║
-- ║ Service-role only throughout: RLS on with NO policies (app_settings        ║
-- ║ pattern) — draft plans and historical prices must never reach the browser. ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
create table plans (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,                 -- stored in subscriptions.tier
  kind text not null default 'fixed' check (kind in ('free', 'fixed', 'custom')),
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  sort_order int not null default 100,       -- card order + fallback upgrade ladder
  entitlements jsonb not null,               -- Entitlements shape (coerceEntitlements)
  trial_days int not null default 0,
  default_currency text not null default 'aed',
  stripe_product_id text,                    -- for coupon applies_to.products
  admin_grant boolean not null default false, -- the plan profiles.is_admin resolves to
  custom_pricing jsonb,                      -- build-your-own rate card (kind='custom')
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index plans_visible_idx on plans (status, sort_order);
create unique index plans_admin_grant_idx on plans (admin_grant) where admin_grant;

create table plan_copy (
  plan_id uuid not null references plans(id) on delete cascade,
  locale text not null check (locale in ('en', 'ar')),
  name text not null,
  tagline text not null default '',
  highlights jsonb not null default '[]'::jsonb,   -- string[]
  badge text,
  primary key (plan_id, locale)
);

-- One row = one Stripe Price. A price EDIT mints a new Price + row and demotes
-- the old one (is_current=false, archived_at still null) — old rows are kept
-- forever because they are how a grandfathered subscriber's price still resolves
-- to their plan.
create table plan_prices (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references plans(id) on delete cascade,
  interval text not null default 'month' check (interval in ('month', 'year')),
  currency text not null default 'aed' check (currency in ('aed', 'sar', 'usd')),
  unit_amount int not null check (unit_amount >= 0),          -- MINOR units
  compare_at_amount int check (compare_at_amount is null or compare_at_amount > unit_amount),
  sale_ends_at timestamptz,
  reverts_to_price_id uuid references plan_prices(id) on delete set null,
  stripe_price_id text not null unique,
  is_current boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index plan_prices_current_idx
  on plan_prices (plan_id, interval, currency) where is_current;
create index plan_prices_lookup_idx on plan_prices (stripe_price_id);
create index plan_prices_plan_idx on plan_prices (plan_id);

-- Mirror of Stripe coupons + promotion codes; Stripe stays the source of truth
-- for redemption.
create table plan_promotions (
  id uuid primary key default gen_random_uuid(),
  stripe_coupon_id text not null,
  stripe_promotion_code_id text,
  code text,
  percent_off numeric(5, 2),
  amount_off int,
  amount_off_currency text,
  duration text not null default 'once' check (duration in ('once', 'repeating', 'forever')),
  duration_in_months int,
  max_redemptions int,
  times_redeemed int not null default 0,
  redeem_by timestamptz,
  first_time_only boolean not null default false,
  minimum_amount int,
  minimum_amount_currency text,
  applies_to_plan_ids uuid[] not null default '{}',   -- empty = every plan
  active boolean not null default true,
  last_synced_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index plan_promotions_active_idx on plan_promotions (active, created_at desc);

-- "Move the N subscribers still on the old price", applied at each subscriber's
-- own next renewal after a notice period. One target row per subscriber so a
-- partial failure is per-user, not per-batch.
create table plan_price_migrations (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references plans(id) on delete cascade,
  from_price_id uuid references plan_prices(id) on delete set null,
  to_price_id uuid not null references plan_prices(id) on delete cascade,
  notice_days int not null default 30,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'done', 'cancelled')),
  total int not null default 0,
  succeeded int not null default 0,
  failed int not null default 0,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create table plan_price_migration_targets (
  migration_id uuid not null references plan_price_migrations(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'notified', 'scheduled', 'failed', 'skipped')),
  effective_at timestamptz,
  error text,
  updated_at timestamptz not null default now(),
  primary key (migration_id, user_id)
);

alter table plans enable row level security;
alter table plan_copy enable row level security;
alter table plan_prices enable row level security;
alter table plan_promotions enable row level security;
alter table plan_price_migrations enable row level security;
alter table plan_price_migration_targets enable row level security;
revoke all on table plans from anon, authenticated;
revoke all on table plan_copy from anon, authenticated;
revoke all on table plan_prices from anon, authenticated;
revoke all on table plan_promotions from anon, authenticated;
revoke all on table plan_price_migrations from anon, authenticated;
revoke all on table plan_price_migration_targets from anon, authenticated;

-- ── outperforming_feed — relative "Outperforming" ranking (W3/V5) ────────────
-- Ranks a user's feed by a follower-normalized relative score so small-niche
-- accounts surface, and returns each reel's ratio vs its account's median.
-- security invoker → RLS scopes every read to the caller.
create or replace function outperforming_feed(
  p_user_id uuid,
  p_account uuid default null,
  p_group_ids uuid[] default null,
  p_status text default 'new',
  p_q text default null,
  p_limit int default 10,
  p_offset int default 0
)
returns table (
  id uuid, caption text, ig_permalink text, thumbnail_url text,
  view_count bigint, like_count bigint, comment_count bigint,
  viral_score numeric, is_worked_on boolean, posted_at timestamptz,
  transcript_status text, is_discarded boolean, is_favorite boolean,
  ig_username text, display_name text, avatar_url text,
  followers_count int, relative_score numeric, account_median numeric,
  outperform_ratio numeric, total_count bigint
)
language sql stable security invoker set search_path = public
as $$
  with acct_median as (
    select tr.account_id,
           (percentile_cont(0.5) within group (order by tr.viral_score))::numeric as med
    from tracked_reels tr
    where tr.user_id = p_user_id and tr.is_discarded = false
    group by tr.account_id
  ),
  filtered as (
    select r.id, r.caption, r.ig_permalink, r.thumbnail_url, r.view_count,
           r.like_count, r.comment_count, r.viral_score, r.is_worked_on,
           r.posted_at, r.transcript_status, r.is_discarded, r.is_favorite,
           r.account_id,
           ia.ig_username, ia.display_name, ia.avatar_url, ia.followers_count
    from tracked_reels r
    join inspiration_accounts ia
      on ia.id = r.account_id and ia.is_active = true
    where r.user_id = p_user_id
      and (p_account is null or r.account_id = p_account)
      and (p_group_ids is null or r.account_id = any(p_group_ids))
      and (
        (p_status = 'discarded' and r.is_discarded = true)
        or (p_status <> 'discarded' and r.is_discarded = false and (
              p_status = 'all'
              or (p_status = 'new' and r.is_worked_on = false)
              or (p_status = 'worked' and r.is_worked_on = true)
              or (p_status = 'favorites' and r.is_favorite = true)
        ))
      )
      and (p_q is null or p_q = '' or r.caption ilike '%' || p_q || '%')
  ),
  scored as (
    select f.*,
           f.viral_score / greatest(coalesce(f.followers_count, 0), 1000) as relative_score,
           am.med as account_median,
           case when am.med is null or am.med = 0 then null
                else round(f.viral_score / am.med, 2) end as outperform_ratio
    from filtered f
    left join acct_median am on am.account_id = f.account_id
  )
  select id, caption, ig_permalink, thumbnail_url, view_count, like_count,
         comment_count, viral_score, is_worked_on, posted_at, transcript_status,
         is_discarded, is_favorite, ig_username, display_name, avatar_url,
         followers_count, relative_score, account_median, outperform_ratio,
         count(*) over() as total_count
  from scored
  order by relative_score desc nulls last, viral_score desc nulls last
  limit p_limit offset p_offset;
$$;
revoke execute on function outperforming_feed(uuid, uuid, uuid[], text, text, int, int) from anon;
grant execute on function outperforming_feed(uuid, uuid, uuid[], text, text, int, int) to authenticated;

-- Exact, full-set aggregates for ONE tracked account (the dossier at
-- /dashboard/accounts/[id]). After a full-history archive an account can hold
-- 2,000+ reels: pulling them all through PostgREST to take a median would
-- serialize megabytes per page load, and a median over a truncated window is
-- simply wrong. percentile_cont in Postgres is the only honest way to get it.
-- security invoker → RLS scopes every read to the caller; p_user_id is still
-- explicit so the planner uses the (user_id, …) indexes.
create or replace function account_insights(
  p_user_id uuid,
  p_account_id uuid
)
returns table (
  reels_total bigint, reels_discarded bigint, reels_favorite bigint, reels_worked bigint,
  views_total bigint, likes_total bigint, comments_total bigint,
  views_median numeric, views_avg numeric, views_p90 numeric, views_max bigint,
  likes_median numeric, comments_median numeric,
  viral_median numeric, viral_p90 numeric, viral_max numeric,
  first_posted_at timestamptz, last_posted_at timestamptz, first_tracked_at timestamptz,
  transcripts_ready bigint, transcripts_failed bigint, transcripts_pending bigint,
  posting_days bigint, scripts_generated bigint, hooks_saved bigint
)
language sql stable security invoker set search_path = public
as $$
  with mine as (
    select r.* from tracked_reels r
    where r.user_id = p_user_id and r.account_id = p_account_id
  ),
  -- Discarded reels count toward "what you did with this account" but must not
  -- pollute the performance stats, so every metric below reads from `kept`.
  kept as (select * from mine where is_discarded = false)
  select
    (select count(*) from kept),
    (select count(*) from mine where is_discarded = true),
    (select count(*) from kept where is_favorite = true),
    (select count(*) from kept where is_worked_on = true),
    (select coalesce(sum(view_count), 0) from kept),
    (select coalesce(sum(like_count), 0) from kept),
    (select coalesce(sum(comment_count), 0) from kept),
    (select (percentile_cont(0.5) within group (order by view_count))::numeric from kept),
    (select avg(view_count)::numeric from kept),
    (select (percentile_cont(0.9) within group (order by view_count))::numeric from kept),
    (select max(view_count) from kept),
    (select (percentile_cont(0.5) within group (order by like_count))::numeric from kept),
    (select (percentile_cont(0.5) within group (order by comment_count))::numeric from kept),
    (select (percentile_cont(0.5) within group (order by viral_score))::numeric from kept),
    (select (percentile_cont(0.9) within group (order by viral_score))::numeric from kept),
    (select max(viral_score) from kept),
    (select min(posted_at) from kept),
    (select max(posted_at) from kept),
    (select min(created_at) from mine),
    (select count(*) from kept where transcript_status = 'ready'),
    (select count(*) from kept where transcript_status = 'failed'),
    (select count(*) from kept where transcript_status = 'pending'),
    (select count(distinct date(posted_at)) from kept where posted_at is not null),
    -- Lower bounds, both: generated_scripts.reel_id and saved_hooks.reel_id are
    -- `on delete set null`, so a script whose source reel was removed no longer
    -- points anywhere.
    (select count(*) from generated_scripts g
      where g.user_id = p_user_id and g.reel_id in (select id from mine)),
    (select count(*) from saved_hooks h
      where h.user_id = p_user_id and h.reel_id in (select id from mine));
$$;
revoke execute on function account_insights(uuid, uuid) from anon;
grant execute on function account_insights(uuid, uuid) to authenticated;

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Storage — public bucket for cached IG media.                               ║
-- ║                                                                            ║
-- ║ NOTE: the `publish-media` bucket below is SUPERSEDED and unused. Publish    ║
-- ║ uploads (videos and images alike) go straight from the browser to a private ║
-- ║ Cloudflare R2 bucket via a presigned PUT — see lib/storage/r2.ts. It is     ║
-- ║ kept only so the canonical schema still matches production.                 ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
insert into storage.buckets (id, name, public)
  values ('publish-media', 'publish-media', false)
  on conflict (id) do nothing;

create policy "Users manage own publish-media objects"
  on storage.objects for all
  to authenticated
  using (
    bucket_id = 'publish-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'publish-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Public bucket holding OUR copy of every fetched IG avatar/thumbnail.
-- Instagram's signed CDN URLs expire (~7 days) and can't always be re-fetched
-- (Business Discovery only returns each account's most-recent media), so we
-- persist the bytes and serve never-expiring URLs from our own domain.
-- Written only by the service-role client; no storage.objects policies needed.
insert into storage.buckets (id, name, public)
  values ('ig-media', 'ig-media', true)
  on conflict (id) do nothing;

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Admin control dashboard — audit log, support notes, search indexes.        ║
-- ║ All service-role only (RLS on, no policies, browser grants revoked) and    ║
-- ║ reachable only behind the admin gate (lib/admin/auth.ts). See migrations   ║
-- ║ 20260714100000_admin_audit_log / 20260714100001_admin_notes /              ║
-- ║ 20260714100002_admin_search_indexes.                                       ║
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- Append-only audit trail: every mutating admin action writes one row.
create table admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references profiles(id),
  action text not null,
  target_type text not null,
  target_id text,
  payload jsonb not null default '{}'::jsonb,
  ip text,
  user_agent text,
  created_at timestamptz not null default now()
);
alter table admin_audit_log enable row level security;  -- no policies: service-role only
revoke all on table admin_audit_log from anon, authenticated;
create index admin_audit_log_created_idx on admin_audit_log (created_at desc);
create index admin_audit_log_target_idx on admin_audit_log (target_type, target_id);
create index admin_audit_log_admin_idx on admin_audit_log (admin_id, created_at desc);

-- Free-text support notes an admin can attach to a user.
create table admin_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  admin_id uuid not null references profiles(id),
  note text not null check (char_length(note) <= 4000),
  created_at timestamptz not null default now()
);
alter table admin_notes enable row level security;  -- no policies: service-role only
revoke all on table admin_notes from anon, authenticated;
create index admin_notes_user_idx on admin_notes (user_id, created_at desc);

-- Search indexes for the admin user directory (trigram username search + sort).
create extension if not exists pg_trgm;
create index profiles_username_trgm_idx on profiles using gin (username gin_trgm_ops);
create index profiles_created_at_idx on profiles (created_at desc);

-- Operational alert inbox behind /admin/notifications (migration
-- 20260821120000_admin_alerts.sql). Every alert the product raises is logged
-- here first and emailed second, so the record survives an unconfigured mailer,
-- a quiet-hours hold or a failed send. Routing preferences live in the
-- `admin_notifications` app_settings row; only the DECISION is stored per row.
create table admin_alerts (
  id uuid primary key default gen_random_uuid(),
  event text not null,                    -- catalog key, e.g. 'billing.dispute_opened'
  category text not null,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  title text not null,
  summary text,
  context jsonb not null default '{}'::jsonb,
  link text,                              -- relative admin path, e.g. '/admin/waitlist'
  dedupe_key text,                        -- folds a storm of one failure into one row
  repeat_count int not null default 1,
  last_seen_at timestamptz not null default now(),
  delivery text not null default 'pending'
    check (delivery in ('pending', 'emailed', 'digested', 'suppressed', 'dropped', 'failed')),
  delivery_reason text,
  emailed_at timestamptz,
  recipients text[] not null default '{}',
  read_at timestamptz,
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table admin_alerts enable row level security;  -- no policies: service-role only
revoke all on table admin_alerts from anon, authenticated;
create index admin_alerts_created_idx on admin_alerts (created_at desc);
create index admin_alerts_event_recent_idx on admin_alerts (event, created_at desc);
create index admin_alerts_pending_idx on admin_alerts (created_at) where delivery = 'pending';
create index admin_alerts_unread_idx on admin_alerts (created_at desc) where read_at is null;

-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Admin step-up authentication — the admin passphrase and the short-lived    ║
-- ║ elevations it grants (migration 20260821140000_admin_step_up_auth.sql).    ║
-- ║ `profiles.is_admin` says a person MAY administer; these say the request    ║
-- ║ in front of us really is that person, right now. Service-role only.        ║
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- One admin passphrase per admin: scrypt-hashed, separate from the account
-- password, plus brute-force state and the out-of-band enrollment ticket.
create table admin_credentials (
  user_id uuid primary key references profiles(id) on delete cascade,
  passphrase_hash text,                 -- "scrypt$N$r$p$<salt-b64>$<hash-b64>"; null while only invited
  passphrase_set_at timestamptz,
  failed_attempts int not null default 0,
  last_failed_at timestamptz,
  locked_until timestamptz,
  enrollment_hash text,                 -- sha256 of a one-time CLI-minted ticket
  enrollment_expires_at timestamptz,
  enrollment_created_at timestamptz,
  last_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table admin_credentials enable row level security;  -- no policies: service-role only
revoke all on table admin_credentials from anon, authenticated;

-- One row per live elevation. The cookie holds the token; only its hash lives here.
create table admin_sessions (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references profiles(id) on delete cascade,
  token_hash text not null unique,      -- sha256(hex) of the cookie token
  created_at timestamptz not null default now(),
  reauth_at timestamptz not null default now(),   -- last passphrase entry (critical-action window)
  last_seen_at timestamptz not null default now(),-- idle-timeout anchor
  expires_at timestamptz not null,                -- absolute deadline
  revoked_at timestamptz,
  revoked_reason text,
  ip text,
  user_agent text
);
alter table admin_sessions enable row level security;  -- no policies: service-role only
revoke all on table admin_sessions from anon, authenticated;
create index admin_sessions_admin_idx on admin_sessions (admin_id, created_at desc);
create index admin_sessions_expires_idx on admin_sessions (expires_at);

-- ── Flow builder ─────────────────────────────────────────────────────────────
-- Flow builder: multi-step Instagram conversations (messages, buttons, follow
-- gate, questions, files, emails, delays, conditions) started by a comment, a DM
-- or a story reply. See lib/flows.
--
-- The steps live in flows.definition; one flow_runs row is one person's trip
-- through a flow. The engine and the server actions write with the service role:
-- these rows send email and sign private files, so they must not be writable
-- around the plan limit and validation. Owners read their own rows.

create table flows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  name text not null,
  is_active boolean not null default false,
  trigger_type text not null default 'comment'
    check (trigger_type in ('comment', 'dm', 'story_reply')),
  ig_media_id text,                       -- comment trigger only; null = any reel
  media_caption text,
  media_permalink text,
  media_thumbnail_url text,
  keywords text[] not null default '{}',
  match_mode text not null default 'contains'
    check (match_mode in ('contains', 'exact', 'any')),
  public_reply_templates text[] not null default '{}',
  definition jsonb not null default '{"start": null, "nodes": []}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table flows enable row level security;
create policy "Users can read own flows"
  on flows for select using (auth.uid() = user_id);
create index flows_user_trigger_idx on flows (user_id, trigger_type);

-- People who went through a flow, with whatever the flow collected from them.
create table flow_contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  sender_id text not null,                -- Instagram-scoped id
  username text,
  name text,
  email text,
  phone text,
  tags text[] not null default '{}',
  fields jsonb not null default '{}'::jsonb,
  last_inbound_at timestamptz,            -- opens Meta's 24-hour messaging window
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, sender_id)
);
alter table flow_contacts enable row level security;
create policy "Users can read own flow contacts"
  on flow_contacts for select using (auth.uid() = user_id);

-- `version` is the lock: every step claims the run with a conditional UPDATE on
-- it, so a double tap or a redelivered webhook can never run a step twice.
create table flow_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  flow_id uuid not null references flows(id) on delete cascade,
  contact_id uuid references flow_contacts(id) on delete cascade,
  status text not null default 'running'
    check (status in ('running', 'waiting_tap', 'waiting_input', 'waiting_contact',
                      'waiting_delay', 'completed', 'failed', 'cancelled')),
  node_id text,                           -- the step it is waiting on
  version integer not null default 0,
  attempts integer not null default 0,
  resume_at timestamptz,
  comment_id text,
  comment_dm_used boolean not null default false,  -- Meta allows one DM per comment
  trigger_text text,
  last_tap text,
  last_tap_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
alter table flow_runs enable row level security;
create policy "Users can read own flow runs"
  on flow_runs for select using (auth.uid() = user_id);
create index flow_runs_contact_idx
  on flow_runs (contact_id, updated_at desc);
create index flow_runs_flow_idx on flow_runs (flow_id, created_at desc);
create index flow_runs_due_idx
  on flow_runs (resume_at) where status = 'waiting_delay';

create table flow_run_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  run_id uuid not null references flow_runs(id) on delete cascade,
  contact_id uuid references flow_contacts(id) on delete cascade,
  node_id text,
  node_type text not null,
  status text not null check (status in ('ok', 'waiting', 'failed')),
  detail text,
  created_at timestamptz not null default now()
);
alter table flow_run_events enable row level security;
create policy "Users can read own flow run events"
  on flow_run_events for select using (auth.uid() = user_id);
create index flow_run_events_run_idx on flow_run_events (run_id, created_at);
create index flow_run_events_contact_idx
  on flow_run_events (contact_id, node_type, created_at desc);

-- Webhook dedupe for messages and taps a flow handled. Service role only.
create table flow_inbound_events (
  event_id text primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table flow_inbound_events enable row level security;
revoke all on table flow_inbound_events from anon, authenticated;

-- Files a flow can send by DM or email. The engine signs `path` with the
-- service role, so it is pinned to the owner's own folder.
create table flow_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  name text not null,
  path text not null unique,
  mime_type text not null,
  size_bytes bigint not null,
  created_at timestamptz not null default now(),
  check (split_part(path, '/', 1) = user_id::text)
);
alter table flow_files enable row level security;
create policy "Users can read own flow files"
  on flow_files for select using (auth.uid() = user_id);

-- Comments answered by a flow share the comment log and its unique comment_id.
alter table automation_events
  add column if not exists flow_id uuid references flows(id) on delete set null;

insert into storage.buckets (id, name, public, file_size_limit)
  values ('flow-files', 'flow-files', false, 26214400)
  on conflict (id) do nothing;
create policy "Users manage own flow-files objects"
  on storage.objects for all
  to authenticated
  using (
    bucket_id = 'flow-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'flow-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ── Flow scheduler (pg_cron) ─────────────────────────────────────────────────
-- Wakes flows up after a "wait" step. Runs inside the database every minute and
-- only calls the app when a run is actually due, so an idle minute costs nothing.
--
-- The token is generated here and never leaves the database except in the call
-- itself; the app checks it back through verify_flow_worker_token().

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'flow_worker_token') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'flow_worker_token',
      'Authenticates pg_cron calls to /api/cron/run-flows'
    );
  end if;
end $$;

create or replace function public.verify_flow_worker_token(p_token text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from vault.decrypted_secrets
    where name = 'flow_worker_token' and decrypted_secret = p_token
  );
$$;
revoke execute on function public.verify_flow_worker_token(text) from public, anon, authenticated;
grant execute on function public.verify_flow_worker_token(text) to service_role;

select cron.schedule('run-flows', '* * * * *', $job$
  select net.http_post(
    url := 'https://app.reelspy.dev/api/cron/run-flows',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret from vault.decrypted_secrets where name = 'flow_worker_token'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 5000
  )
  where exists (
    select 1 from public.flow_runs
    where (status = 'waiting_delay' and resume_at <= now())
       or (status = 'running' and updated_at < now() - interval '10 minutes')
  );
$job$);

-- pg_cron logs every run and never cleans up after itself.
select cron.schedule('prune-cron-log', '30 3 * * *', $job$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
$job$);
