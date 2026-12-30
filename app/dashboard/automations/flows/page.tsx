import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FlowsHome, type FlowListItem } from "@/components/flows/FlowsHome";
import { parseDefinition } from "@/lib/flows/definition";
import type { FlowContact, FlowFile, FlowRow } from "@/lib/flows/types";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { intlLocale } from "@/lib/i18n/intl";
import { PREFS_COOKIE, parsePrefs } from "@/lib/prefs";
import { createClient } from "@/lib/supabase/server";

const CONTACTS_SHOWN = 200;

export default async function FlowsPage() {
  const supabase = await createClient();
  const { locale } = parsePrefs((await cookies()).get(PREFS_COOKIE)?.value);
  const dict = getDictionary(locale).flows;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [{ data: flowRows, error }, { data: contactRows }, { data: fileRows }, { data: automationRows }] =
    await Promise.all([
      supabase
        .from("flows")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false }),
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
      supabase
        .from("reel_automations")
        .select("id, ig_media_id, media_caption, keywords")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false }),
    ]);
  if (error) throw new Error(error.message);

  const rows = (flowRows ?? []) as FlowRow[];
  const runCount = async (flowId: string, completedOnly: boolean) => {
    const query = supabase
      .from("flow_runs")
      .select("id", { count: "exact", head: true })
      .eq("flow_id", flowId);
    const { count } = await (completedOnly ? query.eq("status", "completed") : query);
    return count ?? 0;
  };
  const flows: FlowListItem[] = await Promise.all(
    rows.map(async (row) => {
      const [started, completed] = await Promise.all([runCount(row.id, false), runCount(row.id, true)]);
      return {
        id: row.id,
        name: row.name,
        is_active: row.is_active,
        trigger_type: row.trigger_type,
        ig_media_id: row.ig_media_id,
        media_caption: row.media_caption,
        keywords: row.keywords,
        match_mode: row.match_mode,
        steps: parseDefinition(row.definition).nodes.length,
        started,
        completed,
      };
    })
  );

  const date = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeStyle: "short" });
  const contacts = ((contactRows ?? []) as FlowContact[]).slice(0, CONTACTS_SHOWN).map((contact) => ({
    ...contact,
    lastSeen: contact.last_inbound_at ? date.format(new Date(contact.last_inbound_at)) : "—",
  }));
  const covered = new Set(rows.map((row) => row.ig_media_id));

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <Link href="/dashboard/automations" className="text-sm text-muted-foreground hover:underline">
          {dict.back}
        </Link>
        <h1 className="text-2xl font-semibold text-foreground sm:text-3xl">{dict.title}</h1>
        <p className="text-sm text-muted-foreground">{dict.subtitle}</p>
      </div>
      <FlowsHome
        flows={flows}
        contacts={contacts}
        contactsLimited={(contactRows ?? []).length > CONTACTS_SHOWN}
        files={(fileRows ?? []) as FlowFile[]}
        automations={(automationRows ?? [])
          .filter((a) => !covered.has(a.ig_media_id))
          .map((a) => ({
            id: a.id as string,
            label:
              (a.media_caption as string | null)?.replace(/\s+/g, " ").trim().slice(0, 100) ||
              (a.keywords as string[]).join("، ") ||
              dict.trigger.noCaption,
          }))}
      />
    </div>
  );
}
