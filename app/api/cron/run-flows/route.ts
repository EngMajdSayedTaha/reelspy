import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cronAuthorized } from "@/lib/utils/cron";
import { resumeDueRuns } from "@/lib/flows/engine";

// Continues flows whose "wait" step is over. Called by pg_cron, every minute but
// only when a run is due (migration flow_scheduler), with a token kept in the
// database's vault. CRON_SECRET works too, for running it by hand.
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const admin = createAdminClient();
  if (!cronAuthorized(request)) {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { data: valid } = await admin.rpc("verify_flow_worker_token", { p_token: token });
    if (valid !== true) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    return NextResponse.json(await resumeDueRuns(admin));
  } catch (error) {
    console.error("[flows] resume failed", error);
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}
