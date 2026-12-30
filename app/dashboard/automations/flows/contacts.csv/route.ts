import { NextResponse } from "next/server";
import { contactsCsv } from "@/lib/flows/csv";
import type { FlowContact } from "@/lib/flows/types";
import { createClient } from "@/lib/supabase/server";

const PAGE = 1000; // PostgREST's row cap

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const contacts: FlowContact[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("flow_contacts")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return NextResponse.json({ error: "Failed" }, { status: 500 });
    contacts.push(...((data ?? []) as FlowContact[]));
    if ((data ?? []).length < PAGE) break;
  }

  return new Response(contactsCsv(contacts), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="contacts.csv"',
      "Cache-Control": "no-store",
    },
  });
}
