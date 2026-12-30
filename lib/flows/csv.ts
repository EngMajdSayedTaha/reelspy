import type { FlowContact } from "./types";

// Quotes every cell, and defuses text a spreadsheet would run as a formula:
// these values were typed by strangers.
function cell(value: string | null | undefined): string {
  const text = value ?? "";
  // A plain phone number may keep its plus sign.
  const risky = /^[=+\-@\t\r]/.test(text) && !/^\+\d+$/.test(text);
  return `"${(risky ? `'${text}` : text).replace(/"/g, '""')}"`;
}

export function contactsCsv(contacts: FlowContact[]): string {
  const fields = [...new Set(contacts.flatMap((c) => Object.keys(c.fields)))].sort();
  const header = ["username", "name", "email", "phone", "tags", ...fields, "last_message", "added"];
  const rows = contacts.map((c) => [
    c.username,
    c.name,
    c.email,
    c.phone,
    c.tags.join(", "),
    ...fields.map((f) => c.fields[f]),
    c.last_inbound_at,
    c.created_at,
  ]);
  // The byte-order mark makes Excel read Arabic correctly.
  return `\uFEFF${[header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}
