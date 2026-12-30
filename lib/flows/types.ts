import type { MatchMode } from "@/lib/auto-reply/types";
import { mediaOf, type FlowDefinition, type FlowMedia, type FlowTrigger } from "./definition";

export type FlowRow = {
  id: string;
  user_id: string;
  name: string;
  is_active: boolean;
  trigger_type: FlowTrigger["type"];
  ig_media_id: string | null;
  media_caption: string | null;
  media_permalink: string | null;
  media_thumbnail_url: string | null;
  keywords: string[];
  match_mode: MatchMode;
  public_reply_templates: string[];
  /** Raw jsonb: read it through parseDefinition. */
  definition: FlowDefinition;
  created_at: string;
  updated_at: string;
};

export type FlowContact = {
  id: string;
  user_id: string;
  sender_id: string;
  username: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  tags: string[];
  fields: Record<string, string>;
  last_inbound_at: string | null;
  created_at: string;
  updated_at: string;
};

export type FlowRunStatus =
  | "running"
  | "waiting_tap"
  | "waiting_input"
  | "waiting_contact"
  | "waiting_delay"
  | "completed"
  | "failed"
  | "cancelled";

export type FlowRun = {
  id: string;
  user_id: string;
  flow_id: string;
  contact_id: string | null;
  status: FlowRunStatus;
  node_id: string | null;
  version: number;
  attempts: number;
  resume_at: string | null;
  comment_id: string | null;
  comment_dm_used: boolean;
  trigger_text: string | null;
  last_tap: string | null;
  last_tap_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type FlowRunEvent = {
  id: string;
  run_id: string;
  node_id: string | null;
  node_type: string;
  status: "ok" | "waiting" | "failed";
  detail: string | null;
  created_at: string;
};

export type FlowFile = {
  id: string;
  user_id: string;
  name: string;
  path: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
};

export const FLOW_FILES_BUCKET = "flow-files";
export const MAX_FLOW_FILE_BYTES = 25 * 1024 * 1024;

export function triggerFromRow(row: FlowRow): FlowTrigger {
  return {
    type: row.trigger_type,
    mediaId: row.ig_media_id,
    mediaCaption: row.media_caption,
    mediaPermalink: row.media_permalink,
    mediaThumbnail: row.media_thumbnail_url,
    keywords: row.keywords,
    matchMode: row.match_mode,
    publicReplies: row.public_reply_templates,
  };
}

export function mediaToRow(media: FlowMedia) {
  return {
    ig_media_id: media.mediaId,
    media_caption: media.mediaCaption,
    media_permalink: media.mediaPermalink,
    media_thumbnail_url: media.mediaThumbnail,
  };
}

export function triggerToRow(trigger: FlowTrigger) {
  const comment = trigger.type === "comment";
  return {
    trigger_type: trigger.type,
    ...mediaToRow(comment ? trigger : mediaOf(null)),
    keywords: trigger.matchMode === "any" ? [] : [...new Set(trigger.keywords)],
    match_mode: trigger.matchMode,
    public_reply_templates: comment ? trigger.publicReplies : [],
  };
}
