// Ready-made flows and the defaults of a new step. Pure; the texts come from the
// owner's dictionary so an Arabic dashboard starts from Arabic messages.

import type { Dict } from "@/lib/i18n/dictionaries";
import type { FlowDefinition, FlowNode, FlowNodeType, FlowTrigger } from "./definition";
import type { ReelAutomation } from "@/lib/auto-reply/types";

type Texts = Dict["flows"]["defaults"];

export const TEMPLATE_IDS = ["follow_link", "email_file", "dm_file", "menu", "blank"] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

const STEP_X = 300;

export function newNode(
  type: FlowNodeType,
  id: string,
  position: { x: number; y: number },
  t: Texts,
  profileUrl: string
): FlowNode {
  const base = { id, position, out: {} };
  switch (type) {
    case "message":
      return { ...base, type, data: { text: "", style: "buttons", buttons: [] } };
    case "follow_gate":
      return {
        ...base,
        type,
        data: {
          openText: t.gateOpen,
          openTitle: t.gateOpenButton,
          text: t.gateText,
          profileUrl,
          followTitle: t.gateFollow,
          checkTitle: t.gateCheck,
          notFollowingText: t.gateNotYet,
          checkFailedText: t.gateFailed,
        },
      };
    case "ask":
      return {
        ...base,
        type,
        data: {
          question: t.askEmail,
          field: "email",
          fieldKey: "",
          invalidText: t.askInvalid,
          ifKnown: "confirm",
          confirmText: t.askConfirm,
          confirmTitle: t.askConfirmYes,
          changeTitle: t.askConfirmChange,
        },
      };
    case "send_file":
      return { ...base, type, data: { fileId: null, caption: "" } };
    case "send_email":
      return {
        ...base,
        type,
        data: {
          subject: "",
          body: "",
          fileIds: [],
          buttonTitle: "",
          buttonUrl: "",
          fromName: "",
          replyTo: "",
        },
      };
    case "delay":
      return { ...base, type, data: { amount: 1, unit: "hours" } };
    case "condition":
      return { ...base, type, data: { test: "follows", tag: "", fieldKey: "", value: "" } };
    case "split":
      return { ...base, type, data: { percent: 50 } };
    case "tag":
      return { ...base, type, data: { action: "add", tag: "" } };
    case "notify":
      return { ...base, type, data: { message: t.notify } };
  }
}

/** Lays steps out left to right and links each one's "next" to the one after. */
function chain(nodes: FlowNode[]): FlowDefinition {
  return {
    start: nodes[0]?.id ?? null,
    nodes: nodes.map((node, i) => ({
      ...node,
      position: { x: i * STEP_X, y: 0 },
      out: nodes[i + 1] ? { ...node.out, next: nodes[i + 1].id } : node.out,
    })),
  };
}

export function buildTemplate(id: TemplateId, t: Texts, profileUrl: string): FlowDefinition {
  const make = <T extends FlowNodeType>(type: T, nodeId: string) =>
    newNode(type, nodeId, { x: 0, y: 0 }, t, profileUrl) as Extract<FlowNode, { type: T }>;

  const gate = make("follow_gate", "gate");
  switch (id) {
    case "blank":
      return { start: null, nodes: [] };

    case "follow_link": {
      const link = make("message", "link");
      link.data.text = t.linkText;
      link.data.buttons = [{ id: "open", kind: "url", title: t.linkButton, url: "" }];
      return chain([gate, link]);
    }

    case "email_file": {
      const ask = make("ask", "ask_email");
      const email = make("send_email", "email");
      email.data.subject = t.emailSubject;
      email.data.body = t.emailBody;
      const done = make("message", "done");
      done.data.text = t.emailSent;
      const failed = make("message", "failed");
      failed.data.text = t.emailFailed;
      // The question comes first: answering it is what lets Meta tell us whether
      // they follow, so followers go straight through and never see the gate.
      const flow = chain([ask, gate, email, done]);
      const sender = flow.nodes.find((n) => n.id === "email")!;
      sender.out.error = "failed";
      flow.nodes.push({ ...failed, position: { x: 3 * STEP_X, y: 220 } });
      return flow;
    }

    case "dm_file": {
      const file = make("send_file", "file");
      file.data.caption = t.fileCaption;
      return chain([gate, file]);
    }

    case "menu": {
      const menu = make("message", "menu");
      menu.data.text = t.menuText;
      menu.data.buttons = [
        { id: "first", kind: "reply", title: t.menuFirst, url: "" },
        { id: "second", kind: "reply", title: t.menuSecond, url: "" },
      ];
      menu.out = { first: "answer_1", second: "answer_2" };
      const first = make("message", "answer_1");
      first.position = { x: STEP_X, y: -120 };
      first.data.text = t.menuAnswer;
      const second = make("message", "answer_2");
      second.position = { x: STEP_X, y: 140 };
      second.data.text = t.menuAnswer;
      return { start: "menu", nodes: [menu, first, second] };
    }
  }
}

/** The same behaviour as a simple comment automation, as an editable flow. */
export function fromAutomation(
  automation: ReelAutomation,
  t: Texts,
  profileUrl: string
): { trigger: FlowTrigger; definition: FlowDefinition } {
  const message = newNode("message", "link", { x: 0, y: 0 }, t, profileUrl);
  if (message.type === "message") {
    message.data.text = automation.dm_message;
    if (automation.dm_link) {
      message.data.buttons = [
        { id: "open", kind: "url", title: t.linkButton, url: automation.dm_link },
      ];
    }
  }
  const gate = newNode("follow_gate", "gate", { x: 0, y: 0 }, t, profileUrl);
  return {
    trigger: {
      type: "comment",
      mediaId: automation.ig_media_id,
      mediaCaption: automation.media_caption,
      mediaPermalink: automation.media_permalink,
      mediaThumbnail: automation.media_thumbnail_url,
      keywords: automation.keywords,
      matchMode: automation.match_mode,
      publicReplies: automation.public_reply_templates,
    },
    definition: chain(automation.follow_gate ? [gate, message] : [message]),
  };
}
