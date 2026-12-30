// Shared handling for failed Graph calls in the comment and follow-gate
// pipelines: a safe-to-store message, the side effects a failure should have,
// and enough classification to decide whether another send is safe.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isInvalidTokenError,
  isMetaRateLimitMessage,
  parseGraphError,
} from "@/lib/instagram/graph-api";
import { createMetaRateLimiter } from "@/lib/instagram/rate-limit";

function rawMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// Prefer Meta's user-facing message; never persist the raw body (it can
// include internal request metadata).
export function errorText(err: unknown): string {
  const message = rawMessage(err);
  return (parseGraphError(message) ?? message).slice(0, 500);
}

function graphErrorCode(message: string): number | null {
  const start = message.indexOf("{");
  if (start === -1) return null;
  try {
    const code = (JSON.parse(message.slice(start)) as { error?: { code?: unknown } }).error?.code;
    return typeof code === "number" ? code : null;
  } catch {
    return null;
  }
}

// "User consent is required to access user profile": the person hasn't messaged
// the account yet. It falls in the permission code range but is about them, not
// the app, and it clears as soon as they send a message.
function isConsentError(message: string): boolean {
  return graphErrorCode(message) === 230 || /user consent is required/i.test(message);
}

// Meta's permission family: 3 (capability), 10 (permission denied) and 200-299.
export function isPermissionError(err: unknown): boolean {
  const message = rawMessage(err);
  if (isConsentError(message)) return false;
  const code = graphErrorCode(message);
  return code !== null && (code === 3 || code === 10 || (code >= 200 && code <= 299));
}

// True when Meta answered with a 4xx, i.e. the message was definitely NOT sent.
// A timeout, dropped connection or 5xx is ambiguous: it may have gone out.
export function isDefiniteRejection(err: unknown): boolean {
  return /^Instagram API error \(4\d\d\)/.test(rawMessage(err));
}

// True when sending anything else right now is pointless (throttled, token dead,
// or not permitted), as opposed to Meta rejecting this particular payload.
export function isBlockingFailure(err: unknown): boolean {
  const message = rawMessage(err);
  return isMetaRateLimitMessage(message) || isInvalidTokenError(message) || isPermissionError(err);
}

// Replies deliberately bypass the shared limiter's acquire(): a tripped circuit
// (from reel syncing) silently dropping a time-sensitive DM is worse than the
// negligible quota cost of low-volume comment replies. Throttle signals still
// feed the circuit breaker so syncs back off.
export async function handleGraphFailure(
  admin: SupabaseClient,
  userId: string,
  err: unknown
): Promise<void> {
  const message = rawMessage(err);
  if (isMetaRateLimitMessage(message)) {
    await createMetaRateLimiter(admin, userId)
      .recordThrottle()
      .catch(() => {});
  }
  if (isInvalidTokenError(message)) {
    // Existing Settings UI watches this flag and prompts a reconnect.
    await admin.from("profiles").update({ ig_token_status: "invalid" }).eq("id", userId);
  }
  if (isPermissionError(err)) {
    // With Standard Access, Meta only allows this for people who hold a role on
    // the app, so an ordinary viewer lands here. Say so instead of leaving a
    // bare "failed" in the activity log.
    console.error(
      "[auto-reply] Meta permissions error. If this person has no role on the app, " +
        "the permission needs Advanced Access:",
      errorText(err)
    );
  }
}
