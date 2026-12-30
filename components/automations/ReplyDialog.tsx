"use client";

import { useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Gift,
  ListTree,
  Mail,
  Plus,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { createFlow, duplicateFlow } from "@/app/dashboard/automations/flows/actions";
import { CommentReplyForm } from "@/components/automations/CommentReplyForm";
import { DmReplyForm } from "@/components/automations/DmReplyForm";
import { KIND_ICONS, type ReplyItem } from "@/components/automations/reply-items";
import type { ReelUse } from "@/components/automations/ReelPicker";
import { ReplyLanguagePicker } from "@/components/automations/ReplyLanguage";
import { YouTubeReplyForm } from "@/components/automations/YouTubeReplyForm";
import { FlowReelForm } from "@/components/flows/FlowReelForm";
import { useFlowAction } from "@/components/flows/useFlowAction";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { TEMPLATE_IDS, type TemplateId } from "@/lib/flows/templates";
import { useDict } from "@/lib/i18n/I18nProvider";
import { cn } from "@/lib/utils";

type SimpleKind = "comment" | "dm" | "youtube";
const SIMPLE_KINDS: SimpleKind[] = ["comment", "dm", "youtube"];

const TEMPLATE_ICONS: Record<TemplateId, LucideIcon> = {
  follow_link: UserCheck,
  email_file: Mail,
  dm_file: Gift,
  menu: ListTree,
  blank: Plus,
};

type FormOptions = {
  automatedMediaIds: string[];
  reelUse: ReelUse;
  /** Why YouTube can't reply yet, if it can't. */
  youtubeNotice: ReactNode;
};

// A slip of the mouse outside must not throw away a half-written reply.
const keepOpen = (event: Event) => event.preventDefault();

export function NewReplyDialog({
  open,
  onOpenChange,
  ...options
}: FormOptions & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const fullDict = useDict();
  const dict = fullDict.automations.newReply;
  const [kind, setKind] = useState<SimpleKind | null>(null);
  const [template, setTemplate] = useState<TemplateId | null>(null);
  const { run, pending } = useFlowAction();

  const back = () => {
    setKind(null);
    setTemplate(null);
  };
  const change = (next: boolean) => {
    onOpenChange(next);
    if (!next) back();
  };
  const props = { onDone: () => change(false), onCancel: () => change(false) };

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        title={kind ? dict.kinds[kind].name : template ? fullDict.flows.templates[template].name : dict.title}
        description={kind ? dict.kinds[kind].desc : template ? dict.reelDesc : dict.desc}
        className="max-w-2xl"
        onInteractOutside={kind ? keepOpen : undefined}
      >
        {kind || template ? (
          <div className="space-y-4">
            <Button type="button" variant="ghost" size="sm" className="-ms-2" onClick={back} disabled={pending}>
              <ArrowLeft className="rtl:rotate-180" />
              {dict.back}
            </Button>
            {template ? (
              <FlowReelForm
                use={options.reelUse}
                submitLabel={dict.createFlow}
                pending={pending}
                onSubmit={(reel) => run(template, () => createFlow(template, reel))}
                onCancel={() => change(false)}
              />
            ) : kind === "comment" ? (
              <CommentReplyForm automatedMediaIds={options.automatedMediaIds} {...props} />
            ) : kind === "dm" ? (
              <DmReplyForm {...props} />
            ) : (
              options.youtubeNotice ?? <YouTubeReplyForm {...props} />
            )}
          </div>
        ) : (
          <KindPicker onPick={setKind} onPickTemplate={setTemplate} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function KindPicker({
  onPick,
  onPickTemplate,
}: {
  onPick: (kind: SimpleKind) => void;
  onPickTemplate: (template: TemplateId) => void;
}) {
  const fullDict = useDict();
  const dict = fullDict.automations.newReply;

  return (
    <div className="space-y-5">
      <ReplyLanguagePicker />
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">{dict.simpleTitle}</h3>
        <div className="grid gap-2 sm:grid-cols-3">
          {SIMPLE_KINDS.map((kind) => (
            <Choice
              key={kind}
              icon={KIND_ICONS[kind]}
              className="sm:flex-col sm:gap-2"
              name={dict.kinds[kind].name}
              desc={dict.kinds[kind].desc}
              onClick={() => onPick(kind)}
            />
          ))}
        </div>
      </section>
      <section className="space-y-2">
        <div>
          <h3 className="text-sm font-semibold">{dict.flowTitle}</h3>
          <p className="text-xs text-muted-foreground">{dict.flowDesc}</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {TEMPLATE_IDS.map((id) => (
            <Choice
              key={id}
              icon={TEMPLATE_ICONS[id]}
              className="sm:last:odd:col-span-2"
              name={fullDict.flows.templates[id].name}
              desc={fullDict.flows.templates[id].desc}
              onClick={() => onPickTemplate(id)}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function Choice({
  icon: Icon,
  name,
  desc,
  className,
  onClick,
}: {
  icon: LucideIcon;
  name: string;
  desc: string;
  className?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex items-start gap-3 rounded-xl border border-border p-3 text-start transition outline-none hover:border-accent-brand hover:bg-accent-brand/5 focus-visible:ring-3 focus-visible:ring-ring/50",
        className
      )}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-brand/10">
        <Icon className="size-4.5 text-accent-brand" aria-hidden />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{name}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{desc}</span>
      </span>
    </button>
  );
}

export function CopyFlowDialog({
  flowId,
  name,
  reelUse,
  open,
  onOpenChange,
}: {
  flowId: string;
  name: string;
  reelUse: ReelUse;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const dict = useDict().automations.row;
  const { run, pending } = useFlowAction();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={dict.copyTitle} description={name} className="max-w-2xl">
        <FlowReelForm
          use={reelUse}
          submitLabel={dict.copy}
          pending={pending}
          onSubmit={(reel) => run(flowId, () => duplicateFlow(flowId, reel))}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

export function EditReplyDialog({
  item,
  title,
  open,
  onOpenChange,
}: {
  item: Exclude<ReplyItem, { kind: "flow" }>;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const dict = useDict().automations.row;
  const props = { onDone: () => onOpenChange(false), onCancel: () => onOpenChange(false) };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={dict.editTitle}
        description={title.length > 90 ? `${title.slice(0, 90)}…` : title}
        className="max-w-2xl"
        onInteractOutside={keepOpen}
      >
        {item.kind === "comment" ? (
          <CommentReplyForm automation={item.row} automatedMediaIds={[]} {...props} />
        ) : item.kind === "dm" ? (
          <DmReplyForm automation={item.row} {...props} />
        ) : (
          <YouTubeReplyForm automation={item.row} {...props} />
        )}
      </DialogContent>
    </Dialog>
  );
}
