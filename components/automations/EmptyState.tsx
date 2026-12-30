import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border-strong px-6 py-12 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-accent-brand/10">
        <Icon className="size-6 text-accent-brand" aria-hidden />
      </span>
      {title ? <h2 className="font-semibold">{title}</h2> : null}
      <p className="max-w-md text-sm text-muted-foreground">{children}</p>
      {action}
    </div>
  );
}
