import {
  Bell,
  Clock,
  FileText,
  GitBranch,
  HelpCircle,
  Mail,
  MessageSquare,
  Shuffle,
  Tag,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import type { FlowNode, FlowNodeType } from "@/lib/flows/definition";
import type { Dict } from "@/lib/i18n/dictionaries";

export const STEP_ICONS: Record<FlowNodeType, LucideIcon> = {
  message: MessageSquare,
  follow_gate: UserCheck,
  ask: HelpCircle,
  send_file: FileText,
  send_email: Mail,
  delay: Clock,
  condition: GitBranch,
  split: Shuffle,
  tag: Tag,
  notify: Bell,
};

/** What a step says about itself on the canvas and in lists of steps. */
export function stepSummary(
  node: FlowNode,
  dict: Dict["flows"],
  fileNames: ReadonlyMap<string, string>
): string {
  switch (node.type) {
    case "message":
      return node.data.text;
    case "follow_gate":
      return node.data.text;
    case "ask":
      return node.data.question;
    case "send_file":
      return fileNames.get(node.data.fileId ?? "") ?? dict.fields.chooseFile;
    case "send_email":
      return node.data.subject || dict.issues.emailSubject;
    case "delay":
      return `${node.data.amount} ${dict.fields.unit[node.data.unit]}`;
    case "condition": {
      const { test, tag, fieldKey, value } = node.data;
      const label = dict.fields.tests[test];
      if (test === "has_tag") return `${label}: ${tag}`;
      if (test === "field_equals") return `${fieldKey} = ${value}`;
      return label;
    }
    case "split":
      return `${dict.exits.a} ${node.data.percent}% · ${dict.exits.b} ${100 - node.data.percent}%`;
    case "tag":
      return `${node.data.action === "add" ? "+" : "−"} ${node.data.tag}`;
    case "notify":
      return node.data.message;
  }
}

export function stepLabel(
  node: FlowNode,
  dict: Dict["flows"],
  fileNames: ReadonlyMap<string, string>
): string {
  const summary = stepSummary(node, dict, fileNames).replace(/\s+/g, " ").trim();
  const short = summary.length > 28 ? `${summary.slice(0, 28)}…` : summary;
  return short ? `${dict.nodes[node.type].name}: ${short}` : dict.nodes[node.type].name;
}

export function exitLabel(node: FlowNode, exit: string, dict: Dict["flows"]): string {
  if (node.type === "message") {
    const button = node.data.buttons.find((b) => b.id === exit);
    if (button) return button.title || dict.fields.buttonTitle;
  }
  return dict.exits[exit as keyof typeof dict.exits] ?? exit;
}
