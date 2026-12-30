// Checks a flow before it goes live. Errors block activation; warnings point at
// something that will work differently from what the canvas suggests.

import {
  MAX_BUTTONS,
  MAX_BUTTON_TEXT,
  MAX_BUTTON_TITLE,
  MAX_DELAY_DAYS,
  MAX_EMAIL_FILES_BYTES,
  MAX_TEXT_BYTES,
  byteLength,
  delayMs,
  isEmail,
  isHttpsUrl,
  nodeExits,
  replyButtons,
  type FlowDefinition,
  type FlowNode,
  type FlowTrigger,
} from "./definition";

export type IssueCode =
  | "noStart"
  | "keywordsRequired"
  | "textRequired"
  | "textTooLong"
  | "buttonTextTooLong"
  | "buttonTitle"
  | "buttonUrl"
  | "tooManyButtons"
  | "quickReplyUrl"
  | "profileUrl"
  | "fieldKey"
  | "fileMissing"
  | "emailSubject"
  | "emailBody"
  | "emailFilesTooBig"
  | "replyTo"
  | "delayRange"
  | "tagRequired"
  | "conditionValue"
  | "loop"
  | "unreachable"
  | "emailNeverAsked"
  | "firstFileAsLink"
  | "waitsForReply";

export type FlowIssue = {
  /** null: about the trigger or the flow as a whole. */
  nodeId: string | null;
  code: IssueCode;
  severity: "error" | "warning";
};

const WARNINGS = new Set<IssueCode>([
  "unreachable",
  "emailNeverAsked",
  "firstFileAsLink",
  "waitsForReply",
]);

const SENDS_DM = new Set<FlowNode["type"]>(["message", "follow_gate", "ask", "send_file"]);

/** Steps that stop until the person does something, or time passes. */
function pauses(node: FlowNode): boolean {
  if (node.type === "message") return replyButtons(node).length > 0;
  return node.type === "follow_gate" || node.type === "ask" || node.type === "delay";
}

function nodeProblems(node: FlowNode, files: ReadonlyMap<string, number>): IssueCode[] {
  const problems: IssueCode[] = [];
  const text = (value: string, max = MAX_TEXT_BYTES) => {
    if (!value.trim()) problems.push("textRequired");
    else if (byteLength(value) > max) problems.push("textTooLong");
  };
  const buttonText = (value: string) => {
    text(value);
    if (value.length > MAX_BUTTON_TEXT) problems.push("buttonTextTooLong");
  };
  const title = (value: string) => {
    if (!value.trim() || value.trim().length > MAX_BUTTON_TITLE) problems.push("buttonTitle");
  };

  switch (node.type) {
    case "message": {
      const { buttons, style } = node.data;
      if (buttons.length > 0 && style === "buttons") buttonText(node.data.text);
      else text(node.data.text);
      if (style === "buttons" && buttons.length > MAX_BUTTONS) problems.push("tooManyButtons");
      for (const button of buttons) {
        title(button.title);
        if (button.kind !== "url") continue;
        if (style === "quick_replies") problems.push("quickReplyUrl");
        else if (!isHttpsUrl(button.url)) problems.push("buttonUrl");
      }
      break;
    }
    case "follow_gate":
      buttonText(node.data.openText);
      title(node.data.openTitle);
      buttonText(node.data.text);
      buttonText(node.data.notFollowingText);
      text(node.data.checkFailedText);
      title(node.data.followTitle);
      title(node.data.checkTitle);
      if (!isHttpsUrl(node.data.profileUrl)) problems.push("profileUrl");
      break;
    case "ask":
      text(node.data.question);
      if (node.data.field !== "custom") text(node.data.invalidText);
      if (node.data.field === "custom" && !node.data.fieldKey.trim()) problems.push("fieldKey");
      if (node.data.ifKnown === "confirm") {
        buttonText(node.data.confirmText);
        title(node.data.confirmTitle);
        title(node.data.changeTitle);
      }
      break;
    case "send_file":
      if (!node.data.fileId || !files.has(node.data.fileId)) problems.push("fileMissing");
      if (byteLength(node.data.caption) > MAX_TEXT_BYTES) problems.push("textTooLong");
      break;
    case "send_email": {
      const { subject, body, fileIds, buttonTitle, buttonUrl, replyTo } = node.data;
      if (!subject.trim()) problems.push("emailSubject");
      if (!body.trim()) problems.push("emailBody");
      if (fileIds.some((id) => !files.has(id))) problems.push("fileMissing");
      const total = fileIds.reduce((sum, id) => sum + (files.get(id) ?? 0), 0);
      if (total > MAX_EMAIL_FILES_BYTES) problems.push("emailFilesTooBig");
      if ((buttonTitle.trim() || buttonUrl.trim()) && !(buttonTitle.trim() && isHttpsUrl(buttonUrl))) {
        problems.push("buttonUrl");
      }
      if (replyTo.trim() && !isEmail(replyTo.trim())) problems.push("replyTo");
      break;
    }
    case "delay": {
      const ms = delayMs(node.data);
      if (ms < 1000 || ms > MAX_DELAY_DAYS * 86_400_000) problems.push("delayRange");
      break;
    }
    case "condition":
      if (node.data.test === "has_tag" && !node.data.tag.trim()) problems.push("tagRequired");
      if (node.data.test === "field_equals" && !(node.data.fieldKey.trim() && node.data.value.trim())) {
        problems.push("conditionValue");
      }
      break;
    case "tag":
      if (!node.data.tag.trim()) problems.push("tagRequired");
      break;
    case "notify":
      if (!node.data.message.trim()) problems.push("textRequired");
      break;
  }
  return [...new Set(problems)];
}

/** @param files the owner's uploaded files: id → size in bytes */
export function validateFlow(
  definition: FlowDefinition,
  trigger: Pick<FlowTrigger, "type" | "matchMode" | "keywords">,
  files: ReadonlyMap<string, number>
): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const add = (nodeId: string | null, code: IssueCode) =>
    issues.push({ nodeId, code, severity: WARNINGS.has(code) ? "warning" : "error" });

  const byId = new Map(definition.nodes.map((n) => [n.id, n]));
  // Links are read through nodeExits so a deleted button's old link is ignored.
  const targets = (node: FlowNode) =>
    nodeExits(node)
      .map((exit) => byId.get(node.out[exit] ?? ""))
      .filter((n): n is FlowNode => n !== undefined);

  if (trigger.matchMode !== "any" && trigger.keywords.length === 0) add(null, "keywordsRequired");

  const start = byId.get(definition.start ?? "");
  if (!start) add(null, "noStart");

  for (const node of definition.nodes) {
    for (const code of nodeProblems(node, files)) add(node.id, code);
  }
  if (!start) return issues;

  // Reachability.
  const reached = new Set<string>();
  const queue = [start];
  while (queue.length > 0) {
    const node = queue.pop()!;
    if (reached.has(node.id)) continue;
    reached.add(node.id);
    queue.push(...targets(node));
  }
  for (const node of definition.nodes) if (!reached.has(node.id)) add(node.id, "unreachable");
  const live = definition.nodes.filter((n) => reached.has(n.id));

  // A circle nothing pauses in would send messages forever.
  const state = new Map<string, "open" | "done">();
  const looping = (node: FlowNode): boolean => {
    if (pauses(node)) return false;
    if (state.get(node.id) === "open") return true;
    if (state.get(node.id) === "done") return false;
    state.set(node.id, "open");
    const found = targets(node).some(looping);
    state.set(node.id, "done");
    return found;
  };
  for (const node of live) {
    if (looping(node)) {
      add(node.id, "loop");
      break;
    }
  }

  const asksEmail = live.some((n) => n.type === "ask" && n.data.field === "email");
  if (!asksEmail) {
    for (const node of live) if (node.type === "send_email") add(node.id, "emailNeverAsked");
  }

  // After a comment Meta allows one DM until the person answers, so a second DM
  // with nothing to tap in between is held back.
  if (trigger.type === "comment") {
    const seen = new Set<string>();
    const walk = (node: FlowNode, sent: boolean) => {
      const key = `${node.id}:${sent}`;
      if (seen.has(key)) return;
      seen.add(key);
      const sends = SENDS_DM.has(node.type);
      if (sends && sent) {
        if (!issues.some((i) => i.nodeId === node.id && i.code === "waitsForReply")) {
          add(node.id, "waitsForReply");
        }
        return;
      }
      if (sends && node.type === "send_file") add(node.id, "firstFileAsLink");
      if (pauses(node) && node.type !== "delay") return;
      for (const next of targets(node)) walk(next, sent || sends);
    };
    walk(start, false);
  }

  return issues;
}

export function hasErrors(issues: FlowIssue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}
