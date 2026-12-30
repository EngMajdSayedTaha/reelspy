import { describe, it, expect } from "vitest";
import { buildActivity } from "@/lib/auto-reply/activity";
import type { AutomationEvent, DmAutomationEvent, YouTubeAutomationEvent } from "@/lib/auto-reply/types";

const comment = {
  id: "c1",
  created_at: "2026-12-30T10:00:00+00:00",
  commenter_username: "sara",
  comment_text: "link",
  public_reply_text: "Check your DMs",
  public_reply_status: "sent",
  public_reply_error: null,
  dm_status: "failed",
  dm_error: "Not allowed",
} as AutomationEvent;

const dm = {
  id: "d1",
  created_at: "2026-12-30T12:00:00+00:00",
  sender_username: null,
  message_text: "price",
  reply_status: "sent",
  reply_error: null,
} as DmAutomationEvent;

const youtube = {
  id: "y1",
  created_at: "2026-12-30T11:00:00+00:00",
  commenter_name: "Omar",
  comment_text: "guide",
  reply_status: "sent",
  reply_error: null,
} as YouTubeAutomationEvent;

const run = {
  id: "f1",
  flow_id: "flow-1",
  status: "waiting_tap" as const,
  trigger_text: "file",
  last_error: null,
  created_at: "2026-12-30T13:00:00+00:00",
  flow: { name: "Email a file" },
  contact: { username: null, name: "Lina" },
};

describe("buildActivity", () => {
  const items = buildActivity({ comments: [comment], dms: [dm], youtube: [youtube], runs: [run] });

  it("puts every source in one list, newest first", () => {
    expect(items.map((i) => i.source)).toEqual(["flow", "dm", "youtube", "comment"]);
  });

  it("marks a comment whose DM failed, and keeps the reason", () => {
    const item = items[3];
    expect(item).toMatchObject({ who: "@sara", reply: "Check your DMs", failed: true, errors: ["Not allowed"] });
  });

  it("names the flow and falls back to the person's name", () => {
    expect(items[0]).toMatchObject({
      who: "Lina",
      failed: false,
      outcome: { type: "flow", flowId: "flow-1", flowName: "Email a file", status: "waiting_tap" },
    });
  });

  it("does not show a public reply that was never posted", () => {
    const [item] = buildActivity({
      comments: [{ ...comment, public_reply_status: "failed" }],
      dms: [],
      youtube: [],
      runs: [],
    });
    expect(item.reply).toBeNull();
  });
});
