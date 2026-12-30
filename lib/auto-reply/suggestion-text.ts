// How a ready-made sentence or emoji lands in a form field.

/** Adds a reply to a one-reply-per-line list; an empty list becomes the reply. */
export function appendLine(value: string, line: string): string {
  return value.trim() ? `${value.replace(/\s+$/, "")}\n${line}` : line;
}

/** Inserts at the cursor. A field nobody has clicked into yet gets it at the end. */
export function insertAtSelection(
  value: string,
  insertText: string,
  selectionStart: number | null,
  selectionEnd: number | null
): string {
  const start = selectionEnd ? (selectionStart ?? value.length) : value.length;
  const end = selectionEnd || value.length;
  return value.slice(0, start) + insertText + value.slice(end);
}
