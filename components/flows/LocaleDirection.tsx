"use client";

import type { ReactNode } from "react";
import { Direction } from "radix-ui";
import { dirForLocale } from "@/lib/i18n/config";
import { useLocale } from "@/lib/i18n/I18nProvider";

/** Radix tabs and selects render left to right unless told otherwise. */
export function LocaleDirection({ children }: { children: ReactNode }) {
  return <Direction.Provider dir={dirForLocale(useLocale())}>{children}</Direction.Provider>;
}
