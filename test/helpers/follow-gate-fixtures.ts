import { vi } from "vitest";
import { memoryDb, type MemoryDb } from "./memory-table";

// Shared world for the follow-gate tests: one connected account, one gated reel
// automation, and a fake Graph API behind global fetch (no live Meta calls).

export const USER_ID = "user-1";
export const IG_ACCOUNT = "ig-business";
export const VIEWER = "igsid-viewer";
export const AUTOMATION_ID = "11111111-2222-4333-8444-555555555555";
export const PAYLOAD = `follow_gate:${AUTOMATION_ID}`;
export const LINK = "https://example.com/agent";

export function gateDb(automation: Record<string, unknown> = {}): MemoryDb {
  return memoryDb(
    {
      profiles: [
        {
          id: USER_ID,
          ig_user_id: IG_ACCOUNT,
          ig_access_token: "user-token",
          fb_page_id: "page-1",
          fb_page_access_token: "page-token",
        },
      ],
      reel_automations: [
        {
          id: AUTOMATION_ID,
          user_id: USER_ID,
          ig_media_id: "media-1",
          keywords: ["وكيل"],
          match_mode: "contains",
          public_reply_templates: ["شيك الخاص"],
          dm_message: "تفضل الرابط",
          dm_link: LINK,
          follow_gate: true,
          is_active: true,
          ...automation,
        },
      ],
    },
    {
      automation_events: { unique: [["comment_id"]] },
      dm_automation_events: { unique: [["message_id"]], defaults: { reply_status: "pending" } },
      follow_gate_flows: {
        unique: [["automation_id", "sender_id"]],
        defaults: { status: "awaiting_follow", attempts: 0 },
      },
    }
  );
}

type Reply = { status?: number; json: unknown };
type Message = {
  recipient: Record<string, string>;
  message: {
    text?: string;
    attachment?: { payload: { text: string; buttons: Array<Record<string, string>> } };
  };
};

export function graphError(status: number, code: number, message: string): Reply {
  return { status, json: { error: { message, code, fbtrace_id: "trace-secret" } } };
}

export type FakeGraph = {
  /** Every POST /{page}/messages body, in order. */
  messages: Message[];
  publicReplies: string[];
  followChecks: URL[];
  follows: boolean;
  /** Override a messages call; return undefined to accept it. */
  onMessage?: (body: Message) => Reply | Error | undefined | Promise<undefined>;
  onFollowCheck?: () => Reply;
  /** Messages whose content includes the link. */
  linksSent: () => Message[];
};

export function fakeGraph(): FakeGraph {
  const graph: FakeGraph = {
    messages: [],
    publicReplies: [],
    followChecks: [],
    follows: false,
    linksSent: () => graph.messages.filter((m) => JSON.stringify(m).includes(LINK)),
  };

  const respond = ({ status = 200, json }: Reply) =>
    new Response(JSON.stringify(json), { status });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (url.pathname.endsWith("/replies")) {
          graph.publicReplies.push(body.message);
          return respond({ json: { id: "reply-1" } });
        }
        if (url.pathname.endsWith("/page-1/messages")) {
          graph.messages.push(body);
          const override = await graph.onMessage?.(body);
          if (override instanceof Error) throw override;
          return respond(override ?? { json: { recipient_id: VIEWER, message_id: "m-out" } });
        }
      } else if (url.pathname.endsWith(`/${VIEWER}`)) {
        if (!url.searchParams.get("fields")?.includes("is_user_follow_business")) {
          return respond({ json: { username: "viewer" } });
        }
        graph.followChecks.push(url);
        return respond(
          graph.onFollowCheck?.() ?? {
            json: { is_user_follow_business: graph.follows, username: "viewer" },
          }
        );
      }
      throw new Error(`Unexpected Graph call: ${init?.method ?? "GET"} ${url.pathname}`);
    })
  );
  return graph;
}
