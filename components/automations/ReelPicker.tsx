"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ReelThumb } from "@/components/automations/ReelThumb";
import { Skeleton } from "@/components/ui/skeleton";
import { useDict, useLocale } from "@/lib/i18n/I18nProvider";
import { intlLocale } from "@/lib/i18n/intl";
import { isReelItem } from "@/lib/instagram/insights-export";
import { requestJson } from "@/lib/utils/api";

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

export function ReelPicker({
  taken,
  value,
  onChange,
  disabled,
}: {
  /** Reels that already have an automation; a reel can have only one. */
  taken: string[];
  value: PickableReel | null;
  onChange: (reel: PickableReel) => void;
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
      {problem ? (
        <p className="text-sm text-warning">{problem}</p>
      ) : !free ? (
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-6" role="status" aria-label={dict.loadingReels}>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className={`aspect-[3/4] rounded-lg ${i > 3 ? "hidden sm:block" : ""}`} />
          ))}
        </div>
      ) : free.length === 0 ? (
        <p className="text-sm text-muted-foreground">{dict.noReelsAvailable}</p>
      ) : (
        <>
          <div className="grid max-h-56 grid-cols-4 gap-2 overflow-y-auto p-1 sm:grid-cols-6">
            {free.map((reel) => (
              <label key={reel.id} title={caption(reel)} className="relative cursor-pointer">
                <input
                  type="radio"
                  name="automation_reel"
                  value={reel.id}
                  checked={value?.id === reel.id}
                  disabled={disabled}
                  onChange={() => onChange(reel)}
                  aria-label={caption(reel)}
                  className="peer sr-only"
                />
                <ReelThumb
                  src={reel.thumbnail_url}
                  className="aspect-[3/4] w-full rounded-lg opacity-80 ring-1 ring-border transition hover:opacity-100 peer-checked:opacity-100 peer-checked:ring-3 peer-checked:ring-accent-brand peer-focus-visible:ring-3 peer-focus-visible:ring-ring"
                />
                {reel.timestamp ? (
                  <span className="absolute inset-x-0 bottom-0 rounded-b-lg bg-black/55 py-0.5 text-center text-[10px] text-white">
                    {date.format(new Date(reel.timestamp))}
                  </span>
                ) : null}
              </label>
            ))}
          </div>
          <p dir="auto" className="truncate text-xs text-muted-foreground">
            {value ? caption(value) : dict.pickReel}
          </p>
        </>
      )}
    </div>
  );
}
