"use client";

import { useState } from "react";
import { ReelPicker, type ReelUse } from "@/components/automations/ReelPicker";
import { ReplyListEditor } from "@/components/automations/ReplyListEditor";
import { useDict } from "@/lib/i18n/I18nProvider";
import { mediaOf, type FlowTrigger } from "@/lib/flows/definition";
import { ChoiceField, TextField } from "./fields";

export function TriggerPanel({
  trigger,
  reelUse,
  onChange,
}: {
  trigger: FlowTrigger;
  /** What else answers on each reel. */
  reelUse: ReelUse;
  onChange: (trigger: FlowTrigger) => void;
}) {
  const dict = useDict().flows;
  // Kept as typed: turning it into a list on every key press would eat the comma.
  const [keywords, setKeywords] = useState(trigger.keywords.join("، "));
  const patch = (next: Partial<FlowTrigger>) => onChange({ ...trigger, ...next });

  return (
    <div className="space-y-4">
      <ChoiceField
        label={dict.trigger.title}
        value={trigger.type}
        options={(["comment", "dm", "story_reply"] as const).map((value) => ({
          value,
          label: dict.trigger.type[value],
        }))}
        onChange={(type) => patch({ type })}
      />
      {trigger.type === "comment" ? (
        <ReelPicker
          narrow
          use={reelUse}
          value={
            trigger.mediaId
              ? {
                  id: trigger.mediaId,
                  caption: trigger.mediaCaption ?? undefined,
                  permalink: trigger.mediaPermalink ?? undefined,
                  thumbnail_url: trigger.mediaThumbnail ?? undefined,
                }
              : null
          }
          onChange={(reel) => patch(mediaOf(reel))}
          any={{ selected: !trigger.mediaId, onSelect: () => patch(mediaOf(null)) }}
        />
      ) : null}
      <ChoiceField
        label={dict.trigger.match}
        value={trigger.matchMode}
        options={(["contains", "exact", "any"] as const).map((value) => ({
          value,
          label: dict.trigger.mode[value],
        }))}
        onChange={(matchMode) => patch({ matchMode })}
      />
      {trigger.matchMode !== "any" ? (
        <TextField
          label={dict.trigger.keywords}
          hint={dict.trigger.keywordsHint}
          value={keywords}
          onChange={(value) => {
            setKeywords(value);
            patch({
              keywords: value
                .split(/[,،\n]+/)
                .map((k) => k.trim().toLowerCase().slice(0, 60))
                .filter(Boolean)
                .slice(0, 20),
            });
          }}
        />
      ) : null}
      {trigger.type === "comment" ? (
        <div className="space-y-1.5">
          <ReplyListEditor
            id="flow_public_reply"
            value={trigger.publicReplies.join("\n")}
            onChange={(value) => patch({ publicReplies: value.split("\n") })}
          />
          <p className="text-xs text-muted-foreground">{dict.trigger.publicRepliesHint}</p>
        </div>
      ) : null}
    </div>
  );
}
