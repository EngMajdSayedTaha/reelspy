import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { reelUseOf } from "@/components/automations/reply-items";
import { ReplyLanguageProvider } from "@/components/automations/ReplyLanguage";
import { FlowBuilder } from "@/components/flows/FlowBuilder";
import { RunLog, type RunWithDetails } from "@/components/flows/RunLog";
import { REPLY_LOCALE_COOKIE, resolveReplyLocale } from "@/lib/auto-reply/reply-locale";
import { instagramProfileUrl } from "@/lib/flows/queries";
import type { FlowFile, FlowRow, FlowRunEvent } from "@/lib/flows/types";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { PREFS_COOKIE, parsePrefs } from "@/lib/prefs";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const RUNS_SHOWN = 30;

export default async function FlowPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const supabase = await createClient();
  const cookieStore = await cookies();
  const { locale } = parsePrefs(cookieStore.get(PREFS_COOKIE)?.value);
  const fullDict = getDictionary(locale);
  const dict = fullDict.flows;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [{ data: flow, error }, { data: files }, { data: runRows }, { data: otherFlows }, { data: quickReplies }, profileUrl] = await Promise.all([
    supabase.from("flows").select("*").eq("id", id).eq("user_id", user.id).maybeSingle<FlowRow>(),
    supabase
      .from("flow_files")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("flow_runs")
      .select("id, status, trigger_text, last_error, created_at, contact:flow_contacts(username, name, email)")
      .eq("flow_id", id)
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(RUNS_SHOWN),
    supabase
      .from("flows")
      .select("name, ig_media_id")
      .eq("user_id", user.id)
      .neq("id", id)
      .not("ig_media_id", "is", null),
    supabase.from("reel_automations").select("ig_media_id").eq("user_id", user.id),
    instagramProfileUrl(createAdminClient(), user.id),
  ]);
  if (error) throw new Error(error.message);
  if (!flow) notFound();

  const runs = (runRows ?? []) as unknown as Omit<RunWithDetails, "events">[];
  const { data: eventRows } = runs.length
    ? await supabase
        .from("flow_run_events")
        .select("*")
        .in("run_id", runs.map((run) => run.id))
        .order("created_at", { ascending: false })
        .limit(1000)
    : { data: [] };
  // Newest first above, so a very busy log loses its oldest steps, not its latest.
  const events = ((eventRows ?? []) as FlowRunEvent[]).reverse();

  return (
    <div className="space-y-6">
      <h1 className="sr-only">{flow.name}</h1>
      <ReplyLanguageProvider
        initial={resolveReplyLocale(cookieStore.get(REPLY_LOCALE_COOKIE)?.value, locale)}
      >
        <FlowBuilder
          key={flow.id}
          flow={flow}
          initialFiles={(files ?? []) as FlowFile[]}
          profileUrl={profileUrl}
          reelUse={reelUseOf(otherFlows ?? [], quickReplies ?? [], fullDict)}
        />
      </ReplyLanguageProvider>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{dict.builder.log}</h2>
        <RunLog
          runs={runs.map((run) => ({ ...run, events: events.filter((e) => e.run_id === run.id) }))}
          dict={dict}
          locale={locale}
        />
      </section>
    </div>
  );
}
