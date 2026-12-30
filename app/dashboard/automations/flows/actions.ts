"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import type { ReelAutomation } from "@/lib/auto-reply/types";
import { cleanReplies } from "@/lib/auto-reply/public-replies";
import { REPLY_LOCALE_COOKIE, resolveReplyLocale } from "@/lib/auto-reply/reply-locale";
import { isAdminUser } from "@/lib/billing/admin";
import { limitOf, withinLimitOf } from "@/lib/billing/entitlements";
import { resolveUserEntitlements } from "@/lib/billing/resolve";
import { definitionSchema, mediaSchema, parseDefinition, triggerSchema, type FlowMedia } from "@/lib/flows/definition";
import { instagramProfileUrl } from "@/lib/flows/queries";
import { TEMPLATE_IDS, buildTemplate, fromAutomation } from "@/lib/flows/templates";
import {
  FLOW_FILES_BUCKET,
  MAX_FLOW_FILE_BYTES,
  mediaToRow,
  triggerFromRow,
  triggerToRow,
  type FlowFile,
  type FlowRow,
} from "@/lib/flows/types";
import { hasErrors, validateFlow, type FlowIssue } from "@/lib/flows/validate";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { fallbackPlanName } from "@/lib/i18n/plan-copy";
import { PREFS_COOKIE, parsePrefs } from "@/lib/prefs";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

// flows, flow_files and flow_contacts are read-only to signed-in users (RLS), so
// everything here writes with the service role and MUST filter by the caller's
// own user id.

const MAX_FILES = 50;
// Flows, contacts and files are all listed on the Auto-Reply page.
const PATH = "/dashboard/automations";

type Failure = { error: string };

async function context() {
  const cookieStore = await cookies();
  const { locale } = parsePrefs(cookieStore.get(PREFS_COOKIE)?.value);
  const replyLocale = resolveReplyLocale(cookieStore.get(REPLY_LOCALE_COOKIE)?.value, locale);
  const fullDict = getDictionary(locale);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return {
    user,
    supabase,
    admin: createAdminClient(),
    fullDict,
    dict: fullDict.flows,
    /** What followers will read, in the language chosen for replies. */
    replyTexts: getDictionary(replyLocale).flows.defaults,
  };
}

type Context = Awaited<ReturnType<typeof context>>;

/** The plan's automation limit applies to flows too. null: there is room. */
async function planProblem(ctx: Context, userId: string): Promise<string | null> {
  const [{ tier, entitlements }, { count }, isAdmin] = await Promise.all([
    resolveUserEntitlements(ctx.supabase, userId),
    ctx.admin.from("flows").select("id", { count: "exact", head: true }).eq("user_id", userId),
    isAdminUser(ctx.supabase, userId),
  ]);
  if (isAdmin || withinLimitOf(entitlements, "automations", count ?? 0)) return null;
  const cap = limitOf(entitlements, "automations");
  const plan = fallbackPlanName(ctx.fullDict, tier);
  return cap === 0
    ? ctx.dict.errors.planCapZero(plan)
    : ctx.dict.errors.planCapReached(cap, plan);
}

async function fileSizes(ctx: Context, userId: string): Promise<Map<string, number>> {
  const { data } = await ctx.admin.from("flow_files").select("id, size_bytes").eq("user_id", userId);
  return new Map((data ?? []).map((f: Pick<FlowFile, "id" | "size_bytes">) => [f.id, f.size_bytes]));
}

async function insertFlow(
  ctx: Context,
  userId: string,
  row: Record<string, unknown>
): Promise<{ id: string } | Failure> {
  const problem = await planProblem(ctx, userId);
  if (problem) return { error: problem };
  const { data, error } = await ctx.admin
    .from("flows")
    .insert({ ...row, user_id: userId, is_active: false })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) {
    console.error("[flows] create failed", error?.message);
    return { error: ctx.dict.errors.failed };
  }
  revalidatePath(PATH);
  return data;
}

async function ownFlow(ctx: Context, userId: string, id: unknown): Promise<FlowRow | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const { data } = await ctx.admin
    .from("flows")
    .select("*")
    .eq("id", id as string)
    .eq("user_id", userId)
    .maybeSingle<FlowRow>();
  return data;
}

export async function createFlow(
  template: string,
  reel: FlowMedia
): Promise<{ id: string } | Failure> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  const id = z.enum(TEMPLATE_IDS).safeParse(template);
  const media = mediaSchema.safeParse(reel);
  if (!id.success || !media.success) return { error: ctx.dict.errors.invalid };
  const profileUrl = await instagramProfileUrl(ctx.admin, ctx.user.id);
  return insertFlow(ctx, ctx.user.id, {
    name: ctx.dict.templates[id.data].name,
    ...mediaToRow(media.data),
    definition: buildTemplate(id.data, ctx.replyTexts, profileUrl),
  });
}

export async function convertAutomation(automationId: string): Promise<{ id: string } | Failure> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  if (!z.uuid().safeParse(automationId).success) return { error: ctx.dict.errors.invalid };
  const { data: automation } = await ctx.supabase
    .from("reel_automations")
    .select("*")
    .eq("id", automationId)
    .eq("user_id", ctx.user.id)
    .maybeSingle<ReelAutomation>();
  if (!automation) return { error: ctx.dict.errors.notFound };
  const profileUrl = await instagramProfileUrl(ctx.admin, ctx.user.id);
  const { trigger, definition } = fromAutomation(automation, ctx.replyTexts, profileUrl);
  return insertFlow(ctx, ctx.user.id, {
    name: (automation.media_caption?.split("\n")[0].trim() || automation.keywords[0] || ctx.dict.title).slice(0, 80),
    ...triggerToRow(trigger),
    definition,
  });
}

/** `reel` puts the copy of a comment flow on another reel. */
export async function duplicateFlow(
  flowId: string,
  reel?: FlowMedia
): Promise<{ id: string } | Failure> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  const flow = await ownFlow(ctx, ctx.user.id, flowId);
  if (!flow) return { error: ctx.dict.errors.notFound };
  const media = mediaSchema.optional().safeParse(reel);
  if (!media.success) return { error: ctx.dict.errors.invalid };
  const trigger = { ...triggerFromRow(flow), ...media.data };
  return insertFlow(ctx, ctx.user.id, {
    // On another reel, the reel already tells the two apart.
    name:
      trigger.mediaId !== flow.ig_media_id
        ? flow.name
        : `${flow.name} (${ctx.dict.list.copySuffix})`.slice(0, 120),
    ...triggerToRow(trigger),
    definition: flow.definition,
  });
}

const saveSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(120),
  trigger: triggerSchema,
  definition: definitionSchema,
});

/** Drafts may be incomplete; a flow that is on may not be saved broken. */
export async function saveFlow(input: unknown): Promise<{ ok: true } | (Failure & { issues?: FlowIssue[] })> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { error: ctx.dict.errors.invalid };
  const { id, name, definition } = parsed.data;
  const trigger = {
    ...parsed.data.trigger,
    publicReplies: cleanReplies(parsed.data.trigger.publicReplies),
  };

  const flow = await ownFlow(ctx, ctx.user.id, id);
  if (!flow) return { error: ctx.dict.errors.notFound };
  if (flow.is_active) {
    const issues = validateFlow(definition, trigger, await fileSizes(ctx, ctx.user.id));
    if (hasErrors(issues)) return { error: ctx.dict.errors.hasErrors, issues };
  }

  const { error } = await ctx.admin
    .from("flows")
    .update({ name, ...triggerToRow(trigger), definition, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", ctx.user.id);
  if (error) {
    console.error("[flows] save failed", error.message);
    return { error: ctx.dict.errors.failed };
  }
  revalidatePath(PATH);
  return { ok: true };
}

export async function setFlowActive(
  flowId: string,
  active: boolean
): Promise<{ ok: true } | (Failure & { issues?: FlowIssue[] })> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  const flow = await ownFlow(ctx, ctx.user.id, flowId);
  if (!flow) return { error: ctx.dict.errors.notFound };
  if (active) {
    const issues = validateFlow(
      parseDefinition(flow.definition),
      triggerFromRow(flow),
      await fileSizes(ctx, ctx.user.id)
    );
    if (hasErrors(issues)) return { error: ctx.dict.errors.hasErrors, issues };
  }
  const { error } = await ctx.admin
    .from("flows")
    .update({ is_active: active === true, updated_at: new Date().toISOString() })
    .eq("id", flow.id)
    .eq("user_id", ctx.user.id);
  if (error) return { error: ctx.dict.errors.failed };
  revalidatePath(PATH);
  return { ok: true };
}

export async function deleteFlow(flowId: string): Promise<{ ok: true } | Failure> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  const flow = await ownFlow(ctx, ctx.user.id, flowId);
  if (!flow) return { error: ctx.dict.errors.notFound };
  const { error } = await ctx.admin
    .from("flows")
    .delete()
    .eq("id", flow.id)
    .eq("user_id", ctx.user.id);
  if (error) return { error: ctx.dict.errors.failed };
  revalidatePath(PATH);
  return { ok: true };
}

/**
 * Registers a file the browser just uploaded to its own folder. Size and type
 * are read back from storage rather than taken from the browser.
 */
export async function registerFlowFile(
  path: string,
  name: string
): Promise<{ file: FlowFile } | Failure> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  const objectName = typeof path === "string" ? path.split("/") : [];
  if (objectName.length !== 2 || objectName[0] !== ctx.user.id || !objectName[1]) {
    return { error: ctx.dict.errors.invalid };
  }
  const bucket = ctx.admin.storage.from(FLOW_FILES_BUCKET);
  const reject = async (message: string): Promise<Failure> => {
    await bucket.remove([path]).catch(() => {});
    return { error: message };
  };

  const [{ data: info }, { count }] = await Promise.all([
    bucket.info(path),
    ctx.admin
      .from("flow_files")
      .select("id", { count: "exact", head: true })
      .eq("user_id", ctx.user.id),
  ]);
  if (!info) return { error: ctx.dict.errors.uploadFailed };
  if ((count ?? 0) >= MAX_FILES) return reject(ctx.dict.errors.tooManyFiles(MAX_FILES));
  const size = Number(info.size ?? 0);
  if (size <= 0) return reject(ctx.dict.errors.uploadFailed);
  if (size > MAX_FLOW_FILE_BYTES) return reject(ctx.dict.errors.fileTooBig);

  // Ends up in download headers and email attachments.
  const cleanName =
    String(name).replace(/[\p{Cc}\\/:*?"<>|]/gu, " ").replace(/\s+/g, " ").trim().slice(-120) || "file";
  const { data: file, error } = await ctx.admin
    .from("flow_files")
    .insert({
      user_id: ctx.user.id,
      name: cleanName,
      path,
      mime_type: info.contentType || "application/octet-stream",
      size_bytes: size,
    })
    .select("*")
    .single<FlowFile>();
  if (error || !file) {
    console.error("[flows] file could not be registered", error?.message);
    return reject(ctx.dict.errors.uploadFailed);
  }
  revalidatePath(PATH);
  return { file };
}

export async function deleteFlowFile(fileId: string): Promise<{ ok: true } | Failure> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  if (!z.uuid().safeParse(fileId).success) return { error: ctx.dict.errors.invalid };
  const [{ data: file }, { data: flows }] = await Promise.all([
    ctx.admin
      .from("flow_files")
      .select("*")
      .eq("id", fileId)
      .eq("user_id", ctx.user.id)
      .maybeSingle<FlowFile>(),
    ctx.admin.from("flows").select("name, definition").eq("user_id", ctx.user.id),
  ]);
  if (!file) return { error: ctx.dict.errors.failed };
  const user = ((flows ?? []) as Pick<FlowRow, "name" | "definition">[]).find((flow) =>
    parseDefinition(flow.definition).nodes.some(
      (node) =>
        (node.type === "send_file" && node.data.fileId === fileId) ||
        (node.type === "send_email" && node.data.fileIds.includes(fileId))
    )
  );
  if (user) return { error: ctx.dict.errors.fileInUse(user.name) };

  const { error: storageError } = await ctx.admin.storage.from(FLOW_FILES_BUCKET).remove([file.path]);
  if (storageError) return { error: ctx.dict.errors.failed };
  await ctx.admin.from("flow_files").delete().eq("id", file.id).eq("user_id", ctx.user.id);
  revalidatePath(PATH);
  return { ok: true };
}

export async function deleteContact(contactId: string): Promise<{ ok: true } | Failure> {
  const ctx = await context();
  if (!ctx.user) return { error: ctx.dict.errors.unauthorized };
  if (!z.uuid().safeParse(contactId).success) return { error: ctx.dict.errors.invalid };
  const { error } = await ctx.admin
    .from("flow_contacts")
    .delete()
    .eq("id", contactId)
    .eq("user_id", ctx.user.id);
  if (error) return { error: ctx.dict.errors.failed };
  revalidatePath(PATH);
  return { ok: true };
}
