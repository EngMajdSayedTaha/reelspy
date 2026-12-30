"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useDict } from "@/lib/i18n/I18nProvider";

type Result = { error: string } | { id: string } | { ok: true };

/** Runs a flow action: an error becomes a toast, a new flow opens in the builder. */
export function useFlowAction() {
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
