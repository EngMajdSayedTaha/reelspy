"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { AlertCircle, AlertTriangle, ExternalLink, Zap } from "lucide-react";
import { ReelThumb } from "@/components/automations/ReelThumb";
import { cn } from "@/lib/utils";
import { useDict } from "@/lib/i18n/I18nProvider";
import { nodeExits, type FlowNode, type FlowTrigger } from "@/lib/flows/definition";
import { STEP_ICONS, exitLabel, stepSummary } from "./step-meta";

export const TRIGGER_ID = "__trigger";

export type Severity = "error" | "warning" | null;

export type StepCanvasNode = Node<
  { step: FlowNode; severity: Severity; fileNames: ReadonlyMap<string, string> },
  "step"
>;
export type TriggerCanvasNode = Node<{ trigger: FlowTrigger; severity: Severity }, "trigger">;
export type CanvasNode = StepCanvasNode | TriggerCanvasNode;

const CARD = "w-[250px] rounded-xl border bg-card text-start text-card-foreground shadow-sm";
const HANDLE = "!size-3.5 !border-2 !border-card !bg-accent-brand";

function border(selected: boolean, severity: Severity): string {
  if (selected) return "border-accent-brand ring-2 ring-accent-brand/30";
  if (severity === "error") return "border-danger";
  return "border-border-strong";
}

function Mark({ severity }: { severity: Severity }) {
  if (severity === "error") return <AlertCircle className="ms-auto size-4 shrink-0 text-danger" />;
  if (severity === "warning") {
    return <AlertTriangle className="ms-auto size-4 shrink-0 text-warning" />;
  }
  return null;
}

export function StepNode({ data, selected }: NodeProps<StepCanvasNode>) {
  const dict = useDict().flows;
  const { step, severity, fileNames } = data;
  const Icon = STEP_ICONS[step.type];
  const links = step.type === "message" ? step.data.buttons.filter((b) => b.kind === "url") : [];

  return (
    <div className={cn(CARD, border(selected, severity))}>
      <Handle type="target" position={Position.Left} className={HANDLE} />
      <div className="flex items-center gap-2 px-3 pt-2.5 text-xs font-medium text-muted-foreground">
        <Icon className="size-4 shrink-0 text-accent-brand" />
        <span dir="auto">{dict.nodes[step.type].name}</span>
        <Mark severity={severity} />
      </div>
      <p dir="auto" className="line-clamp-3 whitespace-pre-line break-words px-3 pb-2.5 pt-1.5 text-sm">
        {stepSummary(step, dict, fileNames) || dict.issues.textRequired}
      </p>
      {links.map((button) => (
        <div
          key={button.id}
          className="mx-3 mb-1.5 flex items-center justify-center gap-1.5 rounded-lg bg-secondary px-2 py-1 text-xs"
        >
          <span dir="auto" className="truncate">
            {button.title}
          </span>
          <ExternalLink className="size-3 shrink-0" />
        </div>
      ))}
      <div className="border-t border-border">
        {nodeExits(step).map((exit) => (
          <div key={exit} className="relative px-3 py-1.5 text-end text-xs text-muted-foreground">
            <span dir="auto" className="block truncate">
              {exitLabel(step, exit, dict)}
            </span>
            <Handle type="source" id={exit} position={Position.Right} className={HANDLE} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function TriggerNode({ data, selected }: NodeProps<TriggerCanvasNode>) {
  const dict = useDict().flows;
  const { trigger, severity } = data;
  return (
    <div className={cn(CARD, border(selected, severity))}>
      <div className="flex items-center gap-2 px-3 pt-2.5 text-xs font-medium text-muted-foreground">
        <Zap className="size-4 shrink-0 text-success" />
        <span dir="auto">{dict.trigger.title}</span>
        <Mark severity={severity} />
      </div>
      <p dir="auto" className="px-3 pt-1.5 text-sm font-medium">
        {dict.trigger.type[trigger.type]}
      </p>
      <p dir="auto" className="truncate px-3 pt-0.5 text-xs text-muted-foreground">
        {trigger.matchMode === "any" ? dict.trigger.mode.any : trigger.keywords.join("، ")}
      </p>
      {trigger.type === "comment" ? (
        <div className="flex items-center gap-2 px-3 pt-1.5 text-xs text-muted-foreground">
          {trigger.mediaId ? <ReelThumb src={trigger.mediaThumbnail} className="h-10 w-8 rounded" /> : null}
          <span dir="auto" className="line-clamp-2 min-w-0 break-words">
            {trigger.mediaId ? trigger.mediaCaption || dict.trigger.noCaption : dict.trigger.anyReel}
          </span>
        </div>
      ) : null}
      <div className="pb-2.5" />
      <div className="relative border-t border-border px-3 py-1.5 text-end text-xs text-muted-foreground">
        <span dir="auto">{dict.builder.start}</span>
        <Handle type="source" id="next" position={Position.Right} className={HANDLE} />
      </div>
    </div>
  );
}

export const NODE_COMPONENTS = { step: StepNode, trigger: TriggerNode };
