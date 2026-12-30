"use client";

import { useState, useTransition, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { ChoiceField, TextField } from "@/components/flows/fields";
import { Button } from "@/components/ui/button";
import type { MatchMode } from "@/lib/auto-reply/types";
import { useDict } from "@/lib/i18n/I18nProvider";

type Action = (prev: { error?: string }, data: FormData) => Promise<{ error?: string }>;

export type ReplyFormProps<T> = {
  /** Set when editing one that exists. */
  automation?: T;
  onDone: () => void;
  onCancel: () => void;
};

/** Runs a create/update action, keeping its error next to the form. */
export function useReplySubmit(onDone: () => void) {
  const dict = useDict().automations.row;
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (action: Action, fields: Record<string, string>, success: string) => {
    setError(null);
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    startTransition(async () => {
      try {
        const result = await action({}, data);
        if (result?.error) {
          setError(result.error);
          return;
        }
        toast.success(success);
        onDone();
      } catch {
        setError(dict.saveError);
      }
    });
  };

  return { error, setError, pending, submit };
}

export function MatchFields({
  labels,
  mode,
  onMode,
  keywords,
  onKeywords,
}: {
  labels: {
    matchLabel: string;
    matchContains: string;
    matchExact: string;
    matchAny: string;
    anyHint: string;
    keywordsLabel: string;
    keywordsPlaceholder: string;
  };
  mode: MatchMode;
  onMode: (mode: MatchMode) => void;
  keywords: string;
  onKeywords: (keywords: string) => void;
}) {
  return (
    <div className="space-y-4">
      <ChoiceField
        label={labels.matchLabel}
        hint={mode === "any" ? labels.anyHint : undefined}
        value={mode}
        options={[
          { value: "contains", label: labels.matchContains },
          { value: "exact", label: labels.matchExact },
          { value: "any", label: labels.matchAny },
        ]}
        onChange={onMode}
      />
      {mode === "any" ? null : (
        <TextField
          label={labels.keywordsLabel}
          placeholder={labels.keywordsPlaceholder}
          value={keywords}
          onChange={onKeywords}
        />
      )}
    </div>
  );
}

/** The dialog scrolls; its buttons stay in reach. */
export function FormFooter({
  error,
  pending,
  submitLabel,
  onCancel,
  onSubmit,
  disabled,
}: {
  error: string | null;
  pending: boolean;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: () => void;
  disabled?: boolean;
}): ReactNode {
  const common = useDict().common;
  return (
    <div className="sticky -bottom-5 -mx-5 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-border bg-card px-5 py-3 sm:-bottom-6 sm:-mx-6 sm:-mb-6 sm:px-6">
      {error ? (
        <p role="alert" className="w-full text-sm text-danger sm:me-auto sm:w-auto sm:flex-1">
          {error}
        </p>
      ) : null}
      <Button type="button" variant="ghost" size="lg" onClick={onCancel} disabled={pending}>
        {common.cancel}
      </Button>
      <Button type="button" size="lg" className="px-4" onClick={onSubmit} disabled={pending || disabled}>
        {pending ? <Loader2 className="animate-spin" /> : null}
        {submitLabel}
      </Button>
    </div>
  );
}
