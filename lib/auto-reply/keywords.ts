/** Keywords as typed in a form. Arabic keyboards type "،" where others type ",". */
export function parseKeywords(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return Array.from(
    new Set(
      raw
        .split(/[,،\n]+/)
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}
