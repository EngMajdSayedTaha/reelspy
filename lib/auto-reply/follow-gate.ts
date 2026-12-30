// Follow-gated link delivery for reel automations with follow_gate = true.
//
//   comment  → private reply with two buttons, NO link        (openFollowGate)
//   tap      → `messaging_postbacks` webhook                  (processPostback)
//   or typed → "اطلب الرابط" as a normal DM                   (processTypedLinkRequest)
//            → follows?  send dm_message + dm_link, once
//              doesn't?  ask them to follow, same two buttons
//
// Two locks keep this idempotent:
//   1. dm_automation_events.message_id is UNIQUE, so a redelivered webhook stops
//      at the insert, exactly like processor.ts and dm-processor.ts.
//   2. A double tap is two different message ids, so the link itself is claimed
//      by moving the flow row awaiting_follow → sending_link with a conditional
//      UPDATE. Only one caller can win that, and only the winner sends.
//
// Meta's rules that shape the messages:
//   - One private reply per comment, and nothing further until the person
//     responds. So "text first, buttons in a follow-up" is not possible: if Meta
//     rejects the buttons, the text version asks them to type the request.
//   - Meta shares follow status only after the person has messaged the account.
//     If it won't answer yet, we ask them to type the request, which counts.
//   - Button templates don't render on Instagram web, so every message also
//     mentions typing the request.

import type { SupabaseClient } from "@supabase/supabase-js";
import { getPageCredentials, type PageCredentials } from "@/lib/instagram/token-store";
import {
  getFollowStatus,
  sendButtonMessage,
  sendDirectMessage,
  sendPrivateReply,
  type MessageButton,
} from "./graph-calls";
import {
  errorText,
  handleGraphFailure,
  isBlockingFailure,
  isDefiniteRejection,
} from "./graph-failure";
import { matchKeyword } from "./keyword-match";
import type { FollowGateFlow, MessagingWebhookEvent, ReelAutomation } from "./types";

export type FollowGateResult =
  | "link_sent"
  | "asked_to_follow"
  | "already_sent"
  | "follow_check_failed"
  | "send_failed"
  | "duplicate"
  | "skipped_echo"
  | "skipped_no_automation"
  | "skipped_window_closed"
  | "skipped_invalid";

const UNIQUE_VIOLATION = "23505";
const PAYLOAD_PREFIX = "follow_gate:";
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Meta redelivers webhooks for up to 36h, but only lets us answer within 24h.
const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;

// One tap can arrive as both a `messages` and a `messaging_postbacks` event, and
// people double-tap. Don't answer that with two identical reminders.
const REMINDER_DEBOUNCE_MS = 10_000;

/** matched_keyword on this module's dm_automation_events rows. */
export const FOLLOW_GATE_EVENT_KEYWORD = "follow-gate";

const PROFILE_URL = "https://www.instagram.com/majdst_codes";
const REQUEST_LINK = "اطلب الرابط";
const REQUEST_LINK_VARIANTS = [REQUEST_LINK, "أطلب الرابط", "إطلب الرابط"];

const COPY = {
  greeting: `أهلا فيك 👋 الرابط جاهز إلك.\nتابعني أول، وبعدها اكبس «${REQUEST_LINK}» أو اكتبها هون.`,
  greetingText: `أهلا فيك 👋 الرابط جاهز إلك.\nتابعني أول: ${PROFILE_URL}\nوبعدها اكتبلي هون «${REQUEST_LINK}» وببعتلك ياه.`,
  notFollowing: `لسا مش ظاهرة عندي متابعتك 🙏\nتابعني أول، وبعدها اكبس «${REQUEST_LINK}» أو اكتبها هون.`,
  notFollowingText: `لسا مش ظاهرة عندي متابعتك 🙏\nتابعني أول: ${PROFILE_URL}\nوبعدها اكتبلي هون «${REQUEST_LINK}».`,
  checkFailed: `ما قدرت أتأكد من المتابعة هلأ.\nاكتبلي هون «${REQUEST_LINK}» وبشيّك مرة تانية.`,
};

function gateButtons(automationId: string): MessageButton[] {
  return [
    { type: "web_url", url: PROFILE_URL, title: "تابعني أول" },
    { type: "postback", payload: `${PAYLOAD_PREFIX}${automationId}`, title: REQUEST_LINK },
  ];
}

export function automationIdFromPayload(payload: string | undefined): string | null {
  if (!payload?.startsWith(PAYLOAD_PREFIX)) return null;
  const id = payload.slice(PAYLOAD_PREFIX.length);
  return UUID.test(id) ? id : null;
}

export function isTypedLinkRequest(text: string): boolean {
  return matchKeyword(text, REQUEST_LINK_VARIANTS) !== null;
}

/** The DM that carries the link. Same text with and without the gate. */
export function linkMessage(automation: Pick<ReelAutomation, "dm_message" | "dm_link">): string {
  return automation.dm_link
    ? `${automation.dm_message}\n\n${automation.dm_link}`
    : automation.dm_message;
}

// Buttons, or the text version if Meta rejects this payload. The fallback only
// runs when the first message definitely did not go out.
async function withTextFallback<T>(
  sendButtons: () => Promise<T>,
  sendText: () => Promise<unknown>
): Promise<T | null> {
  try {
    return await sendButtons();
  } catch (err) {
    if (!isDefiniteRejection(err) || isBlockingFailure(err)) throw err;
    console.warn("[follow-gate] buttons rejected, sending text instead:", errorText(err));
    await sendText();
    return null;
  }
}

// ── Step 1: the comment's private reply ──────────────────────────────────────

// Throws only when the DM itself fails; the caller records that like any other
// private-reply failure.
export async function openFollowGate(
  admin: SupabaseClient,
  page: PageCredentials,
  automation: ReelAutomation,
  comment: { id: string; commenterId: string | null }
): Promise<void> {
  const openedAt = new Date().toISOString();

  const sent = await withTextFallback(
    () =>
      sendButtonMessage(
        page.pageId,
        { comment_id: comment.id },
        COPY.greeting,
        gateButtons(automation.id),
        page.pageToken
      ),
    () => sendPrivateReply(page.pageId, comment.id, COPY.greetingText, page.pageToken)
  );

  const senderId = sent?.recipientId ?? comment.commenterId;
  if (!senderId) return; // a tap still opens the flow from its payload

  const { error } = await admin.from("follow_gate_flows").insert({
    user_id: automation.user_id,
    automation_id: automation.id,
    sender_id: senderId,
    comment_id: comment.id,
  });
  if (!error) return;
  if (error.code !== UNIQUE_VIOLATION) {
    console.error("[follow-gate] could not record the flow", error.message);
    return;
  }

  // They already went through this gate. A new comment is a new request, so
  // re-open it, unless the row changed after this DM went out: that means they
  // already tapped, and re-opening would allow a second link.
  const { error: reopenError } = await admin
    .from("follow_gate_flows")
    .update({
      comment_id: comment.id,
      status: "awaiting_follow",
      attempts: 0,
      last_attempt_at: null,
      link_sent_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("automation_id", automation.id)
    .eq("sender_id", senderId)
    .lt("updated_at", openedAt);
  if (reopenError) console.error("[follow-gate] could not re-open the flow", reopenError.message);
}

// ── Step 2: "send me the link", tapped or typed ──────────────────────────────

type LinkRequest = { senderId: string; eventId: string; text: string; timestamp?: number };

export async function processPostback(
  admin: SupabaseClient,
  igAccountId: string,
  event: MessagingWebhookEvent
): Promise<FollowGateResult> {
  const senderId = event.sender?.id;
  const automationId = automationIdFromPayload(event.postback?.payload);
  if (!senderId || !automationId) return "skipped_invalid";
  if (senderId === igAccountId) return "skipped_echo";

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id")
    .eq("ig_user_id", igAccountId)
    .maybeSingle();
  if (profileError) throw new Error(profileError.message);
  if (!profile) return "skipped_no_automation";

  const { data: automation, error: automationError } = await admin
    .from("reel_automations")
    .select("*")
    .eq("id", automationId)
    .eq("user_id", profile.id)
    .eq("is_active", true)
    .maybeSingle<ReelAutomation>();
  if (automationError) throw new Error(automationError.message);
  if (!automation) return "skipped_no_automation";

  return answerLinkRequest(admin, automation, {
    senderId,
    // `mid` is present on current API versions; the fallback is still stable
    // across redeliveries of the same tap.
    eventId: event.postback?.mid ?? `postback:${senderId}:${event.timestamp ?? automationId}`,
    text: event.postback?.title ?? REQUEST_LINK,
    timestamp: event.timestamp,
  });
}

// Returns null when this person has no gated flow, so the normal DM keyword
// pipeline handles the message as if this module didn't exist.
export async function processTypedLinkRequest(
  admin: SupabaseClient,
  userId: string,
  request: LinkRequest
): Promise<FollowGateResult | null> {
  const { data: flows, error: flowsError } = await admin
    .from("follow_gate_flows")
    .select("automation_id, status")
    .eq("user_id", userId)
    .eq("sender_id", request.senderId)
    .order("updated_at", { ascending: false })
    .limit(20);
  if (flowsError) {
    console.error("[follow-gate] flow lookup failed", flowsError.message);
    return null;
  }
  if (!flows || flows.length === 0) return null;

  const { data: automations, error: automationsError } = await admin
    .from("reel_automations")
    .select("*")
    .eq("user_id", userId)
    .eq("is_active", true)
    .in("id", flows.map((flow) => flow.automation_id));
  if (automationsError) throw new Error(automationsError.message);

  const active = new Map(((automations ?? []) as ReelAutomation[]).map((a) => [a.id, a]));
  const candidates = flows.filter((flow) => active.has(flow.automation_id));
  // Typed text doesn't say which reel: take the latest one still waiting.
  const flow = candidates.find((f) => f.status === "awaiting_follow") ?? candidates[0];
  if (!flow) return null;

  return answerLinkRequest(admin, active.get(flow.automation_id)!, request);
}

async function answerLinkRequest(
  admin: SupabaseClient,
  automation: ReelAutomation,
  request: LinkRequest
): Promise<FollowGateResult> {
  // Lock 1: claim this webhook event before doing anything. It also puts the
  // request in the DM activity log. automation_id stays null because it
  // references dm_automations.
  const { error: insertError } = await admin.from("dm_automation_events").insert({
    user_id: automation.user_id,
    message_id: request.eventId,
    sender_id: request.senderId,
    message_text: request.text.slice(0, 500),
    matched_keyword: FOLLOW_GATE_EVENT_KEYWORD,
  });
  if (insertError) {
    if (insertError.code === UNIQUE_VIOLATION) return "duplicate";
    throw new Error(insertError.message);
  }

  const outcome = await deliverOrRemind(admin, automation, request).catch(
    (err): Outcome => ({ result: "send_failed", status: "failed", error: errorText(err) })
  );

  const { error: updateError } = await admin
    .from("dm_automation_events")
    .update({
      reply_status: outcome.status,
      reply_error: outcome.error ?? null,
      sender_username: outcome.username ?? null,
      processed_at: new Date().toISOString(),
    })
    .eq("message_id", request.eventId);
  if (updateError) console.error("[follow-gate] could not record the result", updateError.message);

  return outcome.result;
}

type Outcome = {
  result: FollowGateResult;
  status: "sent" | "failed" | "skipped";
  error?: string;
  username?: string | null;
};

function windowClosed(timestamp: number | undefined): boolean {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return false;
  // Instagram sends milliseconds; Meta's postback reference shows seconds.
  const ms = value < 1e12 ? value * 1000 : value;
  return Date.now() - ms > MESSAGING_WINDOW_MS;
}

async function deliverOrRemind(
  admin: SupabaseClient,
  automation: ReelAutomation,
  request: LinkRequest
): Promise<Outcome> {
  if (windowClosed(request.timestamp)) {
    return {
      result: "skipped_window_closed",
      status: "skipped",
      error: "Arrived after Meta's 24-hour messaging window closed.",
    };
  }

  const page = await getPageCredentials(admin, automation.user_id).catch(() => null);
  if (!page) {
    return {
      result: "send_failed",
      status: "failed",
      error: "No Facebook Page credentials — reconnect Instagram in Settings.",
    };
  }

  const flow = await getOrCreateFlow(admin, automation, request.senderId);
  if (flow.status !== "awaiting_follow") return { result: "already_sent", status: "skipped" };

  let username: string | null = null;
  // If the gate was switched off after the DM went out, just hand over the link.
  if (automation.follow_gate) {
    try {
      const follow = await getFollowStatus(request.senderId, page.pageToken);
      username = follow.username;
      if (!follow.follows) return await askToFollow(admin, page, automation, flow, username);
    } catch (err) {
      await handleGraphFailure(admin, automation.user_id, err);
      // Unknown is not "following": never send the link on an unanswered check.
      if (!isBlockingFailure(err)) {
        await sendDirectMessage(
          page.pageId,
          request.senderId,
          COPY.checkFailed,
          page.pageToken
        ).catch((sendErr) => handleGraphFailure(admin, automation.user_id, sendErr));
      }
      return {
        result: "follow_check_failed",
        status: "failed",
        error: `Follow check failed: ${errorText(err)}`.slice(0, 500),
        username,
      };
    }
  }

  return sendLinkOnce(admin, page, automation, flow, username);
}

async function getOrCreateFlow(
  admin: SupabaseClient,
  automation: ReelAutomation,
  senderId: string
): Promise<FollowGateFlow> {
  const { error: insertError } = await admin.from("follow_gate_flows").insert({
    user_id: automation.user_id,
    automation_id: automation.id,
    sender_id: senderId,
  });
  if (insertError && insertError.code !== UNIQUE_VIOLATION) throw new Error(insertError.message);

  const { data, error } = await admin
    .from("follow_gate_flows")
    .select("*")
    .eq("automation_id", automation.id)
    .eq("sender_id", senderId)
    .maybeSingle<FollowGateFlow>();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Follow-gate flow not found.");
  return data;
}

async function askToFollow(
  admin: SupabaseClient,
  page: PageCredentials,
  automation: ReelAutomation,
  flow: FollowGateFlow,
  username: string | null
): Promise<Outcome> {
  const skipped: Outcome = { result: "asked_to_follow", status: "skipped", username };
  if (
    flow.last_attempt_at &&
    Date.now() - new Date(flow.last_attempt_at).getTime() < REMINDER_DEBOUNCE_MS
  ) {
    return skipped;
  }

  // Conditional on the count we read, so of two simultaneous taps one reminds.
  const now = new Date().toISOString();
  const { data: claimed, error } = await admin
    .from("follow_gate_flows")
    .update({ attempts: flow.attempts + 1, last_attempt_at: now, updated_at: now })
    .eq("id", flow.id)
    .eq("status", "awaiting_follow")
    .eq("attempts", flow.attempts)
    .select("id");
  if (error) throw new Error(error.message);
  if (!claimed || claimed.length === 0) return skipped;

  try {
    await withTextFallback(
      () =>
        sendButtonMessage(
          page.pageId,
          { id: flow.sender_id },
          COPY.notFollowing,
          gateButtons(automation.id),
          page.pageToken
        ),
      () => sendDirectMessage(page.pageId, flow.sender_id, COPY.notFollowingText, page.pageToken)
    );
    return { result: "asked_to_follow", status: "sent", username };
  } catch (err) {
    await handleGraphFailure(admin, automation.user_id, err);
    return { result: "send_failed", status: "failed", error: errorText(err), username };
  }
}

async function sendLinkOnce(
  admin: SupabaseClient,
  page: PageCredentials,
  automation: ReelAutomation,
  flow: FollowGateFlow,
  username: string | null
): Promise<Outcome> {
  // Lock 2: only one request can move the flow out of awaiting_follow.
  const { data: claimed, error: claimError } = await admin
    .from("follow_gate_flows")
    .update({ status: "sending_link", updated_at: new Date().toISOString() })
    .eq("id", flow.id)
    .eq("status", "awaiting_follow")
    .select("id");
  if (claimError) throw new Error(claimError.message);
  if (!claimed || claimed.length === 0) {
    return { result: "already_sent", status: "skipped", username };
  }

  try {
    await sendDirectMessage(page.pageId, flow.sender_id, linkMessage(automation), page.pageToken);
  } catch (err) {
    await handleGraphFailure(admin, automation.user_id, err);
    if (isDefiniteRejection(err)) {
      // Not sent, so let them try again.
      await admin
        .from("follow_gate_flows")
        .update({ status: "awaiting_follow", updated_at: new Date().toISOString() })
        .eq("id", flow.id)
        .eq("status", "sending_link");
    }
    // Otherwise (timeout, 5xx) it may have gone out: keep the lock rather than
    // risk a second link. A new comment re-opens the flow.
    return { result: "send_failed", status: "failed", error: errorText(err), username };
  }

  const now = new Date().toISOString();
  const { error } = await admin
    .from("follow_gate_flows")
    .update({ status: "link_sent", link_sent_at: now, updated_at: now })
    .eq("id", flow.id);
  // Still locked by sending_link if this fails, so no second link either way.
  if (error) console.error("[follow-gate] could not mark the link as sent", error.message);

  return { result: "link_sent", status: "sent", username };
}
