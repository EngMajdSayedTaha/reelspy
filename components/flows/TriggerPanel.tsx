"use client";

import { useEffect, useState } from "react";
import { ReplyListEditor } from "@/components/automations/ReplyListEditor";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useDict } from "@/lib/i18n/I18nProvider";
import { isReelItem } from "@/lib/instagram/insights-export";
import type { FlowTrigger } from "@/lib/flows/definition";
import { requestJson } from "@/lib/utils/api";
import { ChoiceField, TextField } from "./fields";

type Reel = {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink?: string;
  thumbnail_url?: string;
  media_url?: string;
};

const ANY = "any";

export function TriggerPanel({
  trigger,
  onChange,
}: {
  trigger: FlowTrigger;
  onChange: (trigger: FlowTrigger) => void;
}) {
  const dict = useDict().flows;
  const [reels, setReels] = useState<Reel[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Kept as typed: turning it into a list on every key press would eat the comma.
  const [keywords, setKeywords] = useState(trigger.keywords.join("، "));
  const patch = (next: Partial<FlowTrigger>) => onChange({ ...trigger, ...next });

  useEffect(() => {
    let stale = false;
    requestJson<{ connected: boolean; media?: Reel[] }>("/api/ig/my-reels", { cache: "no-store" })
      .then((json) => {
        if (!stale) setReels((json.media ?? []).filter((m) => m.id && isReelItem(m)));
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, []);

  const label = (caption: string | null | undefined) =>
    caption?.replace(/\s+/g, " ").trim().slice(0, 60) || dict.trigger.noCaption;
  const options = (reels ?? []).map((reel) => ({ value: reel.id, label: label(reel.caption) }));
  if (trigger.mediaId && !options.some((o) => o.value === trigger.mediaId)) {
    options.unshift({ value: trigger.mediaId, label: label(trigger.mediaCaption) });
  }

  const pickReel = (id: string) => {
    if (id === trigger.mediaId) return;
    const reel = reels?.find((r) => r.id === id);
    patch({
      mediaId: reel ? reel.id : null,
      mediaCaption: reel?.caption?.slice(0, 300) ?? null,
      mediaPermalink: reel?.permalink ?? null,
      mediaThumbnail: reel?.thumbnail_url ?? reel?.media_url ?? null,
    });
  };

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
        <div className="space-y-1.5">
          <p className="text-sm font-medium leading-none">{dict.trigger.reel}</p>
          <SearchableSelect
            ariaLabel={dict.trigger.reel}
            options={options}
            allOption={{ value: ANY, label: dict.trigger.anyReel }}
            value={trigger.mediaId ?? ANY}
            onChange={pickReel}
          />
          {failed || !reels ? (
            <p className="text-xs text-muted-foreground">
              {failed ? dict.trigger.reelsFailed : dict.trigger.loadingReels}
            </p>
          ) : null}
        </div>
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
