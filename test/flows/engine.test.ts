import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { processCommentChange } from "@/lib/auto-reply/processor";
import { processDirectMessage } from "@/lib/auto-reply/dm-processor";
import { deliverEmail } from "@/lib/email/send";
import { processFlowPostback, resumeDueRuns } from "@/lib/flows/engine";
import type { FlowNode } from "@/lib/flows/definition";
import {
  IG_ACCOUNT,
  LINK,
  USER_ID,
  VIEWER,
  fakeGraph,
  gateDb,
  graphError,
  type FakeGraph,
} from "../helpers/follow-gate-fixtures";
import type { MemoryDb } from "../helpers/memory-table";

vi.mock("@/lib/email/send", () => ({
  deliverEmail: vi.fn(async () => ({ ok: true })),
  sendEmail: vi.fn(async () => true),
}));

const FILE = "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb";
const email = vi.mocked(deliverEmail);

const at = { position: { x: 0, y: 0 } };
const message = (id: string, text: string, next?: string): FlowNode => ({
  ...at,
  id,
  type: "message",
  out: next ? { next } : {},
  data: { text, style: "buttons", buttons: [] },
});
const menu = (
  id: string,
  options: Record<string, string>,
  style: "buttons" | "quick_replies" = "buttons"
): FlowNode => ({
  ...at,
  id,
  type: "message",
  out: options,
  data: {
    text: "choose",
    style,
    buttons: Object.keys(options).map((key) => ({ id: key, kind: "reply", title: `pick ${key}`, url: "" })),
  },
});
const gate = (next: string): FlowNode => ({
  ...at,
  id: "gate",
  type: "follow_gate",
  out: { next },
  data: {
    openText: "it's ready",
    openTitle: "ابعتلي",
    text: "follow first",
    profileUrl: "https://www.instagram.com/me",
    followTitle: "Follow",
    checkTitle: "تابعتك",
    notFollowingText: "not yet",
    checkFailedText: "could not check",
  },
});
const confirm = {
  ifKnown: "confirm" as const,
  confirmText: "send to {{answer}}?",
  confirmTitle: "نعم، ابعت ✅",
  changeTitle: "another",
};
const askEmail = (next: string, invalid?: string): FlowNode => ({
  ...at,
  id: "ask",
  type: "ask",
  out: { next, ...(invalid ? { invalid } : {}) },
  data: { question: "email?", field: "email", fieldKey: "", invalidText: "try again", ...confirm },
});
const sendEmailStep = (out: Record<string, string>): FlowNode => ({
  ...at,
  id: "email",
  type: "send_email",
  out,
  data: {
    subject: "File for {{username}}",
    body: "Hi {{email}} <b>",
    fileIds: [FILE],
    buttonTitle: "",
    buttonUrl: "",
    fromName: "Majd",
    replyTo: "",
  },
});
const fileStep = (next?: string): FlowNode => ({
  ...at,
  id: "file",
  type: "send_file",
  out: next ? { next } : {},
  data: { fileId: FILE, caption: "enjoy" },
});
const delay = (amount: number, unit: "seconds" | "hours", next: string): FlowNode => ({
  ...at,
  id: "wait",
  type: "delay",
  out: { next },
  data: { amount, unit },
});

let db: MemoryDb;
let graph: FakeGraph;
let mid = 0;

/** gateDb's world, with its simple automation off unless a test turns it on. */
function world(nodes: FlowNode[], flow: Record<string, unknown> = {}) {
  db = gateDb({ is_active: false, follow_gate: false });
  db.tables.flows = [
    {
      id: "flow-1",
      user_id: USER_ID,
      name: "My flow",
      is_active: true,
      trigger_type: "comment",
      ig_media_id: "media-1",
      keywords: ["وكيل"],
      match_mode: "contains",
      public_reply_templates: ["شيك الخاص"],
      definition: { start: nodes[0].id, nodes },
      created_at: "2026-01-01T00:00:00Z",
      ...flow,
    },
  ];
  db.tables.flow_files = [
    {
      id: FILE,
      user_id: USER_ID,
      name: "guide.pdf",
      path: `${USER_ID}/x.pdf`,
      mime_type: "application/pdf",
      size_bytes: 1000,
    },
  ];
  Object.assign(db.client, {
    storage: {
      from: () => ({
        createSignedUrl: async (path: string) => ({
          data: { signedUrl: `https://files.test/${path}?token=t` },
          error: null,
        }),
      }),
    },
    auth: {
      admin: { getUserById: async () => ({ data: { user: { email: "owner@example.com" } } }) },
    },
  });
  // The columns the database fills in or keeps unique.
  const insertDefaults: Record<string, Record<string, unknown>> = {
    flow_contacts: { tags: [], fields: {}, email: null, phone: null, name: null, last_inbound_at: null },
  };
  const from = db.client.from.bind(db.client);
  db.client.from = ((name: string) => {
    const builder = from(name) as unknown as { insert: (row: Record<string, unknown>) => unknown };
    const insert = builder.insert;
    builder.insert = (row) => {
      const clash =
        (name === "flow_contacts" &&
          db.tables.flow_contacts?.some((c) => c.sender_id === row.sender_id && c.user_id === row.user_id)) ||
        (name === "flow_inbound_events" &&
          db.tables.flow_inbound_events?.some((e) => e.event_id === row.event_id));
      if (clash) return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate" } });
      return insert({ ...insertDefaults[name], ...row });
    };
    return builder;
  }) as never;
}

const comment = (text = "وكيل", id = `c-${++mid}`) =>
  processCommentChange(db.client, IG_ACCOUNT, {
    id,
    text,
    from: { id: VIEWER, username: "viewer" },
    media: { id: "media-1" },
  });

const dm = (text: string | undefined, extra: Record<string, unknown> = {}, id = `m-${++mid}`) =>
  processDirectMessage(db.client, IG_ACCOUNT, {
    sender: { id: VIEWER },
    timestamp: Date.now(),
    message: { mid: id, text, ...extra },
  });

const run = () => db.tables.flow_runs[db.tables.flow_runs.length - 1];
const contact = () => db.tables.flow_contacts[0];
const tap = (node: string, button: string, id = `p-${++mid}`, runId = run().id, sender = VIEWER) =>
  processFlowPostback(db.client, IG_ACCOUNT, {
    sender: { id: sender },
    timestamp: Date.now(),
    postback: { mid: id, payload: `flow:${runId}:${node}:${button}` },
  });
const texts = () =>
  graph.messages.map((m) => m.message.text ?? m.message.attachment?.payload.text ?? "[attachment]");

beforeEach(() => {
  graph = fakeGraph();
  email.mockClear();
  email.mockResolvedValue({ ok: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("comment → follow → email → file by email", () => {
  const nodes = () => [
    gate("ask"),
    askEmail("email"),
    sendEmailStep({ next: "done" }),
    message("done", "sent to {{email}}"),
  ];

  it("walks the whole flow", async () => {
    world(nodes());
    expect(await comment()).toBe("processed");
    expect(graph.publicReplies).toEqual(["شيك الخاص"]);
    expect(graph.messages[0].recipient).toEqual({ comment_id: expect.any(String) });
    expect(run().status).toBe("waiting_tap");
    expect(db.tables.automation_events[0]).toMatchObject({ flow_id: "flow-1", dm_status: "sent" });

    await tap("gate", "open");
    await tap("gate", "check");
    expect(texts()).toEqual(["it's ready", "follow first", "not yet"]);
    expect(run().status).toBe("waiting_tap");

    graph.follows = true;
    vi.setSystemTime(Date.now() + 15_000);
    await tap("gate", "check");
    expect(texts().at(-1)).toBe("email?");
    expect(graph.messages.at(-1)!.recipient).toEqual({ id: VIEWER });

    expect(await dm("لا أعرف")).toBe("processed_by_flow");
    expect(texts().at(-1)).toBe("try again");

    await dm("هذا إيميلي Viewer@Example.com شكراً");
    expect(contact().email).toBe("viewer@example.com");
    expect(email).toHaveBeenCalledTimes(1);
    expect(email.mock.calls[0][0]).toMatchObject({
      to: "viewer@example.com",
      subject: "File for viewer",
      fromName: "Majd",
      attachments: [{ filename: "guide.pdf", path: `https://files.test/${USER_ID}/x.pdf?token=t` }],
    });
    expect(email.mock.calls[0][0].html).toContain("&lt;b&gt;");
    expect(texts().at(-1)).toBe("sent to viewer@example.com");
    expect(run()).toMatchObject({ status: "completed", node_id: null });
  });

  it("never lets someone through when the follow check fails", async () => {
    world(nodes());
    await comment();
    graph.onFollowCheck = () => graphError(500, 2, "temporary");
    await tap("gate", "check");
    expect(texts().at(-1)).toBe("could not check");
    expect(run().status).toBe("waiting_tap");
  });

  it("gives up after three bad answers", async () => {
    world([askEmail("email", "other"), sendEmailStep({}), message("other", "never mind")]);
    await comment();
    for (const text of ["a", "b", "c"]) await dm(text);
    expect(texts()).toEqual(["email?", "try again", "try again", "never mind"]);
    expect(email).not.toHaveBeenCalled();
  });

  it("follows the failure path when the email is refused, and stops without one", async () => {
    world([askEmail("email"), sendEmailStep({ error: "sorry" }), message("sorry", "sorry")]);
    email.mockResolvedValue({ ok: false, error: "refused" });
    await comment();
    await dm("a@b.co");
    expect(texts().at(-1)).toBe("sorry");
    expect(run().status).toBe("completed");

    world([askEmail("email"), sendEmailStep({})]);
    await comment();
    await dm("a@b.co");
    expect(run()).toMatchObject({ status: "failed", last_error: "refused" });
  });

  it("stops emailing one person after ten in a day", async () => {
    world([askEmail("email"), sendEmailStep({})]);
    await comment();
    db.tables.flow_run_events.push(
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `old-${i}`,
        contact_id: contact().id,
        node_type: "send_email",
        status: "ok",
        created_at: new Date().toISOString(),
      }))
    );
    await dm("a@b.co");
    expect(email).not.toHaveBeenCalled();
    expect(run().status).toBe("failed");
  });
});

describe("someone who already follows", () => {
  const nodes = () => [gate("x"), message("x", LINK)];

  it("is never asked to follow", async () => {
    world(nodes());
    graph.onFollowCheck = () => graphError(400, 230, "User consent is required");
    await comment();
    expect(JSON.stringify(graph.messages)).not.toContain("instagram.com/me");
    expect(texts()).toEqual(["it's ready"]);

    graph.onFollowCheck = undefined;
    graph.follows = true;
    await tap("gate", "open");
    expect(texts()).toEqual(["it's ready", LINK]);
    expect(run().status).toBe("completed");
  });

  it("goes straight through when Meta already tells us", async () => {
    world(nodes());
    graph.follows = true;
    await comment();
    expect(texts()).toEqual([LINK]);
  });

  it("can type the first button instead of tapping it", async () => {
    world(nodes());
    await comment();
    graph.follows = true;
    await dm("ابعتلي لو سمحت");
    expect(texts()).toEqual(["it's ready", LINK]);
  });

  it("asks a known non-follower right away", async () => {
    world(nodes());
    await comment();
    await tap("gate", "open");
    await comment();
    expect(texts()).toEqual(["it's ready", "follow first", "follow first"]);
  });
});

describe("an email we already have", () => {
  const nodes = () => [gate("ask"), askEmail("email"), sendEmailStep({ next: "done" }), message("done", "sent")];
  const known = async () => {
    world(nodes());
    graph.messages.length = 0;
    graph.follows = true;
    await comment();
    await dm("a@b.co");
    expect(texts()).toEqual(["email?", "sent"]);
    graph.messages.length = 0;
    email.mockClear();
    await comment();
    expect(texts()).toEqual(["send to a@b.co?"]);
    expect(email).not.toHaveBeenCalled();
  };

  it("is confirmed with one tap", async () => {
    await known();
    await tap("ask", "keep");
    expect(email.mock.calls.map(([m]) => m.to)).toEqual(["a@b.co"]);
    expect(texts()).toEqual(["send to a@b.co?", "sent"]);
    expect(await tap("ask", "keep")).toEqual({ status: "duplicate" });
    expect(email).toHaveBeenCalledTimes(1);
  });

  it.each(["نعم", "نعم ابعت"])("is confirmed by typing «%s»", async (text) => {
    await known();
    await dm(text);
    expect(email.mock.calls.map(([m]) => m.to)).toEqual(["a@b.co"]);
  });

  it("can be changed, with the button or by typing the new one", async () => {
    await known();
    await tap("ask", "change");
    expect(texts().at(-1)).toBe("email?");
    await dm("new@b.co");
    expect(email.mock.calls.map(([m]) => m.to)).toEqual(["new@b.co"]);

    await known();
    await dm("other@b.co");
    expect(email.mock.calls.map(([m]) => m.to)).toEqual(["other@b.co"]);
    expect(contact().email).toBe("other@b.co");
  });

  it("comes after the follow check for someone who unfollowed", async () => {
    await known();
    graph.follows = false;
    graph.messages.length = 0;
    await comment();
    expect(texts()).toEqual(["follow first"]);
    await tap("gate", "check");
    expect(texts()).toEqual(["follow first", "not yet"]);
    expect(email).not.toHaveBeenCalled();

    graph.follows = true;
    vi.setSystemTime(Date.now() + 15_000);
    await tap("gate", "check");
    expect(texts().at(-1)).toBe("send to a@b.co?");
    await tap("ask", "keep");
    expect(email.mock.calls.map(([m]) => m.to)).toEqual(["a@b.co"]);
  });

  it("is used without a word, or asked again, when the step says so", async () => {
    for (const [ifKnown, first] of [["skip", "sent"], ["ask", "email?"]] as const) {
      await known();
      const { definition } = db.tables.flows[0] as { definition: { nodes: FlowNode[] } };
      const ask = definition.nodes[1];
      if (ask.type === "ask") ask.data.ifKnown = ifKnown;
      graph.messages.length = 0;
      await comment();
      expect(texts()).toEqual([first]);
    }
  });
});

describe("one thing at a time", () => {
  it("answers a comment once", async () => {
    world([message("a", "hi")]);
    await comment("وكيل", "same");
    expect(await comment("وكيل", "same")).toBe("duplicate");
    expect(graph.messages).toHaveLength(1);
  });

  it("ignores a redelivered tap and a double tap", async () => {
    world([menu("menu", { a: "x" }), message("x", LINK)]);
    await comment();
    await tap("menu", "a", "same");
    expect(await tap("menu", "a", "same")).toEqual({ status: "duplicate" });
    expect(await tap("menu", "a")).toEqual({ status: "duplicate" });
    expect(graph.linksSent()).toHaveLength(1);
  });

  it("sends once when two taps arrive together", async () => {
    world([menu("menu", { a: "x" }), message("x", LINK)]);
    await comment();
    await Promise.all([tap("menu", "a"), tap("menu", "a")]);
    expect(graph.linksSent()).toHaveLength(1);
  });

  it("ignores somebody else's button and an unknown run", async () => {
    world([menu("menu", { a: "x" }), message("x", LINK)]);
    await comment();
    expect(await tap("menu", "a", "p1", run().id, "stranger")).toEqual({ status: "ignored" });
    expect(await tap("menu", "a", "p2", "nope")).toEqual({ status: "ignored" });
    db.tables.flows[0].is_active = false;
    expect(await tap("menu", "a", "p3")).toEqual({ status: "ignored" });
    expect(graph.linksSent()).toHaveLength(0);
  });
});

describe("Meta's one message per comment", () => {
  it("holds the second message until the person writes", async () => {
    world([message("a", "first", "b"), message("b", "second")]);
    await comment();
    expect(texts()).toEqual(["first"]);
    expect(run()).toMatchObject({ status: "waiting_contact", node_id: "b" });

    // A photo counts too: any message opens the window.
    expect(await dm(undefined, { attachments: [{ type: "image" }] })).toBe("processed_by_flow");
    expect(texts()).toEqual(["first", "second"]);
    expect(run().status).toBe("completed");
  });

  it("doesn't take an unsent message as an answer", async () => {
    world([message("a", "first", "b"), message("b", "second")]);
    await comment();
    expect(await dm(undefined, { is_deleted: true })).toBe("skipped_echo");
    expect(texts()).toEqual(["first"]);
  });

  it("sends the file as a link first, and as a file after a tap", async () => {
    world([fileStep()]);
    await comment();
    expect(texts()[0]).toContain(`https://files.test/${USER_ID}/x.pdf`);

    world([menu("menu", { a: "file" }), fileStep()]);
    graph.messages.length = 0;
    await comment();
    await tap("menu", "a");
    expect(graph.messages[1].message.attachment).toEqual({
      type: "file",
      payload: { url: `https://files.test/${USER_ID}/x.pdf?token=t` },
    });
    expect(texts().at(-1)).toBe("enjoy");
  });
});

describe("buttons", () => {
  it("falls back to text, and typing the title works like a tap", async () => {
    world([menu("menu", { a: "x", b: "y" }), message("x", "X"), message("y", "Y")]);
    graph.onMessage = (body) =>
      body.message.attachment ? graphError(400, 100, "template not allowed") : undefined;
    await comment();
    expect(texts().at(-1)).toContain("pick b");
    await dm("Pick B");
    expect(texts().at(-1)).toBe("Y");
  });

  it("does not resend when the first send may have worked", async () => {
    world([menu("menu", { a: "x" }), message("x", "X")]);
    graph.onMessage = () => graphError(500, 2, "maybe");
    await comment();
    expect(graph.messages).toHaveLength(1);
    expect(run().status).toBe("failed");
    expect(db.tables.automation_events[0].dm_status).toBe("failed");
  });

  it("handles quick replies through the messages webhook", async () => {
    world([menu("menu", { a: "x" }, "quick_replies"), message("x", "X")]);
    await comment();
    const sent = graph.messages[0].message as unknown as { quick_replies: { payload: string }[] };
    await dm("pick a", { quick_reply: { payload: sent.quick_replies[0].payload } });
    expect(texts().at(-1)).toBe("X");
  });
});

describe("waiting", () => {
  it("parks a long wait and resumes it once, when due", async () => {
    world([menu("menu", { a: "wait" }), delay(2, "hours", "x"), message("x", "later")]);
    await comment();
    await tap("menu", "a");
    expect(run()).toMatchObject({ status: "waiting_delay", node_id: "x" });
    expect(await resumeDueRuns(db.client)).toEqual({ resumed: 0, closed: 0 });

    vi.setSystemTime(Date.now() + 2 * 3_600_000 + 1000);
    expect(await resumeDueRuns(db.client)).toEqual({ resumed: 1, closed: 0 });
    expect(texts().at(-1)).toBe("later");
    expect(await resumeDueRuns(db.client)).toEqual({ resumed: 0, closed: 0 });
  });

  it("holds the message when the wait outlived the 24-hour window", async () => {
    world([menu("menu", { a: "wait" }), delay(30, "hours", "x"), message("x", "later")]);
    await comment();
    await tap("menu", "a");
    vi.setSystemTime(Date.now() + 31 * 3_600_000);
    await resumeDueRuns(db.client);
    expect(run().status).toBe("waiting_contact");
    await dm("مرحبا");
    expect(texts().at(-1)).toBe("later");
  });

  it("drops the wait when the flow was turned off", async () => {
    world([menu("menu", { a: "wait" }), delay(1, "hours", "x"), message("x", "later")]);
    await comment();
    await tap("menu", "a");
    db.tables.flows[0].is_active = false;
    vi.setSystemTime(Date.now() + 3_700_000);
    await resumeDueRuns(db.client);
    expect(run().status).toBe("cancelled");
    expect(texts()).not.toContain("later");
  });

  it("closes a run that died half way instead of sending again", async () => {
    world([message("a", "hi")]);
    await comment();
    Object.assign(run(), { status: "running", updated_at: "2026-01-01T00:00:00Z" });
    expect(await resumeDueRuns(db.client)).toEqual({ resumed: 0, closed: 1 });
    expect(graph.messages).toHaveLength(1);
  });
});

describe("which automation answers", () => {
  const simple = () => Object.assign(db.tables.reel_automations[0], { is_active: true });

  it("prefers the reel's flow, then its simple automation, then an any-reel flow", async () => {
    world([message("a", "from flow")]);
    simple();
    await comment();
    expect(texts().at(-1)).toBe("from flow");

    db.tables.flows[0].ig_media_id = null;
    await comment();
    expect(texts().at(-1)).toContain(LINK);

    db.tables.reel_automations[0].keywords = ["سعر"];
    await comment();
    expect(texts().at(-1)).toBe("from flow");
    expect(await comment("مرحبا")).toBe("skipped_no_match");
  });

  it("falls back to the simple automation when the flow's keywords don't match", async () => {
    world([message("a", "from flow")], { keywords: ["سعر"] });
    simple();
    await comment();
    expect(texts().at(-1)).toContain(LINK);
  });

  it("starts from a DM and from a story reply, each with its own flow", async () => {
    world([message("a", "dm flow")], { trigger_type: "dm" });
    expect(await dm("بدي وكيل")).toBe("processed_by_flow");
    expect(texts()).toEqual(["dm flow"]);
    expect(await dm("وكيل", { reply_to: { story: { id: "s" } } })).toBe("skipped_story_reply");

    db.tables.flows[0].trigger_type = "story_reply";
    expect(await dm("وكيل", { reply_to: { story: { id: "s" } } })).toBe("processed_by_flow");
    expect(await dm("وكيل")).toBe("skipped_no_match");
  });

  it("answers 'any message' once a day", async () => {
    world([message("a", "hello")], { trigger_type: "dm", match_mode: "any", keywords: [] });
    await dm("one");
    expect(await dm("two")).toBe("skipped_no_match");
    expect(texts()).toEqual(["hello"]);
  });
});

describe("conditions, tags and loops", () => {
  it("branches on a tag it just added", async () => {
    world([
      { ...at, id: "t", type: "tag", out: { next: "c" }, data: { action: "add", tag: "vip" } },
      {
        ...at,
        id: "c",
        type: "condition",
        out: { yes: "y", no: "n" },
        data: { test: "has_tag", tag: "vip", fieldKey: "", value: "" },
      },
      message("y", "vip"),
      message("n", "regular"),
    ]);
    await comment();
    expect(texts()).toEqual(["vip"]);
    expect(contact().tags).toEqual(["vip"]);
  });

  it("stops a circle", async () => {
    const tag = (id: string, next: string): FlowNode => ({
      ...at,
      id,
      type: "tag",
      out: { next },
      data: { action: "add", tag: "x" },
    });
    world([tag("a", "b"), tag("b", "a")]);
    await comment();
    expect(run().status).toBe("failed");
  });
});
