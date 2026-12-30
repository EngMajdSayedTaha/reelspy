import { Badge } from "@/components/ui/badge";
import type { Dict } from "@/lib/i18n/dictionaries";
import { intlLocale } from "@/lib/i18n/intl";
import type { Locale } from "@/lib/i18n/config";
import type { FlowContact, FlowRun, FlowRunEvent } from "@/lib/flows/types";

export type RunWithDetails = Pick<FlowRun, "id" | "status" | "trigger_text" | "last_error" | "created_at"> & {
  contact: Pick<FlowContact, "username" | "name" | "email"> | null;
  events: FlowRunEvent[];
};

const DOT = { ok: "bg-success", waiting: "bg-warning", failed: "bg-danger" } as const;

/** Server component: dates are formatted once, on the server. */
export function RunLog({
  runs,
  dict,
  locale,
}: {
  runs: RunWithDetails[];
  dict: Dict["flows"];
  locale: Locale;
}) {
  if (runs.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border-strong p-5 text-sm text-muted-foreground">
        {dict.log.empty}
      </p>
    );
  }
  const date = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeStyle: "short" });
  const nodeName = (type: string) => dict.nodes[type as keyof typeof dict.nodes]?.name ?? type;

  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card">
      {runs.map((run) => (
        <li key={run.id}>
          <details className="group px-4 py-3">
            <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span dir="auto" className="font-medium">
                {run.contact?.username
                  ? `@${run.contact.username}`
                  : run.contact?.name || dict.log.unknownPerson}
              </span>
              <Badge
                variant={
                  run.status === "failed" ? "destructive" : run.status === "completed" ? "default" : "secondary"
                }
              >
                {dict.log.status[run.status]}
              </Badge>
              <time dateTime={run.created_at} className="ms-auto text-xs text-muted-foreground">
                {date.format(new Date(run.created_at))}
              </time>
            </summary>
            {run.trigger_text ? (
              <p dir="auto" className="mt-2 text-sm text-muted-foreground">
                «{run.trigger_text}»
              </p>
            ) : null}
            <ol className="mt-2 space-y-1.5">
              {run.events.map((event) => (
                <li key={event.id} className="flex items-baseline gap-2 text-xs">
                  <span className={`size-2 shrink-0 rounded-full ${DOT[event.status]}`} aria-hidden />
                  <span className="shrink-0 font-medium">{nodeName(event.node_type)}</span>
                  {event.detail ? (
                    <span dir="auto" className="min-w-0 break-words text-muted-foreground">
                      {event.detail}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          </details>
        </li>
      ))}
    </ul>
  );
}
