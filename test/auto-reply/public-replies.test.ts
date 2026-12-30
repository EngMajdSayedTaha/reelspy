import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanReplies, pickPublicReply } from "@/lib/auto-reply/public-replies";
import { processCommentChange } from "@/lib/auto-reply/processor";
import {
  AUTOMATION_ID,
  IG_ACCOUNT,
  USER_ID,
  VIEWER,
  fakeGraph,
  gateDb,
} from "../helpers/follow-gate-fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Every reply that some random value would pick. */
function possible(replies: string[], recent: Array<string | null>): string[] {
  const seen = new Set<string>();
  for (let i = 0; i < 100; i++) {
    vi.spyOn(Math, "random").mockReturnValue(i / 100);
    seen.add(pickPublicReply(replies, recent, "fallback"));
  }
  vi.restoreAllMocks();
  return [...seen].sort();
}

describe("cleanReplies", () => {
  it("trims, drops blanks and removes duplicates", () => {
    expect(cleanReplies([" a ", "", "b", "a", "  "])).toEqual(["a", "b"]);
  });
});

describe("pickPublicReply", () => {
  it("can pick any reply when none was used yet", () => {
    expect(possible(["a", "b", "c", "d"], [])).toEqual(["a", "b", "c", "d"]);
  });

  it("skips the most recently used half", () => {
    expect(possible(["a", "b", "c", "d"], ["a", "b", "c", "d"])).toEqual(["c", "d"]);
  });

  it("never sends the same reply twice in a row when there are two", () => {
    expect(possible(["a", "b"], ["a", "b", "a"])).toEqual(["b"]);
  });

  it("ignores replies that were edited out, and events without one", () => {
    expect(possible(["a", "b", "c"], [null, "old", "a"])).toEqual(["b", "c"]);
  });

  it("keeps sending the only reply, and falls back when there is none", () => {
    expect(possible(["a"], ["a", "a"])).toEqual(["a"]);
    expect(possible(["  "], [])).toEqual(["fallback"]);
  });
});

describe("processCommentChange with several public replies", () => {
  const REPLIES = ["شيك الخاص", "بعتلك ياه", "وصلك عالخاص", "تفقد رسائلك"];
  const comment = (id: string) => ({
    id,
    text: "وكيل",
    from: { id: VIEWER, username: "viewer" },
    media: { id: "media-1" },
  });
  const used = (reply: string, minute: number, automation_id = AUTOMATION_ID) => ({
    user_id: USER_ID,
    automation_id,
    comment_id: `old-${reply}-${minute}`,
    public_reply_text: reply,
    created_at: `2026-12-30T10:0${minute}:00.000Z`,
  });

  it("avoids this reel's latest replies, records the pick, and still opens the follow gate", async () => {
    const db = gateDb({ public_reply_templates: REPLIES });
    // Oldest first, and another reel's newer reply that must not count.
    db.tables.automation_events = [
      used(REPLIES[0], 1),
      used(REPLIES[1], 2),
      used(REPLIES[2], 3),
      used(REPLIES[3], 4, "another-automation"),
    ];
    const graph = fakeGraph();
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(await processCommentChange(db.client, IG_ACCOUNT, comment("c-1"))).toBe("processed");

    expect(graph.publicReplies).toEqual([REPLIES[3]]);
    const event = db.tables.automation_events.find((e) => e.comment_id === "c-1");
    expect(event).toMatchObject({ public_reply_text: REPLIES[3], public_reply_status: "sent" });
    expect(graph.messages).toHaveLength(1);
    expect(graph.messages[0].message.attachment?.payload.buttons).toHaveLength(2);
    expect(graph.linksSent()).toHaveLength(0);
  });

  it("does not repeat a reply on back-to-back comments", async () => {
    const db = gateDb({ public_reply_templates: REPLIES.slice(0, 2) });
    const graph = fakeGraph();
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 6; i++) {
        vi.setSystemTime(new Date(Date.UTC(2026, 11, 30, 10, i)));
        await processCommentChange(db.client, IG_ACCOUNT, comment(`c-${i}`));
      }
    } finally {
      vi.useRealTimers();
    }
    expect(graph.publicReplies).toHaveLength(6);
    graph.publicReplies.forEach((r, i) => expect(r).not.toBe(graph.publicReplies[i - 1]));
  });
});
