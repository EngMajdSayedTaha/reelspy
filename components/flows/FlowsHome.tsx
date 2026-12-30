"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Copy,
  Download,
  FileText,
  Gift,
  ListTree,
  Loader2,
  Mail,
  Pencil,
  Plus,
  Trash2,
  Upload,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  convertAutomation,
  createFlow,
  deleteContact,
  deleteFlow,
  deleteFlowFile,
  duplicateFlow,
} from "@/app/dashboard/automations/flows/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDict } from "@/lib/i18n/I18nProvider";
import { TEMPLATE_IDS, type TemplateId } from "@/lib/flows/templates";
import type { FlowContact, FlowFile, FlowRow } from "@/lib/flows/types";
import { LocaleDirection } from "./LocaleDirection";
import { uploadFlowFile } from "./upload";

export type FlowListItem = Pick<
  FlowRow,
  "id" | "name" | "is_active" | "trigger_type" | "ig_media_id" | "media_caption" | "keywords" | "match_mode"
> & { steps: number; started: number; completed: number };

export type ContactRow = FlowContact & { lastSeen: string };

const TEMPLATE_ICONS: Record<TemplateId, LucideIcon> = {
  follow_link: UserCheck,
  email_file: Mail,
  dm_file: Gift,
  menu: ListTree,
  blank: Plus,
};

export function FlowsHome({
  flows,
  contacts,
  contactsLimited,
  files,
  automations,
}: {
  flows: FlowListItem[];
  contacts: ContactRow[];
  /** There are more contacts than the ones listed. */
  contactsLimited: boolean;
  files: FlowFile[];
  /** Simple automations that could become a flow. */
  automations: { id: string; label: string }[];
}) {
  const dict = useDict().flows;
  return (
    <LocaleDirection>
    <Tabs defaultValue="flows" className="space-y-5">
      <TabsList>
        <TabsTrigger value="flows">{dict.tabs.flows}</TabsTrigger>
        <TabsTrigger value="contacts">{dict.tabs.contacts}</TabsTrigger>
        <TabsTrigger value="files">{dict.tabs.files}</TabsTrigger>
      </TabsList>
      <TabsContent value="flows">
        <FlowList flows={flows} automations={automations} />
      </TabsContent>
      <TabsContent value="contacts">
        <Contacts contacts={contacts} limited={contactsLimited} />
      </TabsContent>
      <TabsContent value="files">
        <Files files={files} />
      </TabsContent>
    </Tabs>
    </LocaleDirection>
  );
}

type Result = { error: string } | { id: string } | { ok: true };

function useAction() {
  const dict = useDict().flows;
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const run = (key: string, action: () => Promise<Result>) => {
    setBusy(key);
    startTransition(async () => {
      try {
        const result = await action();
        if ("error" in result) toast.error(result.error);
        else if ("id" in result) router.push(`/dashboard/automations/flows/${result.id}`);
        else router.refresh();
      } catch {
        toast.error(dict.errors.failed);
      }
    });
  };
  return { run, pending, busy: pending ? busy : null };
}

function Empty({ children }: { children: string }) {
  return (
    <p className="rounded-xl border border-dashed border-border-strong p-5 text-sm text-muted-foreground">
      {children}
    </p>
  );
}

function FlowList({
  flows,
  automations,
}: {
  flows: FlowListItem[];
  automations: { id: string; label: string }[];
}) {
  const dict = useDict().flows;
  const confirm = useConfirm();
  const { run, pending, busy } = useAction();

  return (
    <div className="space-y-6">
      {flows.length === 0 ? (
        <Empty>{dict.list.empty}</Empty>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {flows.map((flow) => (
            <li key={flow.id} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
              <div className="flex items-start gap-2">
                <Link
                  href={`/dashboard/automations/flows/${flow.id}`}
                  dir="auto"
                  className="line-clamp-2 min-w-0 flex-1 font-semibold hover:underline"
                >
                  {flow.name}
                </Link>
                <Badge variant={flow.is_active ? "default" : "secondary"}>
                  {flow.is_active ? dict.list.active : dict.list.paused}
                </Badge>
              </div>
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {dict.trigger.type[flow.trigger_type]}
                {flow.trigger_type === "comment"
                  ? ` · ${flow.ig_media_id ? flow.media_caption || dict.trigger.noCaption : dict.list.anyReel}`
                  : ""}
                {" · "}
                {flow.match_mode === "any" ? dict.trigger.mode.any : flow.keywords.join("، ")}
              </p>
              <p className="text-xs text-muted-foreground">
                {dict.list.steps(flow.steps)} · {dict.list.started}: {flow.started} · {dict.list.completed}:{" "}
                {flow.completed}
              </p>
              <div className="mt-auto flex gap-1.5">
                <Button asChild variant="secondary">
                  <Link href={`/dashboard/automations/flows/${flow.id}`}>
                    <Pencil />
                    {dict.list.edit}
                  </Link>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={dict.list.duplicate}
                  title={dict.list.duplicate}
                  disabled={pending}
                  onClick={() => run(`copy:${flow.id}`, () => duplicateFlow(flow.id))}
                >
                  {busy === `copy:${flow.id}` ? <Loader2 className="animate-spin" /> : <Copy />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={dict.list.delete}
                  title={dict.list.delete}
                  disabled={pending}
                  onClick={async () => {
                    const ok = await confirm({
                      title: dict.list.deleteTitle,
                      description: dict.list.deleteDesc,
                      confirmText: dict.list.delete,
                      destructive: true,
                    });
                    if (ok) run(`delete:${flow.id}`, () => deleteFlow(flow.id));
                  }}
                >
                  <Trash2 className="text-danger" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">{dict.list.newTitle}</h2>
          <p className="text-sm text-muted-foreground">{dict.list.newDesc}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {TEMPLATE_IDS.map((id) => {
            const Icon = busy === id ? Loader2 : TEMPLATE_ICONS[id];
            return (
              <button
                key={id}
                type="button"
                disabled={pending}
                onClick={() => run(id, () => createFlow(id))}
                className="flex flex-col items-start rounded-xl border border-border bg-card p-4 text-start transition hover:border-accent-brand disabled:opacity-60"
              >
                <Icon className={`mb-3 size-5 text-accent-brand ${busy === id ? "animate-spin" : ""}`} />
                <span className="block text-sm font-semibold">{dict.templates[id].name}</span>
                <span className="mt-1 block text-xs text-muted-foreground">{dict.templates[id].desc}</span>
              </button>
            );
          })}
        </div>
      </section>

      {automations.length > 0 ? (
        <section className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold">{dict.list.convertTitle}</h2>
            <p className="text-sm text-muted-foreground">{dict.list.convertDesc}</p>
          </div>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {automations.map((automation) => (
              <li key={automation.id} className="flex items-center gap-3 px-4 py-2.5">
                <span dir="auto" className="min-w-0 flex-1 truncate text-sm">
                  {automation.label}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => run(automation.id, () => convertAutomation(automation.id))}
                >
                  {busy === automation.id ? <Loader2 className="animate-spin" /> : null}
                  {dict.list.convert}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function Contacts({ contacts, limited }: { contacts: ContactRow[]; limited: boolean }) {
  const dict = useDict().flows.contacts;
  const confirm = useConfirm();
  const { run, pending } = useAction();
  const [query, setQuery] = useState("");

  if (contacts.length === 0) return <Empty>{dict.empty}</Empty>;

  const needle = query.trim().toLowerCase();
  const shown = contacts.filter((c) =>
    [c.username, c.name, c.email, c.phone, ...c.tags].some((v) => v?.toLowerCase().includes(needle)) || !needle
  );
  const columns = [dict.username, dict.name, dict.email, dict.phone, dict.tags, dict.answers, dict.lastSeen];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Input
          type="search"
          dir="auto"
          className="max-w-xs"
          aria-label={dict.search}
          placeholder={dict.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button asChild variant="outline" className="ms-auto">
          <a href="/dashboard/automations/flows/contacts.csv" download>
            <Download />
            {dict.export}
          </a>
        </Button>
      </div>
      {limited ? <p className="text-xs text-muted-foreground">{dict.limited(contacts.length)}</p> : null}
      {shown.length === 0 ? (
        <Empty>{dict.noMatches}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                {columns.map((column) => (
                  <th key={column} scope="col" className="whitespace-nowrap px-3 py-2 text-start font-medium">
                    {column}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-2" dir="ltr">
                    {c.username ? `@${c.username}` : "—"}
                  </td>
                  <td className="px-3 py-2">{c.name ?? "—"}</td>
                  <td className="px-3 py-2">{c.email ?? "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2" dir="ltr">
                    {c.phone ?? "—"}
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap gap-1">
                      {c.tags.map((tag) => (
                        <Badge key={tag} variant="secondary">
                          {tag}
                        </Badge>
                      ))}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {Object.entries(c.fields).map(([key, value]) => (
                      <span key={key} dir="auto" className="block">
                        {key}: {value}
                      </span>
                    ))}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{c.lastSeen}</td>
                  <td className="px-2 py-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={dict.delete}
                      disabled={pending}
                      onClick={async () => {
                        const ok = await confirm({
                          title: dict.deleteTitle,
                          description: dict.deleteDesc,
                          confirmText: dict.delete,
                          destructive: true,
                        });
                        if (ok) run(c.id, () => deleteContact(c.id));
                      }}
                    >
                      <Trash2 className="text-danger" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Files({ files }: { files: FlowFile[] }) {
  const dict = useDict().flows;
  const confirm = useConfirm();
  const { run, pending, busy } = useAction();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{dict.files.desc}</p>
        <Button asChild variant="outline" size="lg">
          <label className={pending ? "pointer-events-none opacity-50" : "cursor-pointer"}>
            {busy === "upload" ? <Loader2 className="animate-spin" /> : <Upload />}
            {busy === "upload" ? dict.fields.uploading : dict.fields.upload}
            <input
              type="file"
              className="sr-only"
              disabled={pending}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                run("upload", async () => {
                  const result = await uploadFlowFile(file, dict.errors);
                  return "error" in result ? result : { ok: true };
                });
              }}
            />
          </label>
        </Button>
      </div>
      {files.length === 0 ? (
        <Empty>{dict.files.empty}</Empty>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <FileText className="size-4 shrink-0 text-accent-brand" />
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {file.name}
              </span>
              <span dir="ltr" className="text-xs tabular-nums text-muted-foreground">
                {(file.size_bytes / (1024 * 1024)).toFixed(1)} MB
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${dict.files.delete}: ${file.name}`}
                disabled={pending}
                onClick={async () => {
                  const ok = await confirm({
                    title: dict.files.deleteTitle,
                    description: dict.files.deleteDesc,
                    confirmText: dict.files.delete,
                    destructive: true,
                  });
                  if (ok) run(file.id, () => deleteFlowFile(file.id));
                }}
              >
                <Trash2 className="text-danger" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
