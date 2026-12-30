import { describe, expect, it } from "vitest";
import { contactsCsv } from "@/lib/flows/csv";
import { byteLength, definitionSchema, type FlowDefinition } from "@/lib/flows/definition";
import { flowEmail } from "@/lib/flows/email";
import { TEMPLATE_IDS, buildTemplate, fromAutomation, newNode } from "@/lib/flows/templates";
import type { FlowContact } from "@/lib/flows/types";
import { attachmentType, clipToBytes, personalise, readAnswer } from "@/lib/flows/values";
import { hasErrors, validateFlow } from "@/lib/flows/validate";
import { getDictionary } from "@/lib/i18n/dictionaries";
import type { ReelAutomation } from "@/lib/auto-reply/types";

const PROFILE = "https://www.instagram.com/me";
type Trigger = Parameters<typeof validateFlow>[1];
const comment: Trigger = { type: "comment", matchMode: "any", keywords: [] };
const contact: FlowContact = {
  id: "c",
  user_id: "u",
  sender_id: "s",
  username: "sara",
  name: null,
  email: "s@x.co",
  phone: "+963999888777",
  tags: ["vip"],
  fields: { City: "=HYPERLINK(1)" },
  last_inbound_at: null,
  created_at: "2026-01-01",
  updated_at: "2026-01-01",
};
const codes = (d: FlowDefinition, trigger = comment) =>
  validateFlow(d, trigger, new Map()).map((i) => i.code);

describe("templates", () => {
  it.each(["en", "ar"] as const)("are valid once the owner's own content is in (%s)", (locale) => {
    const t = getDictionary(locale).flows.defaults;
    for (const id of TEMPLATE_IDS) {
      const flow = buildTemplate(id, t, PROFILE);
      expect(definitionSchema.safeParse(flow).success).toBe(true);
      const errors = validateFlow(flow, comment, new Map()).filter((i) => i.severity === "error");
      const expected = { follow_link: ["buttonUrl"], dm_file: ["fileMissing"], blank: ["noStart"] };
      expect(errors.map((e) => e.code)).toEqual(expected[id as keyof typeof expected] ?? []);
    }
  });

  it("turns a simple automation into the same flow", () => {
    const { definition, trigger } = fromAutomation(
      {
        ig_media_id: "m",
        media_caption: null,
        media_permalink: null,
        media_thumbnail_url: null,
        keywords: ["link"],
        match_mode: "contains",
        public_reply_templates: ["a", "b"],
        dm_message: "here",
        dm_link: "https://x.co",
        follow_gate: true,
      } as unknown as ReelAutomation,
      getDictionary("ar").flows.defaults,
      PROFILE
    );
    expect(definition.nodes.map((n) => n.type)).toEqual(["follow_gate", "message"]);
    expect(trigger.publicReplies).toEqual(["a", "b"]);
    expect(validateFlow(definition, trigger, new Map())).toEqual([]);
  });
});

describe("the email-a-file template", () => {
  it("checks the follow before anything else", () => {
    const flow = buildTemplate("email_file", getDictionary("en").flows.defaults, PROFILE);
    expect(flow.nodes.find((n) => n.id === flow.start)?.type).toBe("follow_gate");
  });
});

describe("flows saved before the follow and confirm messages", () => {
  it("still open, and keep skipping an answer they already have", () => {
    const flow = buildTemplate("email_file", getDictionary("en").flows.defaults, PROFILE);
    const old = JSON.parse(JSON.stringify(flow));
    for (const node of old.nodes) {
      for (const key of ["openText", "openTitle", "ifKnown", "confirmText", "confirmTitle", "changeTitle"]) {
        delete node.data[key];
      }
      if (node.type === "ask") node.data.skipIfKnown = true;
    }
    const parsed = definitionSchema.parse(old);
    const ask = parsed.nodes.find((n) => n.type === "ask");
    expect(ask?.type === "ask" && ask.data.ifKnown).toBe("skip");
    expect(parsed.nodes).toHaveLength(flow.nodes.length);
  });
});

describe("validateFlow", () => {
  const t = getDictionary("en").flows.defaults;
  const at = { x: 0, y: 0 };

  it("wants keywords, and flags steps nothing leads to", () => {
    const flow = buildTemplate("menu", t, PROFILE);
    flow.nodes[0].out = {};
    const found = codes(flow, { type: "dm", matchMode: "contains", keywords: [] });
    expect(found).toEqual(["keywordsRequired", "unreachable", "unreachable"]);
  });

  it("finds a circle, but allows one with a pause in it", () => {
    const a = newNode("tag", "a", at, t, PROFILE);
    const b = newNode("tag", "b", at, t, PROFILE);
    if (a.type === "tag" && b.type === "tag") a.data.tag = b.data.tag = "x";
    a.out = { next: "b" };
    b.out = { next: "a" };
    expect(codes({ start: "a", nodes: [a, b] })).toEqual(["loop"]);
    const wait = newNode("delay", "b", at, t, PROFILE);
    wait.out = { next: "a" };
    expect(codes({ start: "a", nodes: [a, wait] })).toEqual([]);
  });

  it("warns about a second message right after a comment, not after a DM", () => {
    const first = newNode("message", "a", at, t, PROFILE);
    const second = newNode("message", "b", at, t, PROFILE);
    if (first.type === "message" && second.type === "message") first.data.text = second.data.text = "hi";
    first.out = { next: "b" };
    const flow = { start: "a", nodes: [first, second] };
    expect(codes(flow)).toEqual(["waitsForReply"]);
    expect(hasErrors(validateFlow(flow, comment, new Map()))).toBe(false);
    expect(codes(flow, { type: "dm", matchMode: "any", keywords: [] })).toEqual([]);
  });

  it("counts Arabic letters as two bytes", () => {
    const node = newNode("message", "a", at, t, PROFILE);
    if (node.type === "message") node.data.text = "م".repeat(501);
    expect(codes({ start: "a", nodes: [node] })).toEqual(["textTooLong"]);
  });
});

describe("values", () => {
  it("fills in what is known and nothing for the rest", () => {
    expect(personalise("{{name}} {{ Email }} {{city}} {{comment}} {{nope}}.", contact, "hi")).toBe(
      "sara s@x.co =HYPERLINK(1) hi ."
    );
    expect(personalise("{{name}}", null, null)).toBe("");
  });

  it("reads emails and phone numbers out of a sentence", () => {
    expect(readAnswer("email", "إيميلي: Me.Too+1@Mail.example.COM.")).toBe("me.too+1@mail.example.com");
    expect(readAnswer("email", "me at mail")).toBeNull();
    expect(readAnswer("phone", "رقمي ٠٩٩٩ ٨٨٨ ٧٧٧")).toBe("0999888777");
    expect(readAnswer("phone", "+963 (999) 888-777")).toBe("+963999888777");
    expect(readAnswer("phone", "123")).toBeNull();
    expect(readAnswer("custom", "  ")).toBeNull();
  });

  it("clips by bytes without breaking a letter", () => {
    const clipped = clipToBytes("م".repeat(600));
    expect(byteLength(clipped)).toBeLessThanOrEqual(1000);
    expect(clipped.endsWith("م…")).toBe(true);
    expect(clipToBytes("short")).toBe("short");
  });

  it("knows what Instagram can show in a chat", () => {
    const MB = 1024 * 1024;
    expect(attachmentType("application/pdf", MB)).toBe("file");
    expect(attachmentType("image/png", 9 * MB)).toBeNull();
    expect(attachmentType("application/zip", MB)).toBeNull();
  });
});

describe("output that leaves the app", () => {
  it("escapes the email", () => {
    const { html } = flowEmail({ body: "<script>\nx", button: { title: "<", url: 'https://x.co/"' } });
    expect(html).toContain("&lt;script&gt;<br>x");
    expect(html).not.toContain('x.co/""');
  });

  it("defuses formulas in the export but keeps phone numbers", () => {
    const csv = contactsCsv([contact]);
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
    expect(csv).toContain(`"+963999888777"`);
  });
});
