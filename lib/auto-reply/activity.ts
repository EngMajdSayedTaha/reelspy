// One timeline out of the four logs the Auto-Reply page reads: Instagram
// comments, DMs, YouTube comments and flow runs.

import type { FlowRunStatus } from "@/lib/flows/types";
import type {
  AutomationEvent,
  AutomationEventStatus,
  DmAutomationEvent,
  YouTubeAutomationEvent,
} from "./types";

export type ActivitySource = "comment" | "dm" | "youtube" | "flow";

export type ActivityItem = {
  id: string;
  at: string;
  source: ActivitySource;
  who: string | null;
  /** What the person wrote. */
  text: string | null;
  /** The public reply that was posted. */
  reply: string | null;
  outcome:
    | { type: "reply"; reply: AutomationEventStatus; dm: AutomationEventStatus | null }
    | { type: "flow"; status: FlowRunStatus; flowId: string; flowName: string };
  errors: string[];
  failed: boolean;
};

export type FlowRunSummary = {
  id: string;
  flow_id: string;
  status: FlowRunStatus;
  trigger_text: string | null;
  last_error: string | null;
  created_at: string;
  flow: { name: string } | null;
  contact: { username: string | null; name: string | null } | null;
};

const present = (values: Array<string | null>): string[] =>
  values.filter((value): value is string => Boolean(value));

const handle = (username: string | null | undefined) => (username ? `@${username}` : null);

export function buildActivity({
  comments,
  dms,
  youtube,
  runs,
}: {
  comments: AutomationEvent[];
  dms: DmAutomationEvent[];
  youtube: YouTubeAutomationEvent[];
  runs: FlowRunSummary[];
}): ActivityItem[] {
  const items: ActivityItem[] = [
    ...comments.map((e): ActivityItem => ({
      id: e.id,
      at: e.created_at,
      source: "comment",
      who: handle(e.commenter_username),
      text: e.comment_text,
      reply: e.public_reply_status === "sent" ? e.public_reply_text : null,
      outcome: { type: "reply", reply: e.public_reply_status, dm: e.dm_status },
      errors: present([e.public_reply_error, e.dm_error]),
      failed: e.public_reply_status === "failed" || e.dm_status === "failed",
    })),
    ...dms.map((e): ActivityItem => ({
      id: e.id,
      at: e.created_at,
      source: "dm",
      who: handle(e.sender_username),
      text: e.message_text,
      reply: null,
      outcome: { type: "reply", reply: e.reply_status, dm: null },
      errors: present([e.reply_error]),
      failed: e.reply_status === "failed",
    })),
    ...youtube.map((e): ActivityItem => ({
      id: e.id,
      at: e.created_at,
      source: "youtube",
      who: e.commenter_name,
      text: e.comment_text,
      reply: null,
      outcome: { type: "reply", reply: e.reply_status, dm: null },
      errors: present([e.reply_error]),
      failed: e.reply_status === "failed",
    })),
    ...runs.map((run): ActivityItem => ({
      id: run.id,
      at: run.created_at,
      source: "flow",
      who: handle(run.contact?.username) ?? run.contact?.name ?? null,
      text: run.trigger_text,
      reply: null,
      outcome: {
        type: "flow",
        status: run.status,
        flowId: run.flow_id,
        flowName: run.flow?.name ?? "",
      },
      errors: present([run.last_error]),
      failed: run.status === "failed",
    })),
  ];
  return items.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}
