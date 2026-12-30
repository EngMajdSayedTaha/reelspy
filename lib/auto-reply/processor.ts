// The comment-processing pipeline shared by the webhook route AND the polling
// fallback cron, so both paths behave identically and stay idempotent.
//
// Idempotency: the FIRST thing written for a matched comment is an insert into
// automation_events, whose comment_id is UNIQUE. A duplicate insert (webhook
// retry, webhook + polling overlap, concurrent invocations) fails with 23505
// and the pipeline stops — the insert IS the lock, so a comment can never be
// double-replied or double-DMed.

import type { SupabaseClient } from "@supabase/supabase-js";
import { getIgCredentials, getPageCredentials } from "@/lib/instagram/token-store";
import { graphBaseForAuthFlow } from "@/lib/meta/graph";
import { findCommentFlows, startRun } from "@/lib/flows/engine";
import { linkMessage, openFollowGate } from "./follow-gate";
import { replyToComment, sendPrivateReply } from "./graph-calls";
import { errorText, handleGraphFailure } from "./graph-failure";
import { matchKeyword } from "./keyword-match";
import { RECENT_REPLIES_LOOKBACK, cleanReplies, pickPublicReply } from "./public-replies";
import type { CommentWebhookValue, ReelAutomation } from "./types";

export type ProcessResult =
  | "processed"
  | "duplicate"
  | "skipped_echo"
  | "skipped_no_automation"
  | "skipped_no_match"
  | "skipped_invalid";

const UNIQUE_VIOLATION = "23505";

// Picks this comment's public reply, avoiding the ones this reel used last. A
// failed history read only costs the variety, never the reply.
async function choosePublicReply(
  admin: SupabaseClient,
  source: { user_id: string; id: string; public_reply_templates: string[] },
  eventColumn: "automation_id" | "flow_id",
  fallback: string
): Promise<string> {
  let recent: Array<string | null> = [];
  if (cleanReplies(source.public_reply_templates).length > 1) {
    const { data, error } = await admin
      .from("automation_events")
      .select("public_reply_text")
      .eq("user_id", source.user_id)
      .eq(eventColumn, source.id)
      .order("created_at", { ascending: false })
      .limit(RECENT_REPLIES_LOOKBACK);
    if (error) console.error("Failed to read recent public replies", error.message);
    recent = (data ?? []).map((event: { public_reply_text: string | null }) => event.public_reply_text);
  }
  return pickPublicReply(source.public_reply_templates, recent, fallback);
}

export async function processCommentChange(
  admin: SupabaseClient,
  igAccountId: string,
  value: CommentWebhookValue
): Promise<ProcessResult> {
  if (!value?.id) return "skipped_invalid";

  // Replies to comments are out of scope — and skipping them is also the
  // second line of defence against the bot's own public reply re-triggering
  // the webhook (echo loop).
  if (value.parent_id) return "skipped_echo";

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, ig_user_id")
    .eq("ig_user_id", igAccountId)
    .maybeSingle();

  if (profileError) throw new Error(profileError.message);
  if (!profile) return "skipped_no_automation";

  // Echo-loop filter, first line: never react to the account's own comments.
  if (value.from?.id && value.from.id === profile.ig_user_id) return "skipped_echo";

  const mediaId = value.media?.id;
  if (!mediaId) return "skipped_invalid";

  // A flow made for this reel wins, then the reel's simple automation, then a
  // flow that covers every reel.
  const flows = await findCommentFlows(admin, profile.id, mediaId, value.text);

  const { data: automation, error: automationError } = await admin
    .from("reel_automations")
    .select("*")
    .eq("user_id", profile.id)
    .eq("ig_media_id", mediaId)
    .eq("is_active", true)
    .maybeSingle<ReelAutomation>();

  if (automationError) throw new Error(automationError.message);

  const automationMatch = automation
    ? matchKeyword(value.text, automation.keywords, automation.match_mode)
    : null;
  const flow = flows.forReel ?? (automationMatch ? null : flows.forAnyReel);
  if (!flow && !automation) return "skipped_no_automation";
  const matched = flow
    ? matchKeyword(value.text, flow.keywords, flow.match_mode)
    : automationMatch;
  if (!matched) return "skipped_no_match";

  // A flow may have no public reply at all; a simple automation always has one.
  const publicReply = flow
    ? await choosePublicReply(admin, flow, "flow_id", "")
    : await choosePublicReply(admin, automation!, "automation_id", "Check your DMs 📩");

  // Dedupe-as-lock: claim the comment before sending anything. The chosen reply
  // goes in with the claim, so comments arriving together see each other's pick.
  const { error: insertError } = await admin.from("automation_events").insert({
    user_id: profile.id,
    ...(flow ? { flow_id: flow.id } : { automation_id: automation!.id }),
    comment_id: value.id,
    ig_media_id: mediaId,
    comment_text: value.text?.slice(0, 500) ?? null,
    commenter_id: value.from?.id ?? null,
    commenter_username: value.from?.username ?? null,
    matched_keyword: matched,
    public_reply_text: publicReply || null,
  });

  if (insertError) {
    if (insertError.code === UNIQUE_VIOLATION) return "duplicate";
    throw new Error(insertError.message);
  }

  const update: Record<string, unknown> = {};

  const credentials = await getIgCredentials(admin, profile.id).catch(() => null);

  // Step 1 — public reply (user token). A failure here does NOT block the DM —
  // the DM is the point of the feature.
  if (!publicReply) {
    update.public_reply_status = "skipped";
  } else if (credentials) {
    try {
      await replyToComment(
        value.id,
        publicReply,
        credentials.token,
        graphBaseForAuthFlow(credentials.authFlow)
      );
      update.public_reply_status = "sent";
    } catch (err) {
      update.public_reply_status = "failed";
      update.public_reply_error = errorText(err);
      await handleGraphFailure(admin, profile.id, err);
    }
  } else {
    update.public_reply_status = "skipped";
    update.public_reply_error = "Instagram not connected.";
  }

  // Step 2 — the DM. A flow keeps its own run log; this row only says whether it
  // got going.
  if (flow) {
    try {
      const result = await startRun(admin, flow, {
        senderId: value.from?.id ?? null,
        username: value.from?.username ?? null,
        commentId: value.id,
        text: value.text ?? null,
      });
      update.dm_status = result.status === "failed" ? "failed" : "sent";
      if (result.error) update.dm_error = result.error;
    } catch (err) {
      update.dm_status = "failed";
      update.dm_error = errorText(err);
    }
    return finishEvent(admin, value.id, update);
  }

  // Private reply DM (page token). With the follow gate on, this DM
  // carries buttons instead of the link; follow-gate.ts delivers the link later.
  const page = await getPageCredentials(admin, profile.id).catch(() => null);
  if (page) {
    try {
      if (automation!.follow_gate) {
        await openFollowGate(admin, page, automation!, {
          id: value.id,
          commenterId: value.from?.id ?? null,
        });
      } else {
        await sendPrivateReply(page.pageId, value.id, linkMessage(automation!), page.pageToken);
      }
      update.dm_status = "sent";
    } catch (err) {
      update.dm_status = "failed";
      update.dm_error = errorText(err);
      await handleGraphFailure(admin, profile.id, err);
    }
  } else {
    update.dm_status = "failed";
    update.dm_error = "No Facebook Page credentials — reconnect Instagram in Settings.";
  }

  return finishEvent(admin, value.id, update);
}

async function finishEvent(
  admin: SupabaseClient,
  commentId: string,
  update: Record<string, unknown>
): Promise<ProcessResult> {
  const { error: updateError } = await admin
    .from("automation_events")
    .update({ ...update, processed_at: new Date().toISOString() })
    .eq("comment_id", commentId);

  if (updateError) {
    console.error("Failed to record automation event result", updateError);
  }

  return "processed";
}
