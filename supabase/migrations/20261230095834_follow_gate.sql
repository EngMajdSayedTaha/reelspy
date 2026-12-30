-- Follow-gated comment-to-DM flow.
--
-- When reel_automations.follow_gate is on, the private reply no longer carries
-- the link. It carries two buttons (follow / request the link), and the link is
-- only delivered once Meta reports that the person follows the account. With the
-- flag off (the default) the comment pipeline behaves exactly as before.

alter table reel_automations
  add column if not exists follow_gate boolean not null default false;

-- ── Flow state: one row per person per automation ────────────────────────────
-- status is also the link-delivery lock. The processor moves a row
-- awaiting_follow → sending_link with a conditional UPDATE and only the winner
-- sends, so a double tap can never deliver the link twice. (Webhook retries are
-- stopped earlier, by the unique dm_automation_events.message_id.)
--
-- Service role writes, owner reads, like the other event tables.

create table if not exists follow_gate_flows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  automation_id uuid not null references reel_automations(id) on delete cascade,
  -- Instagram-scoped id of the person in the conversation.
  sender_id text not null,
  -- The comment that (last) opened the flow; null if it was opened by a tap.
  comment_id text,
  status text not null default 'awaiting_follow'
    check (status in ('awaiting_follow', 'sending_link', 'link_sent')),
  -- Link requests answered with "follow first" since the flow was opened.
  attempts integer not null default 0,
  last_attempt_at timestamptz,
  link_sent_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (automation_id, sender_id)
);

alter table follow_gate_flows enable row level security;

create policy "Users can read own follow gate flows"
  on follow_gate_flows for select
  using (auth.uid() = user_id);

-- Typed "send me the link" DMs carry no automation id, so they look the flow up
-- by sender.
create index if not exists follow_gate_flows_sender_idx
  on follow_gate_flows (user_id, sender_id, updated_at desc);
