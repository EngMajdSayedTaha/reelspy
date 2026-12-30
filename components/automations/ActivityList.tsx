"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Activity } from "lucide-react";
import { EmptyState } from "@/components/automations/EmptyState";
import { FilterChips } from "@/components/automations/FilterChips";
import { KIND_ICONS } from "@/components/automations/reply-items";
import { LocalDateTime } from "@/components/publishing/LocalDateTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ActivityItem } from "@/lib/auto-reply/activity";
import type { AutomationEventStatus } from "@/lib/auto-reply/types";
import { useDict } from "@/lib/i18n/I18nProvider";

const PAGE = 20;

type Tone = "success" | "danger" | "warning" | "muted";
const TONES: Record<Tone, string> = {
  success: "bg-success/12 text-success",
  danger: "bg-danger/12 text-danger",
  warning: "bg-warning/12 text-warning",
  muted: "bg-secondary text-muted-foreground",
};
const STATUS_TONE: Record<AutomationEventStatus, Tone> = {
  sent: "success",
  failed: "danger",
  skipped: "warning",
  pending: "muted",
};

function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <Badge className={TONES[tone]}>{children}</Badge>;
}

export function ActivityList({ items }: { items: ActivityItem[] }) {
  const fullDict = useDict();
  const dict = fullDict.automations.activity;
  const [failedOnly, setFailedOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);

  if (items.length === 0) return <EmptyState icon={Activity}>{dict.empty}</EmptyState>;

  const failed = items.filter((item) => item.failed);
  const listed = failedOnly ? failed : items;

  return (
    <div className="space-y-3">
      {failed.length > 0 ? (
        <FilterChips
          label={dict.filterLabel}
          value={failedOnly ? "failed" : "all"}
          onChange={(value) => setFailedOnly(value === "failed")}
          options={[
            { value: "all", label: dict.all, count: items.length },
            { value: "failed", label: dict.failed, count: failed.length },
          ]}
        />
      ) : null}
      <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
        {listed.slice(0, limit).map((item) => {
          const Icon = KIND_ICONS[item.source];
          return (
            <li key={`${item.source}:${item.id}`} className="flex gap-3 px-4 py-3">
              <span
                className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary"
                title={fullDict.automations.row.kind[item.source]}
              >
                <Icon className="size-4 text-muted-foreground" aria-hidden />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span dir="auto" className="text-sm font-medium">
                    {item.who ?? fullDict.flows.log.unknownPerson}
                  </span>
                  {item.outcome.type === "flow" ? (
                    <>
                      <Link
                        href={`/dashboard/automations/flows/${item.outcome.flowId}`}
                        dir="auto"
                        className="text-xs text-accent-brand hover:underline"
                      >
                        {item.outcome.flowName}
                      </Link>
                      <Status
                        tone={
                          item.outcome.status === "completed"
                            ? "success"
                            : item.outcome.status === "failed"
                              ? "danger"
                              : "muted"
                        }
                      >
                        {fullDict.flows.log.status[item.outcome.status]}
                      </Status>
                    </>
                  ) : (
                    <>
                      <Status tone={STATUS_TONE[item.outcome.reply]}>
                        {dict.reply} · {dict.status[item.outcome.reply]}
                      </Status>
                      {item.outcome.dm ? (
                        <Status tone={STATUS_TONE[item.outcome.dm]}>
                          {dict.dm} · {dict.status[item.outcome.dm]}
                        </Status>
                      ) : null}
                    </>
                  )}
                  <time dateTime={item.at} className="ms-auto text-xs text-muted-foreground">
                    <LocalDateTime value={item.at} />
                  </time>
                </div>
                {item.text ? (
                  <p className="line-clamp-2 text-sm text-muted-foreground">
                    <bdi>{item.text}</bdi>
                  </p>
                ) : null}
                {item.reply ? (
                  <p className="line-clamp-1 border-s-2 border-border-strong ps-2 text-xs text-muted-foreground">
                    <bdi>{item.reply}</bdi>
                  </p>
                ) : null}
                {item.errors.map((error) => (
                  <p key={error} className="break-words text-xs text-danger">
                    <bdi>{error}</bdi>
                  </p>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {listed.length > limit ? (
        <div className="text-center">
          <Button type="button" variant="outline" onClick={() => setLimit(limit + PAGE)}>
            {fullDict.common.showMore}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
