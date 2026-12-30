import { describe, it, expect } from "vitest";
import {
  resolveReplyLocale,
  translateDefinition,
  translateReady,
} from "@/lib/auto-reply/reply-locale";
import { buildTemplate, TEMPLATE_IDS } from "@/lib/flows/templates";
import { getDictionary } from "@/lib/i18n/dictionaries";

const en = getDictionary("en");
const ar = getDictionary("ar");

describe("resolveReplyLocale", () => {
  it("keeps the chosen language whatever the app's is", () => {
    expect(resolveReplyLocale("ar", "en")).toBe("ar");
  });

  it("follows the app until one is chosen", () => {
    expect(resolveReplyLocale(undefined, "ar")).toBe("ar");
    expect(resolveReplyLocale("xx", "en")).toBe("en");
  });
});

describe("ready-made texts", () => {
  it("offers the same number of suggestions in both languages", () => {
    for (const key of ["publicReply", "ytReply", "dmMessage", "dmReply"] as const) {
      expect(ar.automations.suggestions[key]).toHaveLength(en.automations.suggestions[key].length);
    }
    expect(Object.keys(ar.flows.defaults)).toEqual(Object.keys(en.flows.defaults));
  });
});

describe("translateReady", () => {
  it("swaps a ready-made message and back", () => {
    const message = en.automations.suggestions.dmMessage[0];
    const arabic = translateReady(message, "ar");
    expect(arabic).toBe(ar.automations.suggestions.dmMessage[0]);
    expect(translateReady(arabic, "en")).toBe(message);
  });

  it("swaps only the ready-made lines of a list of replies", () => {
    const list = `${en.automations.form.defaultTemplate}\nMy own words`;
    expect(translateReady(list, "ar")).toBe(`${ar.automations.form.defaultTemplate}\nMy own words`);
  });

  it("leaves the owner's own text alone", () => {
    expect(translateReady("Here is my guide", "ar")).toBe("Here is my guide");
    expect(translateReady("", "ar")).toBe("");
  });
});

describe("translateDefinition", () => {
  it("turns every untouched template into the one built in the other language", () => {
    const url = "https://www.instagram.com/me/";
    for (const id of TEMPLATE_IDS) {
      const english = buildTemplate(id, en.flows.defaults, url);
      const arabic = buildTemplate(id, ar.flows.defaults, url);
      const texts = (d: typeof english) => d.nodes.map((n) => JSON.stringify(n.data).match(/[\u0600-\u06FF]/g)?.length ?? 0);
      expect(texts(translateDefinition(english, "ar"))).toEqual(texts(arabic));
    }
  });
});
