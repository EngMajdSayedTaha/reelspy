"use client";

import { createContext, useContext, useId, useMemo, useState, type ReactNode } from "react";
import { Languages } from "lucide-react";
import { REPLY_LOCALE_COOKIE } from "@/lib/auto-reply/reply-locale";
import { LOCALES, LOCALE_LABELS, dirForLocale, type Locale } from "@/lib/i18n/config";
import { getDictionary, type Dict } from "@/lib/i18n/dictionaries";
import { useDict } from "@/lib/i18n/I18nProvider";

type ReplyLanguage = {
  locale: Locale;
  /** The dictionary to take reply texts from, never the interface's own. */
  dict: Dict;
  setLocale: (locale: Locale) => void;
};

const ReplyLanguageContext = createContext<ReplyLanguage | null>(null);

export function ReplyLanguageProvider({ initial, children }: { initial: Locale; children: ReactNode }) {
  const [locale, setLocale] = useState(initial);
  const value = useMemo(
    () => ({
      locale,
      dict: getDictionary(locale),
      setLocale: (next: Locale) => {
        document.cookie = `${REPLY_LOCALE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
        setLocale(next);
      },
    }),
    [locale]
  );
  return <ReplyLanguageContext.Provider value={value}>{children}</ReplyLanguageContext.Provider>;
}

export function useReplyLanguage(): ReplyLanguage {
  const context = useContext(ReplyLanguageContext);
  if (!context) throw new Error("useReplyLanguage must be used within a ReplyLanguageProvider");
  return context;
}

/** An empty field starts from the side its language does; typed text decides for itself. */
export function useReplyDir(value: string): "auto" | "ltr" | "rtl" {
  const { locale } = useReplyLanguage();
  return value ? "auto" : dirForLocale(locale);
}

export function ReplyLanguagePicker({
  onPick,
  compact,
}: {
  /** Fires on every press, so pressing the current one still converts older texts. */
  onPick?: (locale: Locale) => void;
  /** Without the explanation, for toolbars. */
  compact?: boolean;
}) {
  const dict = useDict().automations.replyLanguage;
  const { locale, setLocale } = useReplyLanguage();
  const labelId = useId();

  return (
    <div className={compact ? "flex items-center gap-2" : "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-secondary/60 p-3"}>
      <Languages className="size-4 shrink-0 text-accent-brand" aria-hidden />
      <div className={compact ? "sr-only" : "min-w-0 flex-1"}>
        <p id={labelId} className="text-sm font-medium">
          {dict.label}
        </p>
        <p className="text-xs text-muted-foreground">{dict.hint}</p>
      </div>
      <div
        role="group"
        aria-labelledby={labelId}
        title={compact ? dict.label : undefined}
        className="flex shrink-0 rounded-lg border border-border bg-background p-0.5"
      >
        {LOCALES.map((option) => (
          <button
            key={option}
            type="button"
            lang={option}
            aria-pressed={option === locale}
            onClick={() => {
              setLocale(option);
              onPick?.(option);
            }}
            className="rounded-md px-3 py-1 text-sm text-muted-foreground transition outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:bg-accent-brand/15 aria-pressed:font-medium aria-pressed:text-accent-brand"
          >
            {LOCALE_LABELS[option]}
          </button>
        ))}
      </div>
    </div>
  );
}
