"use client";

import { useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Copy, ExternalLink, MoreHorizontal, Pencil, Trash2, Workflow } from "lucide-react";
import { toast } from "sonner";
import {
  deleteAutomation,
  deleteDmAutomation,
  deleteYouTubeAutomation,
  toggleAutomationActive,
  toggleDmAutomationActive,
  toggleYouTubeAutomationActive,
} from "@/app/dashboard/automations/actions";
import {
  convertAutomation,
  deleteFlow,
  duplicateFlow,
  setFlowActive,
} from "@/app/dashboard/automations/flows/actions";
import type { ReelUse } from "@/components/automations/ReelPicker";
import { CopyFlowDialog, EditReplyDialog } from "@/components/automations/ReplyDialog";
import { ReelThumb } from "@/components/automations/ReelThumb";
import { KIND_ICONS, flowSource, replyTitle, type ReplyItem } from "@/components/automations/reply-items";
import { useFlowAction } from "@/components/flows/useFlowAction";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { useDict } from "@/lib/i18n/I18nProvider";

const TOGGLE = {
  comment: toggleAutomationActive,
  dm: toggleDmAutomationActive,
  youtube: toggleYouTubeAutomationActive,
};
const DELETE = {
  comment: deleteAutomation,
  dm: deleteDmAutomation,
  youtube: deleteYouTubeAutomation,
};
const KEYWORDS_SHOWN = 3;

function idForm(id: string, extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ automation_id: id, ...extra })) data.set(key, value);
  return data;
}

export function ReplyRow({ item, reelUse }: { item: ReplyItem; reelUse: ReelUse }) {
  const fullDict = useDict();
  const dict = fullDict.automations.row;
  const router = useRouter();
  const confirm = useConfirm();
  const flowAction = useFlowAction();
  const [editing, setEditing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [pending, startTransition] = useTransition();
  const [active, setActive] = useOptimistic(item.row.is_active);

  const { row } = item;
  const title = replyTitle(item, fullDict);
  const flowHref = `/dashboard/automations/flows/${row.id}`;
  const busy = pending || flowAction.pending;

  const toggle = (next: boolean) =>
    startTransition(async () => {
      setActive(next);
      try {
        if (item.kind === "flow") {
          const result = await setFlowActive(row.id, next);
          if ("error" in result) {
            toast.error(result.error, {
              action: { label: dict.openFlow, onClick: () => router.push(flowHref) },
            });
            return;
          }
        } else {
          await TOGGLE[item.kind](idForm(row.id, { is_active: String(next) }));
        }
        toast.success(next ? dict.turnedOn : dict.turnedOff);
      } catch {
        toast.error(dict.saveError);
      }
    });

  const remove = async () => {
    const ok = await confirm({
      title: dict.deleteTitle,
      description: dict.deleteDesc[item.kind],
      confirmText: fullDict.common.delete,
      destructive: true,
    });
    if (!ok) return;
    startTransition(async () => {
      try {
        if (item.kind === "flow") {
          const result = await deleteFlow(row.id);
          if ("error" in result) {
            toast.error(result.error);
            return;
          }
        } else {
          await DELETE[item.kind](idForm(row.id));
        }
        toast.success(dict.deleted);
      } catch {
        toast.error(dict.deleteError);
      }
    });
  };

  const external =
    item.kind === "comment"
      ? item.row.media_permalink
      : item.kind === "youtube"
        ? `https://www.youtube.com/watch?v=${item.row.video_id}`
        : null;
  const titleClass =
    "line-clamp-2 sm:line-clamp-1 text-start text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50";
  const Icon = KIND_ICONS[item.kind];

  return (
    <li className="relative flex items-center gap-3 rounded-2xl border border-border bg-card p-3 transition-colors hover:border-border-strong sm:gap-4 sm:pe-4">
      <ReelThumb
        src={item.kind === "comment" || item.kind === "flow" ? item.row.media_thumbnail_url : null}
        icon={Icon}
        className={`h-14 w-11 rounded-lg transition ${active ? "" : "opacity-60 grayscale"}`}
      />
      <div className={`min-w-0 flex-1 space-y-1.5 ${active ? "" : "opacity-70"}`}>
        {item.kind === "flow" ? (
          <Link href={flowHref} title={title} className={titleClass}>
            <bdi>{title}</bdi>
          </Link>
        ) : (
          <button type="button" title={title} className={titleClass} onClick={() => setEditing(true)}>
            <bdi>{title}</bdi>
          </button>
        )}
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="inline-flex min-w-0 items-center gap-1">
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span className="shrink-0">{dict.kind[item.kind]}</span>
            {item.kind === "flow" ? (
              <>
                <span aria-hidden>·</span>
                <bdi className="max-w-44 truncate sm:max-w-72">{flowSource(item.row, fullDict)}</bdi>
              </>
            ) : null}
          </span>
          {row.match_mode === "any" ? (
            <Badge>{dict.anything}</Badge>
          ) : (
            row.keywords.slice(0, KEYWORDS_SHOWN).map((keyword) => (
              <Badge key={keyword} variant="secondary" className="max-w-32">
                <span dir="auto" className="truncate">
                  {keyword}
                </span>
              </Badge>
            ))
          )}
          {row.match_mode !== "any" && row.keywords.length > KEYWORDS_SHOWN ? (
            <span>+{row.keywords.length - KEYWORDS_SHOWN}</span>
          ) : null}
          {item.kind === "comment" && item.row.follow_gate ? (
            <Badge variant="outline">{dict.followRequired}</Badge>
          ) : null}
          {item.kind === "flow" && item.row.started > 0 ? (
            <span>{dict.runs(item.row.started, item.row.completed)}</span>
          ) : null}
        </div>
      </div>

      <Switch
        className="relative z-10"
        checked={active}
        disabled={busy}
        onCheckedChange={toggle}
        aria-label={`${active ? dict.turnOff : dict.turnOn}: ${title}`}
      />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="relative z-10 text-muted-foreground"
            aria-label={`${dict.more}: ${title}`}
            disabled={busy}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() => (item.kind === "flow" ? router.push(flowHref) : setEditing(true))}
          >
            <Pencil />
            {fullDict.common.edit}
          </DropdownMenuItem>
          {external ? (
            <DropdownMenuItem asChild>
              <a href={external} target="_blank" rel="noreferrer">
                <ExternalLink />
                {item.kind === "youtube" ? dict.viewOnYouTube : dict.viewOnInstagram}
              </a>
            </DropdownMenuItem>
          ) : null}
          {item.kind === "comment" ? (
            <DropdownMenuItem onSelect={() => flowAction.run(row.id, () => convertAutomation(row.id))}>
              <Workflow />
              {dict.convert}
            </DropdownMenuItem>
          ) : null}
          {item.kind === "flow" ? (
            <DropdownMenuItem
              onSelect={() =>
                item.row.trigger_type === "comment"
                  ? setCopying(true)
                  : flowAction.run(row.id, () => duplicateFlow(row.id))
              }
            >
              <Copy />
              {item.row.trigger_type === "comment" ? dict.copyToReel : dict.duplicate}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onSelect={remove}>
            <Trash2 />
            {fullDict.common.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {item.kind === "flow" ? (
        <CopyFlowDialog
          flowId={row.id}
          name={title}
          reelUse={reelUse}
          open={copying}
          onOpenChange={setCopying}
        />
      ) : (
        <EditReplyDialog item={item} title={title} open={editing} onOpenChange={setEditing} />
      )}
    </li>
  );
}
