import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { processDirectMessage } from "@/lib/auto-reply/dm-processor";
import {
  automationIdFromPayload,
  isTypedLinkRequest,
  processPostback,
} from "@/lib/auto-reply/follow-gate";
import { processCommentChange } from "@/lib/auto-reply/processor";
import {
  AUTOMATION_ID,
  fakeGraph,
  gateDb,
  graphError,
  IG_ACCOUNT,
  LINK,
  PAYLOAD,
  USER_ID,
  VIEWER,
  type FakeGraph,
} from "../helpers/follow-gate-fixtures";

const comment = (id = "c-1") => ({
  id,
  text: "بدي وكيل",
  from: { id: VIEWER, username: "viewer" },
  media: { id: "media-1" },
});

const tap = (mid: string, payload = PAYLOAD) => ({
  sender: { id: VIEWER },
  recipient: { id: IG_ACCOUNT },
  timestamp: Date.now(),
  postback: { mid, title: "اطلب الرابط", payload },
});

const typed = (mid: string, text = "اطلب الرابط") => ({
  sender: { id: VIEWER },
  recipient: { id: IG_ACCOUNT },
  timestamp: Date.now(),
  message: { mid, text },
});

let graph: FakeGraph;

beforeEach(() => {
  graph = fakeGraph();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("comment on a gated reel", () => {
  it("replies publicly, then DMs two buttons and no link", async () => {
    const db = gateDb();
    expect(await processCommentChange(db.client, IG_ACCOUNT, comment())).toBe("processed");

    expect(graph.publicReplies).toEqual(["شيك الخاص"]);
    expect(graph.messages).toHaveLength(1);
    expect(graph.messages[0]!.recipient).toEqual({ comment_id: "c-1" });
    expect(graph.messages[0]!.message.attachment!.payload.buttons).toEqual([
      { type: "web_url", url: "https://www.instagram.com/majdst_codes", title: "تابعني أول" },
      { type: "postback", payload: PAYLOAD, title: "اطلب الرابط" },
    ]);
    expect(graph.linksSent()).toHaveLength(0);

    expect(db.tables.follow_gate_flows).toMatchObject([
      { user_id: USER_ID, sender_id: VIEWER, comment_id: "c-1", status: "awaiting_follow" },
    ]);
    expect(db.tables.automation_events).toMatchObject([{ dm_status: "sent" }]);
  });

  it("falls back to a text private reply when Meta rejects the buttons", async () => {
    const db = gateDb();
    graph.onMessage = (body) =>
      body.message.attachment ? graphError(400, 100, "Invalid parameter") : undefined;
    await processCommentChange(db.client, IG_ACCOUNT, comment());

    expect(graph.messages).toHaveLength(2);
    expect(graph.messages[1]!.recipient).toEqual({ comment_id: "c-1" });
    expect(graph.messages[1]!.message.text).toContain("اطلب الرابط");
    expect(graph.linksSent()).toHaveLength(0);
    expect(db.tables.follow_gate_flows).toHaveLength(1);
    expect(db.tables.automation_events).toMatchObject([{ dm_status: "sent" }]);
  });

  it("does not retry as text when the first send may have gone out", async () => {
    const db = gateDb();
    graph.onMessage = () => new Error("The operation was aborted due to timeout");
    await processCommentChange(db.client, IG_ACCOUNT, comment());
    expect(graph.messages).toHaveLength(1);
    expect(db.tables.automation_events).toMatchObject([{ dm_status: "failed" }]);
  });

  it("logs and records a permissions error without storing the raw Graph body", async () => {
    const db = gateDb();
    graph.onMessage = () => graphError(403, 200, "(#200) App does not have Advanced Access");
    await processCommentChange(db.client, IG_ACCOUNT, comment());

    expect(graph.messages).toHaveLength(1);
    expect(db.tables.automation_events).toMatchObject([
      { dm_status: "failed", dm_error: "(#200) App does not have Advanced Access" },
    ]);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Meta permissions error"),
      "(#200) App does not have Advanced Access"
    );
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("trace-secret");
  });
});

describe("follow_gate off", () => {
  it.each([false, undefined])("sends message + link straight away (follow_gate=%s)", async (gate) => {
    const db = gateDb({ follow_gate: gate });
    expect(await processCommentChange(db.client, IG_ACCOUNT, comment())).toBe("processed");

    expect(graph.publicReplies).toEqual(["شيك الخاص"]);
    expect(graph.messages).toEqual([
      expect.objectContaining({
        recipient: { comment_id: "c-1" },
        message: { text: `تفضل الرابط\n\n${LINK}` },
      }),
    ]);
    expect(graph.followChecks).toHaveLength(0);
    expect(db.tables.follow_gate_flows ?? []).toHaveLength(0);
    expect(await processCommentChange(db.client, IG_ACCOUNT, comment())).toBe("duplicate");
    expect(graph.messages).toHaveLength(1);
  });
});

describe("tapping «اطلب الرابط»", () => {
  it("sends the link to a follower and completes the flow", async () => {
    const db = gateDb();
    await processCommentChange(db.client, IG_ACCOUNT, comment());
    graph.follows = true;

    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1"))).toBe("link_sent");

    expect(graph.followChecks[0]!.searchParams.get("fields")).toBe(
      "is_user_follow_business,is_business_follow_user,username"
    );
    expect(graph.messages.at(-1)).toMatchObject({
      recipient: { id: VIEWER },
      message: { text: `تفضل الرابط\n\n${LINK}` },
    });
    expect(db.tables.follow_gate_flows).toMatchObject([{ status: "link_sent" }]);
    expect(db.tables.follow_gate_flows![0]!.link_sent_at).toBeTruthy();
    expect(db.tables.dm_automation_events).toMatchObject([
      { message_id: "t-1", reply_status: "sent", sender_username: "viewer" },
    ]);
  });

  it("asks a non-follower to follow, then delivers after they do", async () => {
    const db = gateDb();
    await processCommentChange(db.client, IG_ACCOUNT, comment());

    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1"))).toBe("asked_to_follow");
    expect(graph.messages.at(-1)!.recipient).toEqual({ id: VIEWER });
    expect(
      graph.messages.at(-1)!.message.attachment!.payload.buttons.map((b) => b.title)
    ).toEqual(["تابعني أول", "اطلب الرابط"]);
    expect(graph.linksSent()).toHaveLength(0);
    expect(db.tables.follow_gate_flows).toMatchObject([{ status: "awaiting_follow", attempts: 1 }]);

    graph.follows = true;
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-2"))).toBe("link_sent");
    expect(graph.linksSent()).toHaveLength(1);
  });

  it("sends the link once for simultaneous taps, later taps and redeliveries", async () => {
    const db = gateDb();
    await processCommentChange(db.client, IG_ACCOUNT, comment());
    graph.follows = true;

    const results = await Promise.all([
      processPostback(db.client, IG_ACCOUNT, tap("t-1")),
      processPostback(db.client, IG_ACCOUNT, tap("t-2")),
    ]);
    expect(results.sort()).toEqual(["already_sent", "link_sent"]);
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-3"))).toBe("already_sent");
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1"))).toBe("duplicate");
    expect(graph.linksSent()).toHaveLength(1);
  });

  it("answers a double tap from a non-follower with one reminder", async () => {
    const db = gateDb();
    await processPostback(db.client, IG_ACCOUNT, tap("t-1"));
    await processPostback(db.client, IG_ACCOUNT, tap("t-2"));
    expect(graph.messages).toHaveLength(1);

    vi.useFakeTimers({ now: Date.now() + 11_000, toFake: ["Date"] });
    await processPostback(db.client, IG_ACCOUNT, tap("t-3"));
    expect(graph.messages).toHaveLength(2);
  });

  it("re-opens a finished flow on a new comment", async () => {
    const db = gateDb();
    graph.follows = true;
    await processCommentChange(db.client, IG_ACCOUNT, comment("c-1"));
    await processPostback(db.client, IG_ACCOUNT, tap("t-1"));

    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
    await processCommentChange(db.client, IG_ACCOUNT, comment("c-2"));
    expect(db.tables.follow_gate_flows).toMatchObject([
      { status: "awaiting_follow", comment_id: "c-2" },
    ]);
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-2"))).toBe("link_sent");
    expect(graph.linksSent()).toHaveLength(2);
  });

  it("does not re-open when the tap beat our own bookkeeping", async () => {
    const db = gateDb();
    graph.follows = true;
    // The tap is fully handled before the private-reply call returns to us.
    graph.onMessage = async (body) => {
      if (body.recipient.comment_id) {
        expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1"))).toBe("link_sent");
      }
      return undefined;
    };
    await processCommentChange(db.client, IG_ACCOUNT, comment());
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-2"))).toBe("already_sent");
    expect(graph.linksSent()).toHaveLength(1);
  });

  it("lets them retry after a rejected link, but not after an ambiguous failure", async () => {
    for (const [failure, retry] of [
      [graphError(400, 100, "Invalid parameter"), "link_sent"],
      [new Error("timeout"), "already_sent"],
      [graphError(500, 2, "Service temporarily unavailable"), "already_sent"],
    ] as const) {
      const db = gateDb();
      graph.follows = true;
      graph.onMessage = () => failure;
      expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1"))).toBe("send_failed");
      graph.onMessage = undefined;
      expect(await processPostback(db.client, IG_ACCOUNT, tap("t-2"))).toBe(retry);
    }
  });

  it("never sends the link when Meta won't confirm the follow", async () => {
    const db = gateDb();
    graph.onFollowCheck = () =>
      graphError(403, 230, "(#230) User consent is required to access user profile");
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1"))).toBe("follow_check_failed");
    // Asks them to type it, because a typed message is what grants consent.
    expect(graph.messages).toHaveLength(1);
    expect(graph.messages[0]!.message.text).toContain("اكتبلي");
    expect(graph.linksSent()).toHaveLength(0);
    expect(db.tables.dm_automation_events).toMatchObject([{ reply_status: "failed" }]);

    // A 200 without the field is "unknown" too, not "following".
    graph.onFollowCheck = () => ({ json: { username: "viewer" } });
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-2"))).toBe("follow_check_failed");
    expect(graph.linksSent()).toHaveLength(0);

    graph.onFollowCheck = undefined;
    graph.follows = true;
    expect(await processDirectMessage(db.client, IG_ACCOUNT, typed("m-1"))).toBe("link_sent");
  });

  it("trips the circuit breaker on throttling and sends nothing", async () => {
    const db = gateDb();
    const rpc = vi.spyOn(db.client, "rpc");
    graph.onFollowCheck = () => graphError(400, 4, "(#4) Application request limit reached");
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1"))).toBe("follow_check_failed");
    expect(rpc).toHaveBeenCalledWith("trip_meta_circuit", expect.anything());
    expect(graph.messages).toHaveLength(0);
  });

  it("ignores foreign payloads, paused or unowned automations, and stale taps", async () => {
    const db = gateDb();
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1", "OTHER"))).toBe("skipped_invalid");
    expect(await processPostback(db.client, "someone-else", tap("t-2"))).toBe("skipped_no_automation");
    const stale = { ...tap("t-3"), timestamp: Date.now() - 25 * 60 * 60 * 1000 };
    expect(await processPostback(db.client, IG_ACCOUNT, stale)).toBe("skipped_window_closed");
    db.tables.reel_automations![0]!.is_active = false;
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-4"))).toBe("skipped_no_automation");
    db.tables.reel_automations![0]!.is_active = true;
    db.tables.reel_automations![0]!.user_id = "user-2";
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-5"))).toBe("skipped_no_automation");
    expect(graph.messages).toHaveLength(0);
  });
});

describe("typing «اطلب الرابط»", () => {
  it("works like the button and shares its once-only lock", async () => {
    const db = gateDb();
    await processCommentChange(db.client, IG_ACCOUNT, comment());
    expect(await processDirectMessage(db.client, IG_ACCOUNT, typed("m-1"))).toBe("asked_to_follow");
    graph.follows = true;
    expect(await processDirectMessage(db.client, IG_ACCOUNT, typed("m-2", "أطلب الرابط!"))).toBe(
      "link_sent"
    );
    expect(await processPostback(db.client, IG_ACCOUNT, tap("t-1"))).toBe("already_sent");
    expect(await processDirectMessage(db.client, IG_ACCOUNT, typed("m-2"))).toBe("duplicate");
    expect(graph.linksSent()).toHaveLength(1);
  });

  it("picks a flow that is still waiting over a finished one", async () => {
    const db = gateDb();
    const other = "99999999-2222-4333-8444-555555555555";
    db.tables.reel_automations!.push({
      ...db.tables.reel_automations![0]!,
      id: other,
      ig_media_id: "media-2",
    });
    db.tables.follow_gate_flows = [
      { id: "f-1", user_id: USER_ID, automation_id: other, sender_id: VIEWER, status: "link_sent" },
      {
        id: "f-2",
        user_id: USER_ID,
        automation_id: AUTOMATION_ID,
        sender_id: VIEWER,
        status: "awaiting_follow",
        attempts: 0,
      },
    ];
    graph.follows = true;
    expect(await processDirectMessage(db.client, IG_ACCOUNT, typed("m-1"))).toBe("link_sent");
    expect(db.tables.follow_gate_flows[1]).toMatchObject({ status: "link_sent" });
  });

  it("leaves the normal DM automations alone when there is no gated flow", async () => {
    const db = gateDb();
    db.tables.dm_automations = [
      {
        id: "dm-1",
        user_id: USER_ID,
        keywords: [],
        match_mode: "any",
        reply_message: "أهلا",
        reply_link: null,
        is_active: true,
      },
    ];
    expect(await processDirectMessage(db.client, IG_ACCOUNT, typed("m-1"))).toBe("processed");
    expect(graph.messages.at(-1)!.message.text).toBe("أهلا");
    expect(graph.followChecks).toHaveLength(0);
  });

  it("doesn't count gate replies towards the any-mode cooldown", async () => {
    const db = gateDb();
    await processPostback(db.client, IG_ACCOUNT, tap("t-1"));
    db.tables.dm_automations = [
      {
        id: "dm-1",
        user_id: USER_ID,
        keywords: [],
        match_mode: "any",
        reply_message: "أهلا",
        reply_link: null,
        is_active: true,
      },
    ];
    expect(await processDirectMessage(db.client, IG_ACCOUNT, typed("m-1", "مرحبا"))).toBe("processed");
    expect(await processDirectMessage(db.client, IG_ACCOUNT, typed("m-2", "مرحبا"))).toBe(
      "skipped_cooldown"
    );
  });
});

describe("matching helpers", () => {
  it("only accepts this module's payloads", () => {
    expect(automationIdFromPayload(PAYLOAD)).toBe(AUTOMATION_ID);
    expect(automationIdFromPayload("follow_gate:nope")).toBeNull();
    expect(automationIdFromPayload(undefined)).toBeNull();
  });

  it("recognises the typed request inside a sentence but not lookalikes", () => {
    expect(isTypedLinkRequest("لو سمحت اطلب الرابط")).toBe(true);
    expect(isTypedLinkRequest("وين الرابط")).toBe(false);
  });
});
