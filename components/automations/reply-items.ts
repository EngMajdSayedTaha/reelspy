import {
  MessageCircle,
  MonitorPlay,
  Send,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { ActivitySource } from "@/lib/auto-reply/activity";
import type { DmAutomation, ReelAutomation, YouTubeAutomation } from "@/lib/auto-reply/types";
import type { FlowRow } from "@/lib/flows/types";
import type { Dict } from "@/lib/i18n/dictionaries";

export type FlowSummary = Pick<
  FlowRow,
  | "id"
  | "name"
  | "is_active"
  | "trigger_type"
  | "ig_media_id"
  | "media_caption"
  | "media_thumbnail_url"
  | "keywords"
  | "match_mode"
  | "created_at"
> & { started: number; completed: number };

/** Everything that answers by itself, whichever table it lives in. */
export type ReplyItem =
  | { kind: "comment"; row: ReelAutomation }
  | { kind: "dm"; row: DmAutomation }
  | { kind: "youtube"; row: YouTubeAutomation }
  | { kind: "flow"; row: FlowSummary };

export const KIND_ICONS: Record<ActivitySource, LucideIcon> = {
  comment: MessageCircle,
  dm: Send,
  youtube: MonitorPlay,
  flow: Workflow,
};

const oneLine = (text: string | null) => text?.replace(/\s+/g, " ").trim() ?? "";

export function replyTitle(item: ReplyItem, dict: Dict): string {
  switch (item.kind) {
    case "comment":
      return oneLine(item.row.media_caption) || dict.automations.row.noCaption;
    case "dm":
      return oneLine(item.row.reply_message);
    case "youtube":
      return item.row.video_title ?? item.row.video_id;
    case "flow":
      return item.row.name;
  }
}

/** What sets a flow off, in a few words: its reel when it has one. */
export function flowSource(
  flow: Pick<FlowSummary, "trigger_type" | "ig_media_id" | "media_caption">,
  dict: Dict
): string {
  if (flow.trigger_type !== "comment") return dict.flows.trigger.type[flow.trigger_type];
  if (!flow.ig_media_id) return dict.automations.form.anyReel;
  return oneLine(flow.media_caption) || dict.automations.row.noCaption;
}

/** Which reels already have something answering on them, and its name. */
export function reelUseOf(
  flows: Pick<FlowRow, "name" | "ig_media_id">[],
  quickReplies: Pick<ReelAutomation, "ig_media_id">[],
  dict: Dict
): Record<string, string[]> {
  const use: Record<string, string[]> = {};
  const add = (id: string | null, name: string) => {
    if (id) (use[id] ??= []).push(name);
  };
  for (const flow of flows) add(flow.ig_media_id, flow.name);
  for (const reply of quickReplies) add(reply.ig_media_id, dict.automations.newReply.simpleTitle);
  return use;
}

/** Running ones first, newest first within each group. */
export function sortReplies(items: ReplyItem[]): ReplyItem[] {
  return [...items].sort(
    (a, b) =>
      Number(b.row.is_active) - Number(a.row.is_active) ||
      new Date(b.row.created_at).getTime() - new Date(a.row.created_at).getTime()
  );
}
