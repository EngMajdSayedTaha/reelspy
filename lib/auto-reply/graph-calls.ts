// Graph API WRITE calls for the Auto-Reply module.
//
// Kept out of lib/instagram/graph-api.ts on purpose: that client is the
// read-only Business Discovery layer. Errors are thrown in the exact same
// "Instagram API error (status): body" shape so the shared helpers
// (parseGraphError, isInvalidTokenError, isMetaRateLimitMessage) work on them.
//
// Required Meta permissions (granted on reconnect, see app/api/ig/connect):
//   - instagram_manage_comments  → replyToComment, fetchRecentComments
//   - instagram_manage_messages + pages_messaging → sendPrivateReply,
//     sendButtonMessage, getFollowStatus
//   - pages_manage_metadata      → subscribePageToWebhooks

import { GRAPH_BASE } from "@/lib/meta/graph";

// Same reasoning as GRAPH_TIMEOUT_MS in lib/instagram/graph-api.ts: a Meta call
// with no ceiling can outlive the serverless invocation, which kills the handler
// before it can log or redirect. subscribePageToWebhooks runs inside the connect
// callback, so an untimed hang there strands the user on a blank page.
const GRAPH_TIMEOUT_MS = Number(process.env.META_GRAPH_TIMEOUT_MS) || 15_000;

async function postJson<T>(url: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Instagram API error (${response.status}): ${text}`);
  }

  return (await response.json()) as T;
}

// Public reply under a comment. Uses the long-lived USER token — unlike the
// Page-token functions below, this one also works with an Instagram-Login
// token, so it accepts the caller's Graph host instead of assuming
// graph.facebook.com. Defaults preserve existing (Facebook-Login) behavior.
export async function replyToComment(
  commentId: string,
  message: string,
  userToken: string,
  graphBase: string = GRAPH_BASE
): Promise<string | null> {
  const json = await postJson<{ id?: string }>(`${graphBase}/${commentId}/replies`, {
    message,
    access_token: userToken,
  });
  return json.id ?? null;
}

// Private reply: DM the comment's author. Uses the PAGE token, and Meta allows
// exactly one private reply per comment, within 7 days of the comment.
export async function sendPrivateReply(
  pageId: string,
  commentId: string,
  text: string,
  pageToken: string
): Promise<string | null> {
  const json = await postJson<{ message_id?: string }>(`${GRAPH_BASE}/${pageId}/messages`, {
    recipient: { comment_id: commentId },
    message: { text },
    access_token: pageToken,
  });
  return json.message_id ?? null;
}

// Page-level app subscription — without it Meta delivers NO Instagram webhooks
// for this account, even when the app-level webhook is configured. The
// `comments`/`messages` fields themselves are selected on the Instagram object
// in the App Dashboard; `subscribed_fields` here only accepts Page fields:
// `feed` covers the comment webhooks, `messages` unlocks Instagram Messaging
// (DM) webhook delivery.
export async function subscribePageToWebhooks(
  pageId: string,
  pageToken: string
): Promise<void> {
  await postJson(`${GRAPH_BASE}/${pageId}/subscribed_apps`, {
    subscribed_fields: "feed,messages",
    access_token: pageToken,
  });
}

// Read back which Page webhook fields THIS app is currently subscribed to, so
// the Automations UI can confirm `messages` (DM delivery) is actually active —
// the #1 reason DM auto-reply silently doesn't fire. Returns the field list for
// our app (matched by META_APP_ID when set, else the first subscription).
export async function getPageSubscribedFields(
  pageId: string,
  pageToken: string
): Promise<string[]> {
  const url = new URL(`${GRAPH_BASE}/${pageId}/subscribed_apps`);
  url.searchParams.set("access_token", pageToken);

  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Instagram API error (${response.status}): ${text}`);
  }

  const json = (await response.json()) as {
    data?: Array<{ id?: string; subscribed_fields?: string[] }>;
  };
  const appId = process.env.META_APP_ID;
  const entry = appId ? json.data?.find((d) => d.id === appId) : json.data?.[0];
  return entry?.subscribed_fields ?? [];
}

// Plain DM to an Instagram-scoped user id (the `sender.id` from a messaging
// webhook). Uses the PAGE token. Replying to a just-received message is always
// inside Meta's 24-hour messaging window.
export async function sendDirectMessage(
  pageId: string,
  recipientId: string,
  text: string,
  pageToken: string
): Promise<string | null> {
  const json = await postJson<{ message_id?: string }>(`${GRAPH_BASE}/${pageId}/messages`, {
    recipient: { id: recipientId },
    message: { text },
    access_token: pageToken,
  });
  return json.message_id ?? null;
}

export type MessageButton =
  | { type: "web_url"; url: string; title: string }
  | { type: "postback"; payload: string; title: string };

export type MessageRecipient = { id: string } | { comment_id: string };

// Any message payload (text, quick replies, attachment, template). The recipient
// is either an Instagram-scoped id (inside the 24-hour window) or a comment id,
// which makes it a private reply and spends that comment's single DM.
// recipientId in the result is the person's Instagram-scoped id.
export async function sendInstagramMessage(
  pageId: string,
  recipient: MessageRecipient,
  message: Record<string, unknown>,
  pageToken: string
): Promise<{ messageId: string | null; recipientId: string | null }> {
  const json = await postJson<{ message_id?: string; recipient_id?: string }>(
    `${GRAPH_BASE}/${pageId}/messages`,
    { recipient, message, access_token: pageToken }
  );
  return { messageId: json.message_id ?? null, recipientId: json.recipient_id ?? null };
}

// Button-template message (1-3 buttons, text up to 640 chars).
export async function sendButtonMessage(
  pageId: string,
  recipient: MessageRecipient,
  text: string,
  buttons: MessageButton[],
  pageToken: string
): Promise<{ messageId: string | null; recipientId: string | null }> {
  return sendInstagramMessage(
    pageId,
    recipient,
    {
      attachment: {
        type: "template",
        payload: { template_type: "button", text, buttons },
      },
    },
    pageToken
  );
}

// Does this person follow the connected account? Uses the PAGE token. Throws
// when Meta refuses or omits the answer, so "unknown" can never pass for either
// yes or no. Meta only answers once the person has given consent by messaging
// the account; a comment alone does not count.
export async function getFollowStatus(
  igScopedId: string,
  pageToken: string
): Promise<{ follows: boolean; username: string | null }> {
  const url = new URL(`${GRAPH_BASE}/${igScopedId}`);
  url.searchParams.set("fields", "is_user_follow_business,is_business_follow_user,username");
  url.searchParams.set("access_token", pageToken);

  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Instagram API error (${response.status}): ${text}`);
  }

  const json = (await response.json()) as {
    is_user_follow_business?: boolean;
    username?: string;
  };
  if (typeof json.is_user_follow_business !== "boolean") {
    throw new Error("Meta did not return the follow status for this person.");
  }
  return {
    follows: json.is_user_follow_business,
    username: typeof json.username === "string" ? json.username : null,
  };
}

// Display name and handle, for people who have messaged the account. Best effort.
export async function getContactProfile(
  igScopedId: string,
  pageToken: string
): Promise<{ name: string | null; username: string | null }> {
  try {
    const url = new URL(`${GRAPH_BASE}/${igScopedId}`);
    url.searchParams.set("fields", "name,username");
    url.searchParams.set("access_token", pageToken);
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
    });
    if (!response.ok) return { name: null, username: null };
    const json = (await response.json()) as { name?: string; username?: string };
    return { name: json.name || null, username: json.username || null };
  } catch {
    return { name: null, username: null };
  }
}

// Best-effort username lookup for the event log (messaging webhooks only carry
// the Instagram-scoped id, not the handle). Callers must tolerate null.
export async function getIgUsernameById(
  igScopedId: string,
  pageToken: string
): Promise<string | null> {
  try {
    const url = new URL(`${GRAPH_BASE}/${igScopedId}`);
    url.searchParams.set("fields", "username");
    url.searchParams.set("access_token", pageToken);
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    const json = (await response.json()) as { username?: string };
    return typeof json.username === "string" ? json.username : null;
  } catch {
    return null;
  }
}

export type RecentComment = {
  id: string;
  text?: string;
  timestamp?: string;
  parent_id?: string;
  from?: { id?: string; username?: string };
};

// Recent top-level comments on one of the user's OWN media items. Used by the
// polling fallback (app/api/cron/poll-comments) when webhook delivery is off.
export async function fetchRecentComments(
  mediaId: string,
  userToken: string,
  limit = 25,
  graphBase: string = GRAPH_BASE
): Promise<RecentComment[]> {
  const url = new URL(`${graphBase}/${mediaId}/comments`);
  url.searchParams.set("fields", "id,text,timestamp,parent_id,from{id,username}");
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("access_token", userToken);

  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Instagram API error (${response.status}): ${text}`);
  }

  const json = (await response.json()) as { data?: RecentComment[] };
  return json.data ?? [];
}
