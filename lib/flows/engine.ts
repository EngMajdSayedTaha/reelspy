// Runs flows: one flow_runs row per person per trip through a flow.
//
//   comment / DM / story reply → startRun
//   button tap                 → handleFlowTap
//   typed message              → handleFlowMessage
//   "wait" step is over        → resumeDueRuns
//
// Each of those claims the run, then `advance` walks from step to step until one
// has to wait, the flow ends, or something fails.
//
// Idempotency: a webhook event is claimed once in flow_inbound_events, and a run
// is claimed with a conditional UPDATE on its `version`. Whoever loses either
// does nothing.
//
// Meta's rule that shapes this: a comment allows ONE direct message. Anything
// after that needs the person to answer first, and then stays open for 24 hours.
// When a step wants to send and can't, the run parks as waiting_contact and
// carries on at the person's next message.

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getContactProfile,
  getFollowStatus,
  sendButtonMessage,
  sendInstagramMessage,
  type MessageButton,
  type MessageRecipient,
} from "@/lib/auto-reply/graph-calls";
import {
  errorText,
  handleGraphFailure,
  isBlockingFailure,
  isDefiniteRejection,
} from "@/lib/auto-reply/graph-failure";
import { matchKeyword } from "@/lib/auto-reply/keyword-match";
import type { MessagingWebhookEvent } from "@/lib/auto-reply/types";
import { deliverEmail } from "@/lib/email/send";
import { getPageCredentials, type PageCredentials } from "@/lib/instagram/token-store";
import {
  MAX_BUTTON_TEXT,
  delayMs,
  parseDefinition,
  replyButtons,
  type FlowDefinition,
  type FlowNode,
  type NodeOf,
} from "./definition";
import { flowEmail } from "./email";
import {
  FLOW_FILES_BUCKET,
  type FlowContact,
  type FlowFile,
  type FlowRow,
  type FlowRun,
  type FlowRunStatus,
} from "./types";
import { attachmentType, clipToBytes, personalise, readAnswer } from "./values";

export type FlowResult = {
  status: FlowRunStatus | "duplicate" | "ignored";
  error?: string;
};

const UNIQUE_VIOLATION = "23505";
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** Repeat taps on the same button inside this time are a double tap. */
const TAP_DEBOUNCE_MS = 10_000;
/** A held-back step is only continued by a message this soon after. */
const HELD_STEP_MAX_AGE_MS = 7 * WINDOW_MS;
const MAX_STEPS = 50;
const MAX_INVALID_ANSWERS = 3;
/** Short waits happen inside the webhook; it may run for 60 seconds in all. */
const MAX_INLINE_WAIT_MS = 15_000;
const STALE_RUN_MS = 10 * 60 * 1000;
const FILE_LINK_SECONDS = 7 * 24 * 60 * 60;
/** Stops a stranger from using a flow to flood somebody else's inbox. */
const MAX_EMAILS_PER_DAY = 10;

const WAITING: FlowRunStatus[] = ["waiting_tap", "waiting_input", "waiting_contact"];
const FOLLOWED_WORDS = ["تابعت", "تابعتك", "تم", "done", "followed", "i followed"];

const PAYLOAD_PREFIX = "flow";
/** The follow step's buttons: "send it" before we know, "I followed" after. */
const FOLLOW_OPEN = "open";
export const FOLLOW_CHECK = "check";
/** The question step's buttons, when it already has the answer. */
const ANSWER_KEEP = "keep";
const ANSWER_CHANGE = "change";
const YES_WORDS = ["نعم", "اي", "إي", "ايه", "أيوا", "ايوا", "تمام", "ماشي", "ok", "okay", "yes", "yep"];
const NO_WORDS = ["لا", "لأ", "no"];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Session = {
  admin: SupabaseClient;
  flow: FlowRow;
  definition: FlowDefinition;
  run: FlowRun;
  contact: FlowContact | null;
  page: PageCredentials;
  waitedMs: number;
};

type Step =
  | { kind: "go"; exit: string; detail?: string; problem?: string }
  | {
      kind: "park";
      status: FlowRunStatus;
      detail?: string;
      nodeId?: string;
      resumeAt?: string;
    }
  | { kind: "fail"; error: string };

// ── Contacts ─────────────────────────────────────────────────────────────────

async function getOrCreateContact(
  admin: SupabaseClient,
  userId: string,
  senderId: string,
  username: string | null
): Promise<FlowContact> {
  const { error: insertError } = await admin
    .from("flow_contacts")
    .insert({ user_id: userId, sender_id: senderId, username });
  if (insertError && insertError.code !== UNIQUE_VIOLATION) throw new Error(insertError.message);

  const { data, error } = await admin
    .from("flow_contacts")
    .select("*")
    .eq("user_id", userId)
    .eq("sender_id", senderId)
    .maybeSingle<FlowContact>();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Contact not found.");
  if (username && data.username !== username) {
    return patchContact(admin, data, { username });
  }
  return data;
}

async function patchContact(
  admin: SupabaseClient,
  contact: FlowContact,
  patch: Partial<FlowContact>
): Promise<FlowContact> {
  const { error } = await admin
    .from("flow_contacts")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", contact.id);
  if (error) throw new Error(error.message);
  return { ...contact, ...patch };
}

// Instagram sends milliseconds; Meta's postback reference shows seconds.
function eventTime(timestamp: number | undefined): number {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return Date.now();
  return Math.min(Date.now(), value < 1e12 ? value * 1000 : value);
}

/** Records that this person wrote or tapped, which opens the 24-hour window. */
async function noteInbound(
  admin: SupabaseClient,
  userId: string,
  senderId: string,
  timestamp: number | undefined
): Promise<FlowContact> {
  const contact = await getOrCreateContact(admin, userId, senderId, null);
  const at = eventTime(timestamp);
  if (contact.last_inbound_at && Date.parse(contact.last_inbound_at) >= at) return contact;
  return patchContact(admin, contact, { last_inbound_at: new Date(at).toISOString() });
}

function windowOpen(contact: FlowContact | null): boolean {
  return Boolean(
    contact?.last_inbound_at && Date.now() - Date.parse(contact.last_inbound_at) < WINDOW_MS
  );
}

// ── Locks ────────────────────────────────────────────────────────────────────

async function claimEvent(admin: SupabaseClient, userId: string, eventId: string): Promise<boolean> {
  const { error } = await admin
    .from("flow_inbound_events")
    .insert({ event_id: eventId, user_id: userId });
  if (!error) return true;
  if (error.code === UNIQUE_VIOLATION) return false;
  throw new Error(error.message);
}

async function claimRun(
  admin: SupabaseClient,
  run: FlowRun,
  patch: Partial<FlowRun> = {}
): Promise<FlowRun | null> {
  const { data, error } = await admin
    .from("flow_runs")
    .update({
      ...patch,
      status: "running",
      version: run.version + 1,
      updated_at: new Date().toISOString(),
    })
    .eq("id", run.id)
    .eq("version", run.version)
    .select("*")
    .maybeSingle<FlowRun>();
  if (error) throw new Error(error.message);
  return data;
}

async function saveRun(s: Session, patch: Partial<FlowRun>): Promise<void> {
  const { error } = await s.admin
    .from("flow_runs")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", s.run.id)
    .eq("version", s.run.version);
  if (error) throw new Error(error.message);
  s.run = { ...s.run, ...patch };
}

async function log(
  s: Session,
  node: Pick<FlowNode, "id" | "type">,
  status: "ok" | "waiting" | "failed",
  detail?: string
): Promise<void> {
  const { error } = await s.admin.from("flow_run_events").insert({
    user_id: s.run.user_id,
    run_id: s.run.id,
    contact_id: s.run.contact_id,
    node_id: node.id,
    node_type: node.type,
    status,
    detail: detail?.slice(0, 500) ?? null,
  });
  if (error) console.error("[flows] could not log a step", error.message);
}

// ── Sending ──────────────────────────────────────────────────────────────────

/** Who the next DM can go to, or null while Meta wouldn't accept one. */
function recipient(s: Session): MessageRecipient | null {
  if (s.run.comment_id && !s.run.comment_dm_used) return { comment_id: s.run.comment_id };
  return s.contact && windowOpen(s.contact) ? { id: s.contact.sender_id } : null;
}

async function send(
  s: Session,
  to: MessageRecipient,
  deliver: (to: MessageRecipient) => Promise<{ recipientId: string | null }>
): Promise<void> {
  const { recipientId } = await deliver(to);
  if (!("comment_id" in to)) return;

  // The comment's only DM is spent. Meta's answer also names the person, which
  // the comment webhook doesn't always do.
  const patch: Partial<FlowRun> = { comment_dm_used: true };
  if (recipientId && s.contact?.sender_id !== recipientId) {
    s.contact = await getOrCreateContact(s.admin, s.run.user_id, recipientId, null);
    patch.contact_id = s.contact.id;
  }
  await saveRun(s, patch);
}

const sendText = (s: Session, to: MessageRecipient, text: string) =>
  send(s, to, (r) =>
    sendInstagramMessage(s.page.pageId, r, { text: clipToBytes(text) }, s.page.pageToken)
  );

function payload(run: FlowRun, nodeId: string, buttonId: string): string {
  return `${PAYLOAD_PREFIX}:${run.id}:${nodeId}:${buttonId}`;
}

export function parseFlowPayload(
  value: string | undefined
): { runId: string; nodeId: string; buttonId: string } | null {
  const parts = value?.split(":");
  if (parts?.length !== 4 || parts[0] !== PAYLOAD_PREFIX) return null;
  return { runId: parts[1], nodeId: parts[2], buttonId: parts[3] };
}

// Buttons, or plain text when Meta rejects them. The fallback only runs when the
// first message definitely did not go out. Typing a button's title works like
// tapping it, which also covers Instagram on the web, where buttons don't show.
async function sendWithButtons(
  s: Session,
  to: MessageRecipient,
  text: string,
  buttons: MessageButton[],
  style: "buttons" | "quick_replies" = "buttons"
): Promise<void> {
  try {
    await send(s, to, (r) =>
      style === "buttons"
        ? sendButtonMessage(s.page.pageId, r, text, buttons, s.page.pageToken)
        : sendInstagramMessage(
            s.page.pageId,
            r,
            {
              text,
              quick_replies: buttons.flatMap((b) =>
                b.type === "postback"
                  ? [{ content_type: "text", title: b.title, payload: b.payload }]
                  : []
              ),
            },
            s.page.pageToken
          )
    );
  } catch (err) {
    if (!isDefiniteRejection(err) || isBlockingFailure(err)) throw err;
    console.warn("[flows] buttons rejected, sending text instead:", errorText(err));
    const lines = buttons.map((b) =>
      b.type === "web_url" ? `${b.title}: ${b.url}` : `↩️ «${b.title}»`
    );
    await sendText(s, to, `${text}\n\n${lines.join("\n")}`);
  }
}

async function sendMessageStep(
  s: Session,
  to: MessageRecipient,
  node: NodeOf<"message">
): Promise<void> {
  const text = say(s, node.data.text);
  const { buttons, style } = node.data;
  if (buttons.length === 0) return sendText(s, to, text);

  return sendWithButtons(
    s,
    to,
    style === "buttons" ? text.slice(0, MAX_BUTTON_TEXT) : clipToBytes(text),
    buttons.map((b) =>
      b.kind === "url"
        ? { type: "web_url", url: b.url, title: b.title.trim() }
        : { type: "postback", payload: payload(s.run, node.id, b.id), title: b.title.trim() }
    ),
    style
  );
}

function sendGate(
  s: Session,
  to: MessageRecipient,
  node: NodeOf<"follow_gate">,
  text: string
): Promise<void> {
  return sendWithButtons(s, to, say(s, text).slice(0, MAX_BUTTON_TEXT), [
    { type: "web_url", url: node.data.profileUrl, title: node.data.followTitle.trim() },
    {
      type: "postback",
      payload: payload(s.run, node.id, FOLLOW_CHECK),
      title: node.data.checkTitle.trim(),
    },
  ]);
}

/** First contact, before Meta tells us whether they follow. Doesn't mention it. */
function sendGateOpener(
  s: Session,
  to: MessageRecipient,
  node: NodeOf<"follow_gate">
): Promise<void> {
  return sendWithButtons(s, to, say(s, node.data.openText).slice(0, MAX_BUTTON_TEXT), [
    {
      type: "postback",
      payload: payload(s.run, node.id, FOLLOW_OPEN),
      title: node.data.openTitle.trim(),
    },
  ]);
}

function sendConfirmation(
  s: Session,
  to: MessageRecipient,
  node: NodeOf<"ask">,
  known: string
): Promise<void> {
  const { confirmText, confirmTitle, changeTitle } = node.data;
  return sendWithButtons(s, to, say(s, confirmText, known).slice(0, MAX_BUTTON_TEXT), [
    { type: "postback", payload: payload(s.run, node.id, ANSWER_KEEP), title: confirmTitle.trim() },
    { type: "postback", payload: payload(s.run, node.id, ANSWER_CHANGE), title: changeTitle.trim() },
  ]);
}

const say = (s: Session, template: string, answer?: string) =>
  personalise(template, s.contact, s.run.trigger_text, answer);

async function loadFiles(s: Session, ids: string[]): Promise<FlowFile[]> {
  if (ids.length === 0) return [];
  const { data, error } = await s.admin
    .from("flow_files")
    .select("*")
    .eq("user_id", s.run.user_id)
    .in("id", ids);
  if (error) throw new Error(error.message);
  const files = (data ?? []) as FlowFile[];
  if (files.length !== new Set(ids).size) throw new Error("A file in this step was deleted.");
  return files;
}

async function fileLink(s: Session, file: FlowFile, download: boolean): Promise<string> {
  const { data, error } = await s.admin.storage
    .from(FLOW_FILES_BUCKET)
    .createSignedUrl(file.path, FILE_LINK_SECONDS, download ? { download: file.name } : undefined);
  if (error || !data) throw new Error("The file could not be read from storage.");
  return data.signedUrl;
}

// ── Steps ────────────────────────────────────────────────────────────────────

const HELD: Step = {
  kind: "park",
  status: "waiting_contact",
  detail: "Waiting for them to write: Meta doesn't allow another message yet.",
};

async function runStep(s: Session, node: FlowNode): Promise<Step> {
  switch (node.type) {
    case "message": {
      const to = recipient(s);
      if (!to) return HELD;
      await sendMessageStep(s, to, node);
      return replyButtons(node).length > 0
        ? { kind: "park", status: "waiting_tap" }
        : { kind: "go", exit: "next" };
    }

    case "follow_gate": {
      // Someone who already follows is never asked to. Until Meta tells us, the
      // opener only offers a button, and that tap is what lets us check.
      const follows = await followState(s);
      if (follows) return { kind: "go", exit: "next", detail: "Already following." };
      const to = recipient(s);
      if (!to) return HELD;
      if (follows === null && node.data.openText.trim()) {
        await sendGateOpener(s, to, node);
        return { kind: "park", status: "waiting_tap", detail: "Checking the follow after they tap." };
      }
      await sendGate(s, to, node, node.data.text);
      return { kind: "park", status: "waiting_tap" };
    }

    case "ask": {
      const known = knownAnswer(s.contact, node);
      if (known && node.data.ifKnown === "skip") {
        return { kind: "go", exit: "next", detail: "Already known." };
      }
      const to = recipient(s);
      if (!to) return HELD;
      if (known && node.data.ifKnown === "confirm") {
        await sendConfirmation(s, to, node, known);
        return { kind: "park", status: "waiting_input", detail: "Asked to confirm the saved answer." };
      }
      await sendText(s, to, say(s, node.data.question));
      return { kind: "park", status: "waiting_input" };
    }

    case "send_file":
      return sendFileStep(s, node);

    case "send_email":
      return sendEmailStep(s, node);

    case "delay": {
      const ms = delayMs(node.data);
      if (s.waitedMs + ms <= MAX_INLINE_WAIT_MS) {
        s.waitedMs += ms;
        await sleep(ms);
        return { kind: "go", exit: "next" };
      }
      const next = node.out.next;
      if (!next) return { kind: "go", exit: "next" };
      return {
        kind: "park",
        status: "waiting_delay",
        nodeId: next,
        resumeAt: new Date(Date.now() + ms).toISOString(),
      };
    }

    case "condition": {
      const yes = await testCondition(s, node);
      return { kind: "go", exit: yes ? "yes" : "no", detail: yes ? "Yes" : "No" };
    }

    case "split": {
      const exit = Math.random() * 100 < node.data.percent ? "a" : "b";
      return { kind: "go", exit, detail: exit.toUpperCase() };
    }

    case "tag": {
      if (!s.contact) return { kind: "go", exit: "next", problem: "Nobody to tag yet." };
      const tag = node.data.tag.trim();
      const rest = s.contact.tags.filter((t) => t !== tag);
      s.contact = await patchContact(s.admin, s.contact, {
        tags: node.data.action === "add" ? [...rest, tag] : rest,
      });
      return { kind: "go", exit: "next", detail: tag };
    }

    case "notify":
      return notifyStep(s, node);
  }
}

function knownAnswer(contact: FlowContact | null, node: NodeOf<"ask">): string | null {
  if (!contact) return null;
  const { field, fieldKey } = node.data;
  return (field === "custom" ? contact.fields[fieldKey.trim()] : contact[field]) || null;
}

/**
 * null: Meta hasn't said. It only answers for people who have messaged the
 * account, which may have been before we kept track, so asking is always worth
 * it; but without a message we know of, only a yes is trusted.
 */
async function followState(s: Session): Promise<boolean | null> {
  if (!s.contact) return null;
  try {
    const { follows } = await getFollowStatus(s.contact.sender_id, s.page.pageToken);
    return follows || (s.contact.last_inbound_at ? false : null);
  } catch {
    return null;
  }
}

async function testCondition(s: Session, node: NodeOf<"condition">): Promise<boolean> {
  const { test, tag, fieldKey, value } = node.data;
  switch (test) {
    case "follows": {
      if (!s.contact?.last_inbound_at) return (await followState(s)) === true;
      return (await getFollowStatus(s.contact.sender_id, s.page.pageToken)).follows;
    }
    case "has_email":
      return Boolean(s.contact?.email);
    case "has_phone":
      return Boolean(s.contact?.phone);
    case "has_tag":
      return Boolean(s.contact?.tags.includes(tag.trim()));
    case "field_equals": {
      const actual = s.contact?.fields[fieldKey.trim()] ?? "";
      return actual.trim().toLowerCase() === value.trim().toLowerCase();
    }
  }
}

async function sendFileStep(s: Session, node: NodeOf<"send_file">): Promise<Step> {
  const to = recipient(s);
  if (!to) return HELD;
  const [file] = await loadFiles(s, node.data.fileId ? [node.data.fileId] : []);
  if (!file) return { kind: "fail", error: "No file chosen in this step." };
  const caption = say(s, node.data.caption).trim();

  const asLink = async () => {
    const link = await fileLink(s, file, true);
    const intro = clipToBytes(caption || file.name, 1000 - link.length - 2);
    await sendText(s, to, `${intro}\n\n${link}`);
  };

  // A comment's one private reply takes text only, so the file goes as a link.
  const type = "id" in to ? attachmentType(file.mime_type, file.size_bytes) : null;
  if (!type) {
    await asLink();
    return { kind: "go", exit: "next", detail: `${file.name} (link)` };
  }

  const url = await fileLink(s, file, false);
  try {
    await send(s, to, (r) =>
      sendInstagramMessage(
        s.page.pageId,
        r,
        { attachment: { type, payload: { url } } },
        s.page.pageToken
      )
    );
  } catch (err) {
    if (!isDefiniteRejection(err) || isBlockingFailure(err)) throw err;
    console.warn("[flows] file rejected, sending a link instead:", errorText(err));
    await asLink();
    return { kind: "go", exit: "next", detail: `${file.name} (link)` };
  }
  if (caption) await sendText(s, to, caption);
  return { kind: "go", exit: "next", detail: file.name };
}

async function sendEmailStep(s: Session, node: NodeOf<"send_email">): Promise<Step> {
  // Without an "if it fails" path the flow stops here and shows the reason.
  const problem = (error: string): Step =>
    node.out.error ? { kind: "go", exit: "error", problem: error } : { kind: "fail", error };

  const contact = s.contact;
  if (!contact?.email) return problem("No email address for this person.");

  const { count, error } = await s.admin
    .from("flow_run_events")
    .select("id", { count: "exact", head: true })
    .eq("contact_id", contact.id)
    .eq("node_type", "send_email")
    .eq("status", "ok")
    .gte("created_at", new Date(Date.now() - WINDOW_MS).toISOString());
  if (error) throw new Error(error.message);
  if ((count ?? 0) >= MAX_EMAILS_PER_DAY) return problem("Daily email limit for this person reached.");

  const { data } = node;
  let attachments: { filename: string; path: string }[];
  try {
    const files = await loadFiles(s, data.fileIds);
    attachments = await Promise.all(
      files.map(async (file) => ({ filename: file.name, path: await fileLink(s, file, false) }))
    );
  } catch (err) {
    return problem(errorText(err));
  }

  const hasButton = data.buttonTitle.trim() && data.buttonUrl.trim();
  const { html, text } = flowEmail({
    body: say(s, data.body),
    button: hasButton ? { title: data.buttonTitle.trim(), url: data.buttonUrl.trim() } : null,
  });
  const result = await deliverEmail({
    to: contact.email,
    subject: say(s, data.subject).replace(/\s+/g, " ").trim(),
    html,
    text,
    attachments,
    fromName: data.fromName.trim() || undefined,
    replyTo: data.replyTo.trim() || undefined,
  });
  return result.ok ? { kind: "go", exit: "next", detail: contact.email } : problem(result.error);
}

// Tells the owner. A failed alert must not cost the follower their flow.
async function notifyStep(s: Session, node: NodeOf<"notify">): Promise<Step> {
  const { data } = await s.admin.auth.admin.getUserById(s.run.user_id);
  const to = data?.user?.email;
  const c = s.contact;
  const details = [
    c?.username ? `@${c.username}` : null,
    c?.name,
    c?.email,
    c?.phone,
    ...Object.entries(c?.fields ?? {}).map(([key, value]) => `${key}: ${value}`),
  ].filter(Boolean);
  const result = to
    ? await deliverEmail({
        to,
        subject: `${s.flow.name}${c?.username ? ` · @${c.username}` : ""}`,
        ...flowEmail({
          body: `${say(s, node.data.message)}\n\n${details.join("\n")}`,
          button: null,
        }),
      })
    : { ok: false as const, error: "No email address on your account." };
  return result.ok
    ? { kind: "go", exit: "next" }
    : { kind: "go", exit: "next", problem: result.error };
}

// ── The walk ─────────────────────────────────────────────────────────────────

async function finish(s: Session, status: "completed" | "failed", error?: string): Promise<FlowResult> {
  await saveRun(s, {
    status,
    node_id: null,
    resume_at: null,
    last_error: error ?? null,
    completed_at: new Date().toISOString(),
  });
  return { status, error };
}

async function advance(s: Session, from: string | null | undefined): Promise<FlowResult> {
  let current = from;
  for (let i = 0; i < MAX_STEPS; i++) {
    const node = s.definition.nodes.find((n) => n.id === current);
    if (!node) return finish(s, "completed");

    let step: Step;
    try {
      step = await runStep(s, node);
    } catch (err) {
      await handleGraphFailure(s.admin, s.run.user_id, err);
      step = { kind: "fail", error: errorText(err) };
    }

    if (step.kind === "fail") {
      await log(s, node, "failed", step.error);
      return finish(s, "failed", step.error);
    }
    if (step.kind === "park") {
      await log(s, node, "waiting", step.detail);
      await saveRun(s, {
        status: step.status,
        node_id: step.nodeId ?? node.id,
        resume_at: step.resumeAt ?? null,
        attempts: 0,
      });
      return { status: step.status };
    }
    await log(s, node, step.problem ? "failed" : "ok", step.problem ?? step.detail);
    current = node.out[step.exit];
  }
  return finish(s, "failed", "Stopped: this flow goes round in circles.");
}

/** Runs `work` on a claimed run; whatever goes wrong, the run doesn't stay stuck. */
async function guarded(s: Session, work: () => Promise<FlowResult>): Promise<FlowResult> {
  try {
    return await work();
  } catch (err) {
    await handleGraphFailure(s.admin, s.run.user_id, err);
    const error = errorText(err);
    console.error("[flows] run failed", s.run.id, error);
    return finish(s, "failed", error);
  }
}

async function openSession(
  admin: SupabaseClient,
  flow: FlowRow,
  run: FlowRun,
  contact: FlowContact | null
): Promise<Session | { error: string }> {
  const page = await getPageCredentials(admin, flow.user_id).catch(() => null);
  if (!page) {
    const error = "No Facebook Page credentials — reconnect Instagram in Settings.";
    await admin
      .from("flow_runs")
      .update({
        status: "failed",
        last_error: error,
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", run.id)
      .eq("version", run.version);
    return { error };
  }
  return {
    admin,
    flow,
    definition: parseDefinition(flow.definition),
    run,
    contact,
    page,
    waitedMs: 0,
  };
}

// ── Entry points ─────────────────────────────────────────────────────────────

export async function startRun(
  admin: SupabaseClient,
  flow: FlowRow,
  source: {
    senderId: string | null;
    username?: string | null;
    commentId?: string | null;
    text: string | null;
  }
): Promise<FlowResult> {
  let contact = source.senderId
    ? await getOrCreateContact(admin, flow.user_id, source.senderId, source.username ?? null)
    : null;

  // One conversation at a time: an older flow still waiting for this person must
  // not swallow the answers meant for this one. Its buttons keep working.
  if (contact) {
    const { data: older } = await admin
      .from("flow_runs")
      .select("id, version")
      .eq("contact_id", contact.id)
      .in("status", WAITING);
    for (const run of (older ?? []) as Pick<FlowRun, "id" | "version">[]) {
      await admin
        .from("flow_runs")
        .update({ status: "cancelled", version: run.version + 1, updated_at: new Date().toISOString() })
        .eq("id", run.id)
        .eq("version", run.version);
    }
  }

  const { data: run, error } = await admin
    .from("flow_runs")
    .insert({
      user_id: flow.user_id,
      flow_id: flow.id,
      contact_id: contact?.id ?? null,
      status: "running",
      version: 0,
      attempts: 0,
      comment_id: source.commentId ?? null,
      comment_dm_used: false,
      trigger_text: source.text?.slice(0, 500) ?? null,
    })
    .select("*")
    .single<FlowRun>();
  if (error || !run) throw new Error(error?.message ?? "Could not start the flow.");

  const session = await openSession(admin, flow, run, contact);
  if ("error" in session) return { status: "failed", error: session.error };

  return guarded(session, async () => {
    contact = await fillProfile(session);
    return advance(session, session.definition.start);
  });
}

/** Meta shares the display name only once the person has messaged the account. */
async function fillProfile(s: Session): Promise<FlowContact | null> {
  const c = s.contact;
  if (!c?.last_inbound_at || (c.username && c.name)) return c;
  const profile = await getContactProfile(c.sender_id, s.page.pageToken);
  const patch: Partial<FlowContact> = {};
  if (!c.username && profile.username) patch.username = profile.username;
  if (!c.name && profile.name) patch.name = profile.name;
  if (Object.keys(patch).length > 0) s.contact = await patchContact(s.admin, c, patch);
  return s.contact;
}

async function loadFlow(admin: SupabaseClient, run: FlowRun): Promise<FlowRow | null> {
  const { data, error } = await admin
    .from("flows")
    .select("*")
    .eq("id", run.flow_id)
    .eq("user_id", run.user_id)
    .maybeSingle<FlowRow>();
  if (error) throw new Error(error.message);
  return data;
}

async function userHasFlows(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await admin.from("flows").select("id").eq("user_id", userId).limit(1);
  if (error) {
    // Never let this module take the older automations down with it.
    console.error("[flows] lookup failed", error.message);
    return false;
  }
  return (data ?? []).length > 0;
}

type Inbound = { senderId: string; eventId: string; timestamp?: number };
type InboundMessage = Inbound & { text: string | null; isStoryReply: boolean };

async function tapButton(
  admin: SupabaseClient,
  run: FlowRun,
  contact: FlowContact,
  nodeId: string,
  buttonId: string
): Promise<FlowResult> {
  const flow = await loadFlow(admin, run);
  if (!flow?.is_active) return { status: "ignored" };
  const node = parseDefinition(flow.definition).nodes.find((n) => n.id === nodeId);
  const known =
    (node?.type === "follow_gate" && [FOLLOW_OPEN, FOLLOW_CHECK].includes(buttonId)) ||
    (node?.type === "ask" && [ANSWER_KEEP, ANSWER_CHANGE].includes(buttonId)) ||
    (node?.type === "message" && replyButtons(node).some((b) => b.id === buttonId));
  if (!node || !known) return { status: "ignored" };

  const tap = `${nodeId}:${buttonId}`;
  const isRepeat = (r: FlowRun) =>
    r.last_tap === tap &&
    r.last_tap_at !== null &&
    Date.now() - Date.parse(r.last_tap_at) < TAP_DEBOUNCE_MS;

  // The run may still be busy sending the message this button is on.
  let current: FlowRun | null = run;
  for (let i = 0; current?.status === "running" && !isRepeat(current) && i < 8; i++) {
    await sleep(1500);
    const { data } = await admin.from("flow_runs").select("*").eq("id", run.id).maybeSingle<FlowRun>();
    current = data;
  }
  if (!current || isRepeat(current)) return { status: "duplicate" };

  const claimed = await claimRun(admin, current, {
    contact_id: contact.id,
    last_tap: tap,
    last_tap_at: new Date().toISOString(),
    completed_at: null,
    last_error: null,
  });
  if (!claimed) return { status: "duplicate" };

  const session = await openSession(admin, flow, claimed, contact);
  if ("error" in session) return { status: "failed", error: session.error };
  return guarded(session, async () => {
    await fillProfile(session);
    if (node.type === "follow_gate") return checkFollow(session, node, buttonId === FOLLOW_OPEN);
    if (node.type === "ask") return confirmAnswer(session, node, buttonId === ANSWER_KEEP);
    return advance(session, node.out[buttonId]);
  });
}

async function confirmAnswer(s: Session, node: NodeOf<"ask">, keep: boolean): Promise<FlowResult> {
  const known = knownAnswer(s.contact, node);
  if (keep && known) {
    await log(s, node, "ok", known);
    return advance(s, node.out.next);
  }
  const to = recipient(s);
  if (to) await sendText(s, to, say(s, node.data.question));
  await log(s, node, "waiting", "Wants to give another answer.");
  await saveRun(s, { status: "waiting_input", node_id: node.id, attempts: 0 });
  return { status: "waiting_input" };
}

async function checkFollow(
  s: Session,
  node: NodeOf<"follow_gate">,
  firstAsk: boolean
): Promise<FlowResult> {
  const stay = async (detail: string, status: "waiting" | "failed"): Promise<FlowResult> => {
    await log(s, node, status, detail);
    await saveRun(s, { status: "waiting_tap", node_id: node.id, attempts: s.run.attempts + 1 });
    return { status: "waiting_tap" };
  };
  const to = recipient(s);

  let follows: boolean;
  try {
    ({ follows } = await getFollowStatus(s.contact!.sender_id, s.page.pageToken));
  } catch (err) {
    // Unknown is not "following": never let someone through on a failed check.
    await handleGraphFailure(s.admin, s.run.user_id, err);
    if (to && !isBlockingFailure(err)) await sendGate(s, to, node, node.data.checkFailedText);
    return stay(`Follow check failed: ${errorText(err)}`, "failed");
  }
  if (follows) {
    await log(s, node, "ok", "Following.");
    return advance(s, node.out.next);
  }
  // After the opener this is the first they hear of following.
  if (to) await sendGate(s, to, node, firstAsk ? node.data.text : node.data.notFollowingText);
  return stay("Not following yet.", "waiting");
}

async function takeAnswer(s: Session, node: NodeOf<"ask">, text: string): Promise<FlowResult> {
  const value = readAnswer(node.data.field, text);
  if (value !== null) {
    const { field, fieldKey } = node.data;
    s.contact = await patchContact(
      s.admin,
      s.contact!,
      field === "custom"
        ? { fields: { ...s.contact!.fields, [fieldKey.trim()]: value } }
        : { [field]: value }
    );
    await log(s, node, "ok", value);
    return advance(s, node.out.next);
  }

  const attempts = s.run.attempts + 1;
  if (attempts >= MAX_INVALID_ANSWERS) {
    await log(s, node, "failed", "No valid answer.");
    return advance(s, node.out.invalid);
  }
  const to = recipient(s);
  if (to) await sendText(s, to, say(s, node.data.invalidText));
  await log(s, node, "waiting", "Not a valid answer.");
  await saveRun(s, { status: "waiting_input", node_id: node.id, attempts });
  return { status: "waiting_input" };
}

/** The `messaging_postbacks` webhook. null: the button isn't a flow's. */
export async function processFlowPostback(
  admin: SupabaseClient,
  igAccountId: string,
  event: MessagingWebhookEvent
): Promise<FlowResult | null> {
  if (!parseFlowPayload(event.postback?.payload)) return null;
  const senderId = event.sender?.id;
  if (!senderId || senderId === igAccountId) return { status: "ignored" };

  const { data: profile, error } = await admin
    .from("profiles")
    .select("id")
    .eq("ig_user_id", igAccountId)
    .maybeSingle<{ id: string }>();
  if (error) throw new Error(error.message);
  if (!profile) return { status: "ignored" };
  return handleFlowTap(admin, profile.id, event.postback?.payload, {
    senderId,
    eventId: event.postback?.mid ?? `${senderId}:${event.timestamp}:${event.postback?.payload}`,
    timestamp: event.timestamp,
  });
}

/** A tap on one of a flow's buttons. null: not a flow button. */
export async function handleFlowTap(
  admin: SupabaseClient,
  userId: string,
  payloadText: string | undefined,
  event: Inbound
): Promise<FlowResult | null> {
  const target = parseFlowPayload(payloadText);
  if (!target) return null;

  const { data: run, error } = await admin
    .from("flow_runs")
    .select("*")
    .eq("id", target.runId)
    .eq("user_id", userId)
    .maybeSingle<FlowRun>();
  if (error) throw new Error(error.message);
  if (!run) return { status: "ignored" };
  if (!(await claimEvent(admin, userId, event.eventId))) return { status: "duplicate" };

  const contact = await noteInbound(admin, userId, event.senderId, event.timestamp);
  if (run.contact_id && run.contact_id !== contact.id) return { status: "ignored" };
  return tapButton(admin, run, contact, target.nodeId, target.buttonId);
}

/**
 * Continues a conversation that is waiting for this person, with whatever they
 * sent (text, a photo, …). null: nothing was waiting for it.
 */
export async function continueFromMessage(
  admin: SupabaseClient,
  userId: string,
  event: InboundMessage
): Promise<FlowResult | null> {
  if (!(await userHasFlows(admin, userId))) return null;
  const contact = await noteInbound(admin, userId, event.senderId, event.timestamp);
  if (event.isStoryReply) return null;
  const text = event.text?.trim() ?? "";

  const { data: waiting, error } = await admin
    .from("flow_runs")
    .select("*")
    .eq("contact_id", contact.id)
    .in("status", WAITING)
    .order("updated_at", { ascending: false })
    .limit(10);
  if (error) throw new Error(error.message);

  for (const run of (waiting ?? []) as FlowRun[]) {
    const flow = await loadFlow(admin, run);
    if (!flow?.is_active) continue;
    const node = parseDefinition(flow.definition).nodes.find((n) => n.id === run.node_id);
    if (!node) continue;
    const age = Date.now() - Date.parse(run.updated_at);

    if (run.status === "waiting_tap") {
      const button = typedButton(node, text);
      if (!button) continue;
      if (!(await claimEvent(admin, userId, event.eventId))) return { status: "duplicate" };
      return tapButton(admin, run, contact, node.id, button);
    }

    if (run.status === "waiting_input") {
      if (node.type !== "ask" || !text) continue;
      // Days later "hello" is a new conversation, not a wrong answer.
      if (age > WINDOW_MS && (node.data.field === "custom" || !readAnswer(node.data.field, text))) {
        continue;
      }
      const button = typedConfirmation(run, node, contact, text);
      if (button) {
        if (!(await claimEvent(admin, userId, event.eventId))) return { status: "duplicate" };
        return tapButton(admin, run, contact, node.id, button);
      }
    } else if (age > HELD_STEP_MAX_AGE_MS) {
      continue;
    }

    if (!(await claimEvent(admin, userId, event.eventId))) return { status: "duplicate" };
    const claimed = await claimRun(admin, run);
    if (!claimed) return { status: "duplicate" };
    const session = await openSession(admin, flow, claimed, contact);
    if ("error" in session) return { status: "failed", error: session.error };
    return guarded(session, async () => {
      await fillProfile(session);
      return run.status === "waiting_input" && node.type === "ask"
        ? takeAnswer(session, node, text)
        : advance(session, node.id);
    });
  }

  return null;
}

/** Starts the flow this message triggers. null: none does. */
export async function startFromMessage(
  admin: SupabaseClient,
  userId: string,
  event: InboundMessage
): Promise<FlowResult | null> {
  const text = event.text?.trim();
  if (!text) return null;
  const { data: flows, error: flowsError } = await admin
    .from("flows")
    .select("*")
    .eq("user_id", userId)
    .eq("is_active", true)
    .eq("trigger_type", event.isStoryReply ? "story_reply" : "dm")
    .order("created_at", { ascending: true });
  if (flowsError) {
    // Never let this module take the older automations down with it.
    console.error("[flows] lookup failed", flowsError.message);
    return null;
  }

  const flow = pickFlow((flows ?? []) as FlowRow[], text);
  if (!flow) return null;
  const contact = await noteInbound(admin, userId, event.senderId, event.timestamp);
  // "Any message" would otherwise answer every line of a normal conversation.
  if (flow.match_mode === "any" && !event.isStoryReply && (await ranToday(admin, flow, contact))) {
    return null;
  }
  if (!(await claimEvent(admin, userId, event.eventId))) return { status: "duplicate" };
  return startRun(admin, flow, { senderId: event.senderId, text });
}

function typedButton(node: FlowNode, text: string): string | null {
  if (!text) return null;
  if (node.type === "follow_gate") {
    if (matchKeyword(text, [node.data.openTitle])) return FOLLOW_OPEN;
    const words = [node.data.checkTitle, ...FOLLOWED_WORDS];
    return matchKeyword(text, words) ? FOLLOW_CHECK : null;
  }
  if (node.type !== "message") return null;
  return replyButtons(node).find((b) => matchKeyword(text, [b.title], "exact"))?.id ?? null;
}

/** "Yes" or "another one", typed in answer to a saved answer. null: neither. */
function typedConfirmation(
  run: FlowRun,
  node: NodeOf<"ask">,
  contact: FlowContact,
  text: string
): string | null {
  if (node.data.ifKnown !== "confirm" || !knownAnswer(contact, node)) return null;
  // They asked for the question, so whatever comes next is the answer to it.
  if (run.last_tap === `${node.id}:${ANSWER_CHANGE}`) return null;
  // Nobody types a button's ✅ or its comma.
  const plain = (value: string) => value.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
  const said = plain(text);
  const is = (title: string, words: string[]) =>
    matchKeyword(said, [plain(title), ...words], "exact") !== null;
  if (is(node.data.confirmTitle, YES_WORDS)) return ANSWER_KEEP;
  return is(node.data.changeTitle, NO_WORDS) ? ANSWER_CHANGE : null;
}

/** Specific keywords beat "any message", whichever flow is older. */
function pickFlow(flows: FlowRow[], text: string): FlowRow | null {
  const matches = flows.filter((f) => matchKeyword(text, f.keywords, f.match_mode));
  return matches.find((f) => f.match_mode !== "any") ?? matches[0] ?? null;
}

async function ranToday(admin: SupabaseClient, flow: FlowRow, contact: FlowContact): Promise<boolean> {
  const { data } = await admin
    .from("flow_runs")
    .select("id")
    .eq("flow_id", flow.id)
    .eq("contact_id", contact.id)
    .gte("created_at", new Date(Date.now() - WINDOW_MS).toISOString())
    .limit(1);
  return (data ?? []).length > 0;
}

/** The flow a comment starts: one made for this reel, and one made for any reel. */
export async function findCommentFlows(
  admin: SupabaseClient,
  userId: string,
  mediaId: string,
  text: string | undefined
): Promise<{ forReel: FlowRow | null; forAnyReel: FlowRow | null }> {
  const { data, error } = await admin
    .from("flows")
    .select("*")
    .eq("user_id", userId)
    .eq("is_active", true)
    .eq("trigger_type", "comment")
    .order("created_at", { ascending: true });
  if (error) {
    console.error("[flows] lookup failed", error.message);
    return { forReel: null, forAnyReel: null };
  }
  const flows = (data ?? []) as FlowRow[];
  return {
    forReel: pickFlow(flows.filter((f) => f.ig_media_id === mediaId), text ?? ""),
    forAnyReel: pickFlow(flows.filter((f) => !f.ig_media_id), text ?? ""),
  };
}

/** Continues runs whose wait is over, and closes runs that died half way. */
export async function resumeDueRuns(
  admin: SupabaseClient,
  budgetMs = 40_000
): Promise<{ resumed: number; closed: number }> {
  const startedAt = Date.now();
  const now = new Date(startedAt).toISOString();

  // Never resend after a crash: we can't tell whether the last message went out.
  const { data: stale } = await admin
    .from("flow_runs")
    .select("*")
    .eq("status", "running")
    .lt("updated_at", new Date(startedAt - STALE_RUN_MS).toISOString())
    .limit(50);
  let closed = 0;
  for (const run of (stale ?? []) as FlowRun[]) {
    const { data } = await admin
      .from("flow_runs")
      .update({
        status: "failed",
        version: run.version + 1,
        last_error: "Interrupted before the step finished.",
        completed_at: now,
        updated_at: now,
      })
      .eq("id", run.id)
      .eq("version", run.version)
      .select("id");
    closed += (data ?? []).length;
  }

  const { data: due, error } = await admin
    .from("flow_runs")
    .select("*")
    .eq("status", "waiting_delay")
    .lt("resume_at", now)
    .order("resume_at", { ascending: true })
    .limit(50);
  if (error) throw new Error(error.message);

  let resumed = 0;
  for (const run of (due ?? []) as FlowRun[]) {
    if (Date.now() - startedAt > budgetMs) break; // the rest wait for the next minute
    try {
      const claimed = await claimRun(admin, run, { resume_at: null });
      if (!claimed) continue;
      const flow = await loadFlow(admin, claimed);
      const { data: contact } = claimed.contact_id
        ? await admin
            .from("flow_contacts")
            .select("*")
            .eq("id", claimed.contact_id)
            .maybeSingle<FlowContact>()
        : { data: null };
      if (!flow?.is_active) {
        await admin
          .from("flow_runs")
          .update({ status: "cancelled", updated_at: new Date().toISOString() })
          .eq("id", claimed.id)
          .eq("version", claimed.version);
        continue;
      }
      const session = await openSession(admin, flow, claimed, contact);
      if ("error" in session) continue;
      await guarded(session, () => advance(session, claimed.node_id));
      resumed++;
    } catch (err) {
      console.error("[flows] could not resume a run", run.id, errorText(err));
    }
  }
  return { resumed, closed };
}
