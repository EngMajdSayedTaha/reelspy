import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readMyInsightsCache } from "@/lib/instagram/my-insights";

/** The connected account's profile page, or "" when its handle isn't cached. */
export async function instagramProfileUrl(admin: SupabaseClient, userId: string): Promise<string> {
  const cached = await readMyInsightsCache(admin, userId).catch(() => null);
  const username = cached?.payload.profile.username;
  return username ? `https://www.instagram.com/${username}` : "";
}
