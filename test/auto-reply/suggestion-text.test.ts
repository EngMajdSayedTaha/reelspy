import { describe, it, expect } from "vitest";
import { appendLine, insertAtSelection } from "@/lib/auto-reply/suggestion-text";

describe("appendLine", () => {
  it("adds a new line after what is there", () => {
    expect(appendLine("first line \n", "second line")).toBe("first line\nsecond line");
  });

  it("becomes the only line when the field is empty", () => {
    expect(appendLine("   ", "new text")).toBe("new text");
  });
});

describe("insertAtSelection", () => {
  it("inserts at the cursor", () => {
    expect(insertAtSelection("Hello !", "world", 6, 6)).toBe("Hello world!");
  });

  it("replaces a selected range, also from the very start", () => {
    expect(insertAtSelection("Hello world!", "there", 6, 11)).toBe("Hello there!");
    expect(insertAtSelection("Hello world!", "Bye", 0, 5)).toBe("Bye world!");
  });

  it("appends when the field was never focused", () => {
    expect(insertAtSelection("Hello", " 👋", null, null)).toBe("Hello 👋");
    expect(insertAtSelection("Hello", " 👋", 0, 0)).toBe("Hello 👋");
  });
});
