"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Infinity as AnyIcon, RefreshCw, Workflow } from "lucide-react";
import { ReelThumb } from "@/components/automations/ReelThumb";
import { Skeleton } from "@/components/ui/skeleton";
import { useDict, useLocale } from "@/lib/i18n/I18nProvider";
import { intlLocale } from "@/lib/i18n/intl";
import { isReelItem } from "@/lib/instagram/insights-export";
import { cn } from "@/lib/utils";
import { requestJson } from "@/lib/utils/api";

const TILE =
  "aspect-[3/4] w-full rounded-lg opacity-80 ring-1 ring-border transition hover:opacity-100 peer-checked:opacity-100 peer-checked:ring-3 peer-checked:ring-accent-brand peer-focus-visible:ring-3 peer-focus-visible:ring-ring";

export type PickableReel = {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink?: string;
  thumbnail_url?: string;
  media_url?: string;
  timestamp?: string;
};

/** What already answers on each reel, by reel id. */
export type ReelUse = Record<string, string[]>;

export function ReelPicker({
  taken = [],
  use = {},
  value,
  onChange,
  any,
  narrow,
  disabled,
}: {
  /** Reels to leave out: a quick reply can't share its reel with another. */
  taken?: string[];
  use?: ReelUse;
  value: PickableReel | null;
  onChange: (reel: PickableReel) => void;
  /** Offers "any reel" as the first choice. */
  any?: { selected: boolean; onSelect: () => void };
  /** For side panels. */
  narrow?: boolean;
  disabled?: boolean;
}) {
  const fullDict = useDict().automations;
  const dict = fullDict.form;
  const locale = useLocale();
  const labelId = useId();
  const [reels, setReels] = useState<PickableReel[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Cache-first, so opening the picker normally costs no Graph call. `force`
  // pulls live, for a reel posted a moment ago.
  const load = useCallback(
    async (force: boolean) => {
      if (force) setRefreshing(true);
      try {
        const json = await requestJson<{ connected: boolean; media?: PickableReel[] }>(
          force ? "/api/ig/my-reels?refresh=1" : "/api/ig/my-reels",
          { cache: "no-store" }
        );
        setProblem(json.connected ? null : dict.connectInstagramFirst);
        if (json.connected) setReels((json.media ?? []).filter((m) => m.id && isReelItem(m)));
      } catch {
        setProblem(dict.couldNotLoadReels);
      } finally {
        setRefreshing(false);
      }
    },
    [dict]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- kicks off the initial async fetch
    void load(false);
  }, [load]);

  const free = reels?.filter((reel) => !taken.includes(reel.id));
  // A reel picked long ago may no longer be among the latest ones.
  const listed =
    value && !free?.some((reel) => reel.id === value.id) ? [value, ...(free ?? [])] : (free ?? []);
  const answering = value ? (use[value.id] ?? []) : [];
  const date = new Intl.DateTimeFormat(intlLocale(locale), { month: "short", day: "numeric" });
  const caption = (reel: PickableReel) =>
    reel.caption?.replace(/\s+/g, " ").trim() || fullDict.row.noCaption;

  return (
    <div role="radiogroup" aria-labelledby={labelId} className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span id={labelId} className="text-sm font-medium leading-none">
          {dict.reelLabel}
        </span>
        <button
          type="button"
          onClick={() => load(true)}
          disabled={refreshing || disabled}
          title={dict.refreshTitle}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition hover:text-foreground disabled:opacity-60"
        >
          <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
          {refreshing ? dict.refreshSyncing : dict.refresh}
        </button>
      </div>
      {problem ? <p className="text-sm text-warning">{problem}</p> : null}
      {!problem && free?.length === 0 ? (
        <p className="text-sm text-muted-foreground">{dict.noReelsAvailable}</p>
      ) : null}
      {any || listed.length > 0 || (!free && !problem) ? (
        <>
          <div
            className={cn(
              "grid max-h-56 grid-cols-4 gap-2 overflow-y-auto p-1",
              narrow ? "" : "sm:grid-cols-6"
            )}
          >
            {any ? (
              <label className="relative cursor-pointer">
                <input
                  type="radio"
                  name={labelId}
                  value="any"
                  checked={any.selected}
                  disabled={disabled}
                  onChange={any.onSelect}
                  className="peer sr-only"
                />
                <span className={cn(TILE, "flex flex-col items-center justify-center gap-1 bg-secondary p-1 text-center text-[11px] font-medium leading-tight")}>
                  <AnyIcon className="size-5" aria-hidden />
                  {dict.anyReel}
                </span>
              </label>
            ) : null}
            {listed.map((reel) => (
              <label key={reel.id} title={caption(reel)} className="relative cursor-pointer">
                <input
                  type="radio"
                  name={labelId}
                  value={reel.id}
                  checked={value?.id === reel.id}
                  disabled={disabled}
                  onChange={() => onChange(reel)}
                  aria-label={caption(reel)}
                  className="peer sr-only"
                />
                <ReelThumb src={reel.thumbnail_url} className={TILE} />
                {use[reel.id] ? (
                  <span className="absolute end-1 top-1 rounded-md bg-black/65 p-1 text-white">
                    <Workflow className="size-3" aria-hidden />
                  </span>
                ) : null}
                {reel.timestamp ? (
                  <span className="absolute inset-x-0 bottom-0 rounded-b-lg bg-black/55 py-0.5 text-center text-[10px] text-white">
                    {date.format(new Date(reel.timestamp))}
                  </span>
                ) : null}
              </label>
            ))}
            {!free && !problem
              ? Array.from({ length: narrow ? 3 : 5 }, (_, i) => (
                  <Skeleton
                    key={i}
                    role={i === 0 ? "status" : undefined}
                    aria-label={i === 0 ? dict.loadingReels : undefined}
                    className={`aspect-[3/4] rounded-lg ${i > 2 ? "hidden sm:block" : ""}`}
                  />
                ))
              : null}
          </div>
          {/* Captions can be long; our own hints are read in full. */}
          <p className={`text-xs text-muted-foreground ${value ? "truncate" : ""}`}>
            <bdi>{value ? caption(value) : any?.selected ? dict.anyReelHint : dict.pickReel}</bdi>
          </p>
          {answering.length > 0 ? (
            <p className="text-xs text-warning">{dict.reelInUse(answering.join("، "))}</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
