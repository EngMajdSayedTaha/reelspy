// Text personalisation and reading people's answers. Pure.

import { EMAIL_PATTERN, MAX_TEXT_BYTES, byteLength, type NodeOf } from "./definition";
import type { FlowContact } from "./types";

type ContactValues = Pick<FlowContact, "username" | "name" | "email" | "phone" | "fields">;

/**
 * Replaces {{name}}, {{username}}, {{email}}, {{phone}}, {{comment}} and custom
 * fields, plus {{answer}} where a step confirms an answer it already has.
 */
export function personalise(
  template: string,
  contact: ContactValues | null,
  triggerText: string | null,
  answer?: string
): string {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, raw: string) => {
    const key = raw.toLowerCase();
    if (key === "comment") return triggerText ?? "";
    if (key === "answer" && answer !== undefined) return answer;
    if (!contact) return "";
    if (key === "name") return contact.name ?? contact.username ?? "";
    if (key === "username" || key === "email" || key === "phone") return contact[key] ?? "";
    const field = Object.keys(contact.fields).find((k) => k.toLowerCase() === key);
    return field ? contact.fields[field] : "";
  });
}

/** Cuts to Meta's byte limit without splitting a character. */
export function clipToBytes(text: string, max = MAX_TEXT_BYTES): string {
  if (byteLength(text) <= max) return text;
  let out = "";
  let size = 0;
  for (const char of text) {
    size += byteLength(char);
    if (size > max - 3) return `${out}…`; // "…" is 3 bytes
    out += char;
  }
  return out;
}

function toLatinDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/** The usable answer inside what they typed, or null when there isn't one. */
export function readAnswer(field: NodeOf<"ask">["data"]["field"], text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  if (field === "email") return value.match(EMAIL_PATTERN)?.[0].toLowerCase() ?? null;
  if (field === "phone") {
    const match = toLatinDigits(value).match(/\+?\d[\d\s().-]{6,}\d/)?.[0];
    const digits = match?.replace(/[^\d+]/g, "");
    return digits && /^\+?\d{8,15}$/.test(digits) ? digits : null;
  }
  return value.slice(0, field === "name" ? 80 : 500);
}

export type DmAttachment = "file" | "image" | "video" | "audio";

/** How Instagram can show this file in a DM; null means send it as a link. */
export function attachmentType(mime: string, sizeBytes: number): DmAttachment | null {
  const mb = sizeBytes / (1024 * 1024);
  if (mb > 25) return null;
  if (mime === "application/pdf") return "file";
  if (mime === "image/png" || mime === "image/jpeg") return mb <= 8 ? "image" : null;
  if (["video/mp4", "video/ogg", "video/x-msvideo", "video/quicktime", "video/webm"].includes(mime)) {
    return "video";
  }
  if (["audio/aac", "audio/mp4", "audio/x-m4a", "audio/wav", "audio/x-wav"].includes(mime)) {
    return "audio";
  }
  return null;
}
