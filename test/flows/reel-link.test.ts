import { describe, expect, it } from "vitest";
import { flowSource, reelUseOf } from "@/components/automations/reply-items";
import { mediaOf, mediaSchema } from "@/lib/flows/definition";
import { mediaToRow } from "@/lib/flows/types";
import { getDictionary } from "@/lib/i18n/dictionaries";

const dict = getDictionary("en");

describe("linking a flow to a reel", () => {
  it("stores the reel, cutting a long caption to what the schema allows", () => {
    const media = mediaOf({ id: "1", caption: "x".repeat(900), permalink: "p", media_url: "m" });
    expect(mediaSchema.safeParse(media).success).toBe(true);
    expect(mediaToRow(media)).toEqual({
      ig_media_id: "1",
      media_caption: "x".repeat(300),
      media_permalink: "p",
      media_thumbnail_url: "m",
    });
  });

  it("stores nothing for any reel", () => {
    expect(Object.values(mediaToRow(mediaOf(null)))).toEqual([null, null, null, null]);
  });

  it("names what already answers on each reel", () => {
    const use = reelUseOf(
      [
        { name: "Guide", ig_media_id: "1" },
        { name: "Course", ig_media_id: "1" },
        { name: "Everywhere", ig_media_id: null },
      ],
      [{ ig_media_id: "2" }],
      dict
    );
    expect(use).toEqual({ "1": ["Guide", "Course"], "2": ["Quick reply"] });
  });

  it("says what sets a flow off", () => {
    const flow = { trigger_type: "comment" as const, ig_media_id: "1", media_caption: "My\nreel" };
    expect(flowSource(flow, dict)).toBe("My reel");
    expect(flowSource({ ...flow, ig_media_id: null }, dict)).toBe("Any reel");
    expect(flowSource({ ...flow, trigger_type: "dm" }, dict)).toBe("Someone sends a DM");
  });
});
