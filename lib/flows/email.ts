// The email a flow sends to a follower. Deliberately plain: it is the creator's
// message, not a ReelSpy notification, so it doesn't use lib/email/layout.

import { escapeHtml } from "@/lib/email/layout";

export function flowEmail(input: {
  body: string;
  button: { title: string; url: string } | null;
}): { html: string; text: string } {
  const paragraphs = input.body
    .trim()
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p dir="auto" style="margin:0 0 16px">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`
    )
    .join("");
  const button = input.button
    ? `<p style="margin:24px 0"><a href="${escapeHtml(input.button.url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#121212;color:#ffffff;text-decoration:none;font-weight:600">${escapeHtml(input.button.title)}</a></p>`
    : "";
  return {
    html: `<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;color:#0f172a;font:16px/1.7 -apple-system,'Segoe UI',Roboto,Tahoma,Arial,sans-serif"><div dir="auto" style="max-width:560px;margin:0 auto">${paragraphs}${button}</div></body></html>`,
    text: input.button
      ? `${input.body.trim()}\n\n${input.button.title}: ${input.button.url}`
      : input.body.trim(),
  };
}
