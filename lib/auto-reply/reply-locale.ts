// The language of what followers read (replies, suggestions, the texts of a new
// flow), chosen apart from the language of the app itself.

import type { FlowDefinition } from "@/lib/flows/definition";
import { LOCALES, isLocale, type Locale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/dictionaries";

// Its own plain cookie: savePreferences rebuilds reelspy_prefs wholesale.
export const REPLY_LOCALE_COOKIE = "reelspy_reply_lang";

/** Follows the app's language until one is chosen. */
export function resolveReplyLocale(cookie: string | undefined, appLocale: Locale): Locale {
  return isLocale(cookie) ? cookie : appLocale;
}

/** Every ready-made text, in the same order in each language. */
function readyTexts(locale: Locale): string[] {
  const { automations, flows } = getDictionary(locale);
  const { publicReply, ytReply, dmMessage, dmReply } = automations.suggestions;
  return [
    automations.form.defaultTemplate,
    automations.ytForm.defaultTemplate,
    ...publicReply,
    ...ytReply,
    ...dmMessage,
    ...dmReply,
    ...Object.values(flows.defaults),
  ];
}

/** Swaps ready-made lines for the same ones in `to`. What the owner wrote stays. */
export function translateReady(text: string, to: Locale): string {
  const target = readyTexts(to);
  const swap = (value: string) => {
    for (const locale of LOCALES) {
      const index = locale === to ? -1 : readyTexts(locale).indexOf(value.trim());
      if (index >= 0) return target[index];
    }
    return value;
  };
  const whole = swap(text);
  return whole === text && text.includes("\n") ? text.split("\n").map(swap).join("\n") : whole;
}

/** The same for every text of a flow's steps, buttons included. */
export function translateDefinition(definition: FlowDefinition, to: Locale): FlowDefinition {
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return translateReady(value, to);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, walk(entry)]));
    }
    return value;
  };
  return {
    ...definition,
    nodes: definition.nodes.map((node) => ({ ...node, data: walk(node.data) }) as typeof node),
  };
}
