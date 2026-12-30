-- Flow builder: multi-step Instagram conversations (messages, buttons, follow
-- gate, questions, files, emails, delays, conditions) started by a comment, a DM
-- or a story reply. See lib/flows.
--
-- The steps live in flows.definition; one flow_runs row is one person's trip
-- through a flow. The engine and the server actions write with the service role:
-- these rows send email and sign private files, so they must not be writable
-- around the plan limit and validation. Owners read their own rows.

create table if not exists flows (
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
create index if not exists flows_user_trigger_idx on flows (user_id, trigger_type);

-- People who went through a flow, with whatever the flow collected from them.
create table if not exists flow_contacts (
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
create table if not exists flow_runs (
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
create index if not exists flow_runs_contact_idx
  on flow_runs (contact_id, updated_at desc);
create index if not exists flow_runs_flow_idx on flow_runs (flow_id, created_at desc);
create index if not exists flow_runs_due_idx
  on flow_runs (resume_at) where status = 'waiting_delay';

create table if not exists flow_run_events (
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
create index if not exists flow_run_events_run_idx on flow_run_events (run_id, created_at);
create index if not exists flow_run_events_contact_idx
  on flow_run_events (contact_id, node_type, created_at desc);

-- Webhook dedupe for messages and taps a flow handled. Service role only.
create table if not exists flow_inbound_events (
  event_id text primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table flow_inbound_events enable row level security;
revoke all on table flow_inbound_events from anon, authenticated;

-- Files a flow can send by DM or email. The engine signs `path` with the
-- service role, so it is pinned to the owner's own folder.
create table if not exists flow_files (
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
