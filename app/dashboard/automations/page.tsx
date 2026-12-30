import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { AutoReplyHome } from "@/components/automations/AutoReplyHome";
import { DmDiagnostics } from "@/components/automations/DmDiagnostics";
import { sortReplies, type FlowSummary } from "@/components/automations/reply-items";
import { ReplyLanguageProvider } from "@/components/automations/ReplyLanguage";
import { buildActivity, type FlowRunSummary } from "@/lib/auto-reply/activity";
import { REPLY_LOCALE_COOKIE, resolveReplyLocale } from "@/lib/auto-reply/reply-locale";
import type {
  AutomationEvent,
  DmAutomation,
  DmAutomationEvent,
  ReelAutomation,
  YouTubeAutomation,
  YouTubeAutomationEvent,
} from "@/lib/auto-reply/types";
import type { FlowContact, FlowFile, FlowRow } from "@/lib/flows/types";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { readMyInsightsCache } from "@/lib/instagram/my-insights";
import { PREFS_COOKIE, parsePrefs } from "@/lib/prefs";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { resubscribeWebhooks } from "./actions";

const EVENT_LOG_LIMIT = 50;
const CONTACTS_SHOWN = 200;

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm text-warning">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <p>{children}</p>
    </div>
  );
}

export default async function AutomationsPage() {
  const supabase = await createClient();
  const cookieStore = await cookies();
  const { locale } = parsePrefs(cookieStore.get(PREFS_COOKIE)?.value);
  const dict = getDictionary(locale).automations;

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const [
    { data: profile },
    { data: automationRows, error },
    { data: eventRows },
    { data: dmAutomationRows },
    { data: dmEventRows },
    { data: ytConnection },
    { data: ytAutomationRows },
    { data: ytEventRows },
    { data: flowRows, error: flowsError },
    { data: runRows },
    { data: contactRows },
    { data: fileRows },
    reelCache,
  ] = await Promise.all([
    supabase
      .from("profiles")
      .select("ig_user_id, ig_token_status, webhook_subscribed_at")
      .eq("id", user.id)
      .maybeSingle(),
    supabase
      .from("reel_automations")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("automation_events")
      .select(
        "id, automation_id, comment_id, ig_media_id, comment_text, commenter_id, commenter_username, matched_keyword, public_reply_text, public_reply_status, public_reply_error, dm_status, dm_error, created_at, processed_at"
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(EVENT_LOG_LIMIT),
    supabase
      .from("dm_automations")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("dm_automation_events")
      .select(
        "id, automation_id, message_id, sender_id, sender_username, message_text, matched_keyword, reply_status, reply_error, created_at, processed_at"
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(EVENT_LOG_LIMIT),
    supabase
      .from("social_connections")
      .select("id, token_status, scopes")
      .eq("user_id", user.id)
      .eq("platform", "youtube")
      .eq("is_active", true)
      .maybeSingle(),
    supabase
      .from("youtube_automations")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("youtube_automation_events")
      .select(
        "id, automation_id, comment_id, video_id, comment_text, commenter_name, matched_keyword, reply_status, reply_error, created_at, processed_at"
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(EVENT_LOG_LIMIT),
    supabase
      .from("flows")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("flow_runs")
      .select(
        "id, flow_id, status, trigger_text, last_error, created_at, flow:flows(name), contact:flow_contacts(username, name)"
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(EVENT_LOG_LIMIT),
    supabase
      .from("flow_contacts")
      .select("*")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false })
      .limit(CONTACTS_SHOWN + 1),
    supabase
      .from("flow_files")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    readMyInsightsCache(createAdminClient(), user.id).catch(() => null),
  ]);

  if (error || flowsError) {
    throw new Error((error ?? flowsError)?.message);
  }

  // Instagram's cover links expire, so the one saved with an automation breaks
  // after a while. The reel cache is refreshed regularly and has a newer one.
  const covers = new Map(
    (reelCache?.payload.media ?? []).map((reel) => [reel.id, reel.thumbnail_url ?? null])
  );
  const cover = (row: { ig_media_id: string | null; media_thumbnail_url: string | null }) =>
    covers.get(row.ig_media_id ?? "") ?? row.media_thumbnail_url;

  const runCount = async (flowId: string, completedOnly: boolean) => {
    const query = supabase
      .from("flow_runs")
      .select("id", { count: "exact", head: true })
      .eq("flow_id", flowId);
    const { count } = await (completedOnly ? query.eq("status", "completed") : query);
    return count ?? 0;
  };
  const flows = await Promise.all(
    ((flowRows ?? []) as FlowRow[]).map(async (row): Promise<FlowSummary> => {
      const [started, completed] = await Promise.all([runCount(row.id, false), runCount(row.id, true)]);
      return {
        ...row,
        media_thumbnail_url: cover(row),
        started,
        completed,
      };
    })
  );

  const replies = sortReplies([
    ...((automationRows ?? []) as ReelAutomation[]).map((row) => ({
      kind: "comment" as const,
      row: { ...row, media_thumbnail_url: cover(row) },
    })),
    ...((dmAutomationRows ?? []) as DmAutomation[]).map((row) => ({ kind: "dm" as const, row })),
    ...((ytAutomationRows ?? []) as YouTubeAutomation[]).map((row) => ({ kind: "youtube" as const, row })),
    ...flows.map((row) => ({ kind: "flow" as const, row })),
  ]);
  const activity = buildActivity({
    comments: (eventRows ?? []) as AutomationEvent[],
    dms: (dmEventRows ?? []) as DmAutomationEvent[],
    youtube: (ytEventRows ?? []) as YouTubeAutomationEvent[],
    runs: (runRows ?? []) as unknown as FlowRunSummary[],
  });

  const connected = Boolean(profile?.ig_user_id) && profile?.ig_token_status !== "invalid";
  const needsReconnect = connected && !profile?.webhook_subscribed_at;
  const ytConnected = Boolean(ytConnection) && ytConnection?.token_status !== "invalid";
  // Comment replies need the youtube.force-ssl scope; channels connected before
  // this feature only granted the upload/readonly scopes and must reconnect.
  const ytNeedsReconnect =
    ytConnected && !(ytConnection?.scopes ?? "").includes("youtube.force-ssl");

  const igBanner = !connected ? (
    <Notice>
      {dict.banners.igConnectBefore}
      <Link href="/dashboard/connections" className="font-medium underline">
        {dict.banners.connectionsLink}
      </Link>
      {dict.banners.igConnectAfter}
    </Notice>
  ) : needsReconnect ? (
    <Notice>
      {dict.banners.igReconnectBefore}
      <Link href="/dashboard/connections" className="font-medium underline">
        {dict.banners.connectionsLink}
      </Link>
      {dict.banners.igReconnectMiddle}
      <span className="font-medium">{dict.banners.reconnect}</span>
      {dict.banners.igReconnectAfter}
    </Notice>
  ) : null;

  const ytBanner = !ytConnected ? (
    <Notice>
      {dict.banners.ytConnectBefore}
      <Link href="/dashboard/connections" className="font-medium underline">
        {dict.banners.connectionsLink}
      </Link>
      {dict.banners.ytConnectAfter}
    </Notice>
  ) : ytNeedsReconnect ? (
    <Notice>
      {dict.banners.ytReconnectBefore}
      <Link href="/dashboard/connections" className="font-medium underline">
        {dict.banners.connectionsLink}
      </Link>
      {dict.banners.ytReconnectMiddle}
      <span className="font-medium">{dict.banners.reconnect}</span>
      {dict.banners.ytReconnectAfter}
    </Notice>
  ) : null;

  return (
    <ReplyLanguageProvider
      initial={resolveReplyLocale(cookieStore.get(REPLY_LOCALE_COOKIE)?.value, locale)}
    >
      <AutoReplyHome
        replies={replies}
        activity={activity}
        contacts={((contactRows ?? []) as FlowContact[]).slice(0, CONTACTS_SHOWN)}
        contactsLimited={(contactRows ?? []).length > CONTACTS_SHOWN}
        files={(fileRows ?? []) as FlowFile[]}
        notices={
          <>
            {igBanner}
            {ytAutomationRows?.length ? ytBanner : null}
          </>
        }
        youtubeNotice={ytBanner}
        diagnostics={
          connected ? (
            <DmDiagnostics
              subscribedAt={profile?.webhook_subscribed_at ?? null}
              resubscribeAction={resubscribeWebhooks}
            />
          ) : null
        }
      />
    </ReplyLanguageProvider>
  );
}
