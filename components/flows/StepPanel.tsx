"use client";

import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDict } from "@/lib/i18n/I18nProvider";
import {
  MAX_BUTTONS,
  MAX_BUTTON_TITLE,
  MAX_EMAIL_FILES,
  MAX_QUICK_REPLIES,
  NODE_TYPES,
  nodeExits,
  type FlowButton,
  type FlowNode,
  type FlowNodeType,
  type NodeOf,
} from "@/lib/flows/definition";
import type { FlowFile } from "@/lib/flows/types";
import { attachmentType } from "@/lib/flows/values";
import { ChoiceField, LongTextField, TextField } from "./fields";
import { FileField } from "./FileField";
import { exitLabel, stepLabel } from "./step-meta";

const END = "end";
const NEW = "new:";

type StepPanelProps = {
  step: FlowNode;
  steps: FlowNode[];
  files: FlowFile[];
  /** Names of custom answers other steps collect, offered as variables. */
  customFields: string[];
  onChange: (step: FlowNode) => void;
  onUploaded: (file: FlowFile) => void;
  onLink: (exit: string, targetId: string | null) => void;
  onAddAfter: (exit: string, type: FlowNodeType) => void;
};

export function StepPanel(props: StepPanelProps) {
  const { step, steps, files, onLink, onAddAfter } = props;
  const dict = useDict().flows;
  const fileNames = new Map(files.map((f) => [f.id, f.name]));

  return (
    <div className="space-y-4">
      <StepFields {...props} />
      <div className="space-y-2 border-t border-border pt-4">
        <p className="text-sm font-medium">{dict.builder.goesTo}</p>
        {nodeExits(step).map((exit) => {
          const label = exitLabel(step, exit, dict);
          return (
            <div key={exit} className="flex items-center gap-2">
              <span dir="auto" className="w-24 shrink-0 truncate text-xs text-muted-foreground">
                {label}
              </span>
              <Select
                value={steps.some((s) => s.id === step.out[exit]) ? step.out[exit] : END}
                onValueChange={(value) => {
                  if (value.startsWith(NEW)) onAddAfter(exit, value.slice(NEW.length) as FlowNodeType);
                  else onLink(exit, value === END ? null : value);
                }}
              >
                <SelectTrigger className="min-w-0 flex-1" aria-label={label}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={END}>{dict.builder.end}</SelectItem>
                  {steps
                    .filter((s) => s.id !== step.id)
                    .map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {stepLabel(s, dict, fileNames)}
                      </SelectItem>
                    ))}
                  {NODE_TYPES.map((type) => (
                    <SelectItem key={type} value={`${NEW}${type}`}>
                      {dict.builder.newStep} {dict.nodes[type].name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StepFields({ step, files, customFields, onChange, onUploaded }: StepPanelProps) {
  const dict = useDict().flows;
  const f = dict.fields;
  const variables = ["name", "username", "email", "phone", "comment", ...customFields]
    .map((v) => `{{${v}}}`)
    .join("  ");
  const hint = `${f.variables}: ${variables}`;

  switch (step.type) {
    case "message":
      return <MessageFields step={step} hint={hint} onChange={onChange} />;

    case "follow_gate": {
      const patch = (data: Partial<typeof step.data>) =>
        onChange({ ...step, data: { ...step.data, ...data } });
      return (
        <>
          <LongTextField label={f.openText} hint={f.openHint} rows={3} value={step.data.openText} onChange={(openText) => patch({ openText })} />
          <TextField label={f.openTitle} maxLength={MAX_BUTTON_TITLE} value={step.data.openTitle} onChange={(openTitle) => patch({ openTitle })} />
          <LongTextField label={f.gateText} hint={hint} value={step.data.text} onChange={(text) => patch({ text })} />
          <TextField label={f.profileUrl} ltr value={step.data.profileUrl} placeholder="https://www.instagram.com/…" onChange={(profileUrl) => patch({ profileUrl: profileUrl.trim() })} />
          <TextField label={f.followTitle} maxLength={MAX_BUTTON_TITLE} value={step.data.followTitle} onChange={(followTitle) => patch({ followTitle })} />
          <TextField label={f.checkTitle} maxLength={MAX_BUTTON_TITLE} value={step.data.checkTitle} onChange={(checkTitle) => patch({ checkTitle })} />
          <LongTextField label={f.notFollowingText} rows={3} value={step.data.notFollowingText} onChange={(notFollowingText) => patch({ notFollowingText })} />
          <LongTextField label={f.checkFailedText} rows={3} value={step.data.checkFailedText} onChange={(checkFailedText) => patch({ checkFailedText })} />
        </>
      );
    }

    case "ask": {
      const patch = (data: Partial<typeof step.data>) =>
        onChange({ ...step, data: { ...step.data, ...data } });
      return (
        <>
          <LongTextField label={f.question} hint={hint} rows={3} value={step.data.question} onChange={(question) => patch({ question })} />
          <ChoiceField
            label={f.askFor}
            value={step.data.field}
            options={(["email", "phone", "name", "custom"] as const).map((value) => ({ value, label: f.field[value] }))}
            onChange={(field) => patch({ field })}
          />
          {step.data.field === "custom" ? (
            <TextField label={f.fieldKey} hint={f.fieldKeyHint} maxLength={40} value={step.data.fieldKey} onChange={(fieldKey) => patch({ fieldKey: fieldKey.replace(/[{}]/g, "") })} />
          ) : (
            <LongTextField label={f.invalidText} rows={2} value={step.data.invalidText} onChange={(invalidText) => patch({ invalidText })} />
          )}
          <ChoiceField
            label={f.ifKnown}
            value={step.data.ifKnown}
            options={(["confirm", "skip", "ask"] as const).map((value) => ({ value, label: f.ifKnownOptions[value] }))}
            onChange={(ifKnown) => patch({ ifKnown })}
          />
          {step.data.ifKnown === "confirm" ? (
            <>
              <LongTextField label={f.confirmText} hint={f.confirmHint} rows={2} value={step.data.confirmText} onChange={(confirmText) => patch({ confirmText })} />
              <TextField label={f.confirmTitle} maxLength={MAX_BUTTON_TITLE} value={step.data.confirmTitle} onChange={(confirmTitle) => patch({ confirmTitle })} />
              <TextField label={f.changeTitle} maxLength={MAX_BUTTON_TITLE} value={step.data.changeTitle} onChange={(changeTitle) => patch({ changeTitle })} />
            </>
          ) : null}
        </>
      );
    }

    case "send_file": {
      const file = files.find((item) => item.id === step.data.fileId);
      return (
        <>
          <FileField
            label={f.file}
            files={files}
            max={1}
            selected={step.data.fileId ? [step.data.fileId] : []}
            onChange={([fileId]) => onChange({ ...step, data: { ...step.data, fileId: fileId ?? null } })}
            onUploaded={onUploaded}
          />
          {file && !attachmentType(file.mime_type, file.size_bytes) ? (
            <p className="text-xs text-warning">{f.fileAsLink}</p>
          ) : null}
          <LongTextField label={f.caption} hint={hint} rows={3} value={step.data.caption} onChange={(caption) => onChange({ ...step, data: { ...step.data, caption } })} />
        </>
      );
    }

    case "send_email": {
      const patch = (data: Partial<typeof step.data>) =>
        onChange({ ...step, data: { ...step.data, ...data } });
      return (
        <>
          <TextField label={f.subject} maxLength={200} value={step.data.subject} onChange={(subject) => patch({ subject })} />
          <LongTextField label={f.body} hint={hint} rows={7} value={step.data.body} onChange={(body) => patch({ body })} />
          <FileField label={f.files} files={files} max={MAX_EMAIL_FILES} selected={step.data.fileIds} onChange={(fileIds) => patch({ fileIds })} onUploaded={onUploaded} />
          <TextField label={f.emailButton} maxLength={60} value={step.data.buttonTitle} onChange={(buttonTitle) => patch({ buttonTitle })} />
          <TextField label={f.url} ltr value={step.data.buttonUrl} placeholder="https://" onChange={(buttonUrl) => patch({ buttonUrl: buttonUrl.trim() })} />
          <TextField label={f.fromName} maxLength={60} value={step.data.fromName} onChange={(fromName) => patch({ fromName })} />
          <TextField label={f.replyTo} ltr type="email" maxLength={200} value={step.data.replyTo} onChange={(replyTo) => patch({ replyTo })} />
        </>
      );
    }

    case "delay":
      return (
        <>
          <TextField
            label={f.amount}
            type="number"
            value={String(step.data.amount)}
            onChange={(value) =>
              onChange({
                ...step,
                data: { ...step.data, amount: Math.min(100_000, Math.max(0, Math.trunc(Number(value) || 0))) },
              })
            }
          />
          <ChoiceField
            label={f.unitLabel}
            hint={f.delayHint}
            value={step.data.unit}
            options={(["seconds", "minutes", "hours", "days"] as const).map((value) => ({ value, label: f.unit[value] }))}
            onChange={(unit) => onChange({ ...step, data: { ...step.data, unit } })}
          />
        </>
      );

    case "condition": {
      const patch = (data: Partial<typeof step.data>) =>
        onChange({ ...step, data: { ...step.data, ...data } });
      return (
        <>
          <ChoiceField
            label={f.test}
            value={step.data.test}
            options={(["follows", "has_email", "has_phone", "has_tag", "field_equals"] as const).map((value) => ({ value, label: f.tests[value] }))}
            onChange={(test) => patch({ test })}
          />
          {step.data.test === "has_tag" ? (
            <TextField label={f.tag} maxLength={40} value={step.data.tag} onChange={(tag) => patch({ tag })} />
          ) : null}
          {step.data.test === "field_equals" ? (
            <>
              <TextField label={f.fieldKey} maxLength={40} value={step.data.fieldKey} onChange={(fieldKey) => patch({ fieldKey })} />
              <TextField label={f.value} maxLength={200} value={step.data.value} onChange={(value) => patch({ value })} />
            </>
          ) : null}
        </>
      );
    }

    case "split":
      return (
        <label className="block space-y-2 text-sm font-medium">
          <span>
            {f.percent}: {step.data.percent}%
          </span>
          <input
            type="range"
            min={1}
            max={99}
            className="w-full accent-accent-brand"
            value={step.data.percent}
            onChange={(e) => onChange({ ...step, data: { percent: Number(e.target.value) } })}
          />
        </label>
      );

    case "tag":
      return (
        <>
          <ChoiceField
            label={f.tagAction}
            value={step.data.action}
            options={[
              { value: "add", label: f.tagAdd },
              { value: "remove", label: f.tagRemove },
            ]}
            onChange={(action) => onChange({ ...step, data: { ...step.data, action } })}
          />
          <TextField label={f.tag} maxLength={40} value={step.data.tag} onChange={(tag) => onChange({ ...step, data: { ...step.data, tag } })} />
        </>
      );

    case "notify":
      return (
        <LongTextField label={f.notifyMessage} hint={hint} value={step.data.message} onChange={(message) => onChange({ ...step, data: { message } })} />
      );
  }
}

function MessageFields({
  step,
  hint,
  onChange,
}: {
  step: NodeOf<"message">;
  hint: string;
  onChange: (step: FlowNode) => void;
}) {
  const f = useDict().flows.fields;
  const { buttons, style } = step.data;
  const patch = (data: Partial<NodeOf<"message">["data"]>) =>
    onChange({ ...step, data: { ...step.data, ...data } });
  const patchButton = (id: string, next: Partial<FlowButton>) =>
    patch({ buttons: buttons.map((b) => (b.id === id ? { ...b, ...next } : b)) });
  const max = style === "buttons" ? MAX_BUTTONS : MAX_QUICK_REPLIES;

  return (
    <>
      <LongTextField label={f.text} hint={hint} value={step.data.text} onChange={(text) => patch({ text })} />
      <div className="space-y-2">
        <p className="text-sm font-medium leading-none">{f.buttons}</p>
        {buttons.map((button) => (
          <div key={button.id} className="space-y-2 rounded-lg border border-border bg-surface-2 p-2.5">
            <div className="flex items-center gap-1.5">
              <Input
                dir="auto"
                aria-label={f.buttonTitle}
                placeholder={f.buttonTitle}
                maxLength={MAX_BUTTON_TITLE}
                value={button.title}
                onChange={(e) => patchButton(button.id, { title: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={f.removeButton}
                onClick={() => patch({ buttons: buttons.filter((b) => b.id !== button.id) })}
              >
                <X />
              </Button>
            </div>
            {style === "buttons" ? (
              <Select
                value={button.kind}
                onValueChange={(kind) => patchButton(button.id, { kind: kind as FlowButton["kind"] })}
              >
                <SelectTrigger className="w-full" aria-label={f.buttons}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="reply">{f.kindReply}</SelectItem>
                  <SelectItem value="url">{f.kindUrl}</SelectItem>
                </SelectContent>
              </Select>
            ) : null}
            {button.kind === "url" ? (
              <Input
                dir="ltr"
                aria-label={f.url}
                placeholder="https://"
                value={button.url}
                onChange={(e) => patchButton(button.id, { url: e.target.value.trim() })}
              />
            ) : null}
          </div>
        ))}
        {buttons.length < max ? (
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              patch({
                buttons: [
                  ...buttons,
                  { id: `b${crypto.randomUUID().slice(0, 8)}`, kind: "reply", title: "", url: "" },
                ],
              })
            }
          >
            <Plus />
            {f.addButton}
          </Button>
        ) : null}
      </div>
      {buttons.length > 0 ? (
        <ChoiceField
          label={f.style}
          value={style}
          options={[
            { value: "buttons", label: f.styleButtons },
            { value: "quick_replies", label: f.styleQuick },
          ]}
          onChange={(next) =>
            patch({
              style: next,
              // Quick replies can only answer; keep what fits when switching back.
              buttons:
                next === "quick_replies"
                  ? buttons.map((b) => ({ ...b, kind: "reply" as const }))
                  : buttons.slice(0, MAX_BUTTONS),
            })
          }
        />
      ) : null}
    </>
  );
}
