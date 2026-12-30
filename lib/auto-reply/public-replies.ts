// The set of public replies an automation picks from, and how one is picked.
// Side-effect free, so the picking rules are unit-testable.

export const MAX_PUBLIC_REPLIES = 20;
export const MAX_PUBLIC_REPLY_LENGTH = 280;

/** How many recent events to look back over; covers the largest avoid window. */
export const RECENT_REPLIES_LOOKBACK = MAX_PUBLIC_REPLIES;

/** Trimmed, non-empty, distinct replies, in the order they were written. */
export function cleanReplies(replies: string[]): string[] {
  return Array.from(new Set(replies.map((r) => r.trim()).filter(Boolean)));
}

/**
 * Picks a random reply, skipping the ones used most recently.
 *
 * Plain random repeats itself often enough to look like a bot on a busy reel,
 * and Instagram treats identical comments as spam. So the most recently used
 * half of the set sits out: with 2 replies they alternate, with 10 the last 5
 * are excluded and the pick is random among the rest.
 *
 * @param recent replies already sent on this reel, newest first
 */
export function pickPublicReply(
  replies: string[],
  recent: Array<string | null | undefined>,
  fallback: string
): string {
  const usable = cleanReplies(replies);
  if (usable.length === 0) return fallback;

  // Replies the owner has since edited or removed must not use up the window.
  const recentUsable = cleanReplies(recent.map((r) => r ?? "")).filter((r) => usable.includes(r));
  const sittingOut = new Set(recentUsable.slice(0, Math.floor(usable.length / 2)));
  const candidates = usable.filter((r) => !sittingOut.has(r));
  return candidates[Math.floor(Math.random() * candidates.length)];
}
