// What a flow is made of, shared by the builder (client) and the engine
// (server). Pure: no I/O.
//
// Links between steps live on the step they leave from: node.out maps an exit
// ("next", "yes", a button id, …) to the next step's id. No entry means the flow
// ends there.

import { z } from "zod";
import { MAX_PUBLIC_REPLIES, MAX_PUBLIC_REPLY_LENGTH } from "@/lib/auto-reply/public-replies";

export const MAX_NODES = 100;
/** Meta's limits. Text is measured in bytes, and an Arabic letter takes two. */
export const MAX_TEXT_BYTES = 1000;
export const MAX_BUTTON_TEXT = 640;
export const MAX_BUTTONS = 3;
export const MAX_QUICK_REPLIES = 13;
export const MAX_BUTTON_TITLE = 20;
export const MAX_DELAY_DAYS = 30;
export const MAX_EMAIL_FILES = 5;
/** Resend's ceiling is 40 MB after encoding, which adds a third. */
export const MAX_EMAIL_FILES_BYTES = 25 * 1024 * 1024;

const nodeId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const shortText = z.string().max(200);
const longText = z.string().max(5000);
const url = z.string().max(2000);
const fileId = z.uuid();

const buttonSchema = z.object({
  id: nodeId,
  /** reply: continues the flow. url: opens a page. */
  kind: z.enum(["reply", "url"]),
  title: shortText,
  url,
});
export type FlowButton = z.infer<typeof buttonSchema>;

const base = {
  id: nodeId,
  position: z.object({ x: z.number(), y: z.number() }),
  out: z.record(nodeId, nodeId),
};

const nodeSchema = z.discriminatedUnion("type", [
  z.object({
    ...base,
    type: z.literal("message"),
    data: z.object({
      text: longText,
      style: z.enum(["buttons", "quick_replies"]),
      buttons: z.array(buttonSchema).max(MAX_QUICK_REPLIES),
    }),
  }),
  z.object({
    ...base,
    type: z.literal("follow_gate"),
    data: z.object({
      text: longText,
      profileUrl: url,
      /** Sent while Meta won't say yet whether they follow; never asks them to. */
      openText: longText.default(""),
      openTitle: shortText.default(""),
      followTitle: shortText,
      checkTitle: shortText,
      notFollowingText: longText,
      checkFailedText: longText,
    }),
  }),
  z.object({
    ...base,
    type: z.literal("ask"),
    data: z.object({
      question: longText,
      field: z.enum(["email", "phone", "name", "custom"]),
      fieldKey: shortText,
      invalidText: longText,
      /** What to do when an earlier flow already collected this answer. */
      ifKnown: z.enum(["confirm", "skip", "ask"]).default("skip"),
      confirmText: longText.default(""),
      confirmTitle: shortText.default(""),
      changeTitle: shortText.default(""),
    }),
  }),
  z.object({
    ...base,
    type: z.literal("send_file"),
    data: z.object({ fileId: fileId.nullable(), caption: longText }),
  }),
  z.object({
    ...base,
    type: z.literal("send_email"),
    data: z.object({
      subject: shortText,
      body: z.string().max(20_000),
      fileIds: z.array(fileId).max(MAX_EMAIL_FILES),
      buttonTitle: shortText,
      buttonUrl: url,
      fromName: shortText,
      replyTo: shortText,
    }),
  }),
  z.object({
    ...base,
    type: z.literal("delay"),
    data: z.object({
      amount: z.number().int().min(0).max(100_000),
      unit: z.enum(["seconds", "minutes", "hours", "days"]),
    }),
  }),
  z.object({
    ...base,
    type: z.literal("condition"),
    data: z.object({
      test: z.enum(["follows", "has_email", "has_phone", "has_tag", "field_equals"]),
      tag: shortText,
      fieldKey: shortText,
      value: shortText,
    }),
  }),
  z.object({
    ...base,
    type: z.literal("split"),
    data: z.object({ percent: z.number().int().min(1).max(99) }),
  }),
  z.object({
    ...base,
    type: z.literal("tag"),
    data: z.object({ action: z.enum(["add", "remove"]), tag: shortText }),
  }),
  z.object({
    ...base,
    type: z.literal("notify"),
    data: z.object({ message: longText }),
  }),
]);

export type FlowNode = z.infer<typeof nodeSchema>;
export type FlowNodeType = FlowNode["type"];
export type NodeOf<T extends FlowNodeType> = Extract<FlowNode, { type: T }>;

export const NODE_TYPES: FlowNodeType[] = [
  "message",
  "follow_gate",
  "ask",
  "send_file",
  "send_email",
  "delay",
  "condition",
  "split",
  "tag",
  "notify",
];

export const definitionSchema = z.object({
  start: nodeId.nullable(),
  nodes: z.array(nodeSchema).max(MAX_NODES),
});
export type FlowDefinition = z.infer<typeof definitionSchema>;

/** The reel a flow answers on. Comment trigger only; a null id means any reel. */
export const mediaSchema = z.object({
  mediaId: z.string().max(100).nullable(),
  mediaCaption: z.string().max(300).nullable(),
  mediaPermalink: z.string().max(2000).nullable(),
  mediaThumbnail: z.string().max(4000).nullable(),
});
export type FlowMedia = z.infer<typeof mediaSchema>;

export function mediaOf(
  reel: { id: string; caption?: string; permalink?: string; thumbnail_url?: string; media_url?: string } | null
): FlowMedia {
  return {
    mediaId: reel?.id ?? null,
    mediaCaption: reel?.caption?.slice(0, 300) ?? null,
    mediaPermalink: reel?.permalink ?? null,
    mediaThumbnail: reel?.thumbnail_url ?? reel?.media_url ?? null,
  };
}

export const triggerSchema = mediaSchema.extend({
  type: z.enum(["comment", "dm", "story_reply"]),
  keywords: z.array(z.string().trim().toLowerCase().min(1).max(60)).max(20),
  matchMode: z.enum(["contains", "exact", "any"]),
  publicReplies: z.array(z.string().max(MAX_PUBLIC_REPLY_LENGTH)).max(MAX_PUBLIC_REPLIES),
});
export type FlowTrigger = z.infer<typeof triggerSchema>;

export const EMPTY_DEFINITION: FlowDefinition = { start: null, nodes: [] };

export function parseDefinition(value: unknown): FlowDefinition {
  const parsed = definitionSchema.safeParse(value);
  return parsed.success ? parsed.data : EMPTY_DEFINITION;
}

export function replyButtons(node: NodeOf<"message">): FlowButton[] {
  return node.data.buttons.filter((b) => b.kind === "reply");
}

/** The exits a step has, in display order. */
export function nodeExits(node: FlowNode): string[] {
  switch (node.type) {
    case "message": {
      const replies = replyButtons(node);
      return replies.length > 0 ? replies.map((b) => b.id) : ["next"];
    }
    case "ask":
      return ["next", "invalid"];
    case "send_email":
      return ["next", "error"];
    case "condition":
      return ["yes", "no"];
    case "split":
      return ["a", "b"];
    default:
      return ["next"];
  }
}

export function delayMs(data: NodeOf<"delay">["data"]): number {
  const unit = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[data.unit];
  return data.amount * unit;
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;

export function isEmail(value: string): boolean {
  return value.match(EMAIL_PATTERN)?.[0] === value;
}

export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
