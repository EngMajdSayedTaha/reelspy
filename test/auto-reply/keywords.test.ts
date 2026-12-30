import { describe, it, expect } from "vitest";
import { parseKeywords } from "@/lib/auto-reply/keywords";

describe("parseKeywords", () => {
  it("splits on English and Arabic commas and new lines", () => {
    expect(parseKeywords("Link, guide،رابط\nfree")).toEqual(["link", "guide", "رابط", "free"]);
  });

  it("drops blanks and repeats", () => {
    expect(parseKeywords(" link ,, LINK ،")).toEqual(["link"]);
  });

  it("treats a missing field as no keywords", () => {
    expect(parseKeywords(null)).toEqual([]);
  });
});
