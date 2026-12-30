"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { ReelPicker, type PickableReel, type ReelUse } from "@/components/automations/ReelPicker";
import { Button } from "@/components/ui/button";
import { mediaOf, type FlowMedia } from "@/lib/flows/definition";
import { useDict } from "@/lib/i18n/I18nProvider";

/** Asks which reel a flow is for before it is made. Nothing is picked for the owner. */
export function FlowReelForm({
  use,
  submitLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  use: ReelUse;
  submitLabel: string;
  pending: boolean;
  onSubmit: (reel: FlowMedia) => void;
  onCancel: () => void;
}) {
  const common = useDict().common;
  const [choice, setChoice] = useState<PickableReel | "any" | null>(null);
  return (
    <div className="space-y-5">
      <ReelPicker
        use={use}
        value={choice === "any" ? null : choice}
        onChange={setChoice}
        any={{ selected: choice === "any", onSelect: () => setChoice("any") }}
        disabled={pending}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="lg" onClick={onCancel} disabled={pending}>
          {common.cancel}
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={!choice || pending}
          onClick={() => choice && onSubmit(mediaOf(choice === "any" ? null : choice))}
        >
          {pending ? <Loader2 className="animate-spin" /> : null}
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}
