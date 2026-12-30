// Transactional email (L9 / B4). Thin wrapper over the Resend HTTP API — no SDK
// dependency, one fetch. Server-only.
//
// Fail-open by design: when RESEND_API_KEY / EMAIL_FROM aren't configured (or the
// send errors), `sendEmail` logs and returns false instead of throwing, so a
// publish flow can never be broken by a missing notification. The founder wires
// the keys when Resend is ready; until then emails silently no-op.

import "server-only";

const RESEND_ENDPOINT = "https://api.resend.com/emails";

export type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
  text?: string;
  /** Shown instead of the name in EMAIL_FROM; the address stays ours. */
  fromName?: string;
  replyTo?: string;
  /** `path` is a URL the provider downloads the file from. */
  attachments?: { filename: string; path: string }[];
};

export type EmailResult = { ok: true } | { ok: false; error: string };

function withDisplayName(from: string, name: string | undefined): string {
  const clean = name?.replace(/[\r\n"<>\\]/g, "").trim();
  if (!clean) return from;
  const address = from.match(/<([^>]+)>/)?.[1] ?? from;
  return `"${clean}" <${address}>`;
}

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.EMAIL_FROM?.trim());
}

// Returns true only when the provider accepted the message. Never throws.
export async function sendEmail(input: SendEmailInput): Promise<boolean> {
  return (await deliverEmail(input)).ok;
}

// Same as sendEmail, for callers that show the reason to the user.
export async function deliverEmail(input: SendEmailInput): Promise<EmailResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) {
    console.warn("[email] skipped — RESEND_API_KEY / EMAIL_FROM not set");
    return { ok: false, error: "Email sending is not configured." };
  }
  if (!input.to) {
    console.warn("[email] skipped — no recipient");
    return { ok: false, error: "No recipient." };
  }

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: withDisplayName(from, input.fromName),
        to: input.to,
        subject: input.subject,
        html: input.html,
        ...(input.text ? { text: input.text } : {}),
        ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.warn(`[email] send failed ${res.status}: ${body.slice(0, 300)}`);
      return { ok: false, error: `The email provider refused it (${res.status}).` };
    }
    return { ok: true };
  } catch (err) {
    console.warn("[email] send threw:", err instanceof Error ? err.message : err);
    return { ok: false, error: "The email provider could not be reached." };
  }
}
