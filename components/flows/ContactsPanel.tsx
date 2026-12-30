"use client";

import { useState } from "react";
import { Download, Trash2, Users } from "lucide-react";
import { deleteContact } from "@/app/dashboard/automations/flows/actions";
import { EmptyState } from "@/components/automations/EmptyState";
import { LocalDateTime } from "@/components/publishing/LocalDateTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import type { FlowContact } from "@/lib/flows/types";
import { useDict } from "@/lib/i18n/I18nProvider";
import { useFlowAction } from "./useFlowAction";

/** `limited`: there are more contacts than the ones listed. */
export function ContactsPanel({ contacts, limited }: { contacts: FlowContact[]; limited: boolean }) {
  const dict = useDict().flows.contacts;
  const confirm = useConfirm();
  const { run, pending } = useFlowAction();
  const [query, setQuery] = useState("");

  if (contacts.length === 0) return <EmptyState icon={Users}>{dict.empty}</EmptyState>;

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
        <EmptyState icon={Users}>{dict.noMatches}</EmptyState>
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
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                    {c.last_inbound_at ? <LocalDateTime value={c.last_inbound_at} /> : "—"}
                  </td>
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
