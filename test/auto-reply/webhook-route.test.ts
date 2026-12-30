import { createHmac } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MemoryDb } from "../helpers/memory-table";
import {
  fakeGraph,
  gateDb,
  IG_ACCOUNT,
  PAYLOAD,
  VIEWER,
  type FakeGraph,
} from "../helpers/follow-gate-fixtures";

const background: Array<() => Promise<void>> = [];
let db: MemoryDb;
let graph: FakeGraph;

vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => background.push(task),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db.client }));

const { POST } = await import("@/app/api/ig/webhooks/route");

function deliver(body: unknown, secret = "app-secret") {
  const raw = JSON.stringify(body);
  const signature = createHmac("sha256", secret).update(raw).digest("hex");
  return POST(
    new Request("https://app.test/api/ig/webhooks", {
      method: "POST",
      headers: { "x-hub-signature-256": `sha256=${signature}` },
      body: raw,
    })
  );
}

async function drain() {
  while (background.length > 0) await background.shift()!();
}

const postback = {
  object: "instagram",
  entry: [
    {
      id: IG_ACCOUNT,
      messaging: [
        {
          sender: { id: VIEWER },
          recipient: { id: IG_ACCOUNT },
          timestamp: Date.now(),
          postback: { mid: "t-1", title: "اطلب الرابط", payload: PAYLOAD },
        },
      ],
    },
  ],
};

beforeEach(() => {
  vi.stubEnv("META_APP_SECRET", "app-secret");
  vi.spyOn(console, "log").mockImplementation(() => {});
  db = gateDb();
  graph = fakeGraph();
  background.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("handles a postback delivery, and a redelivery changes nothing", async () => {
  graph.follows = true;
  expect((await deliver(postback)).status).toBe(200);
  expect(graph.messages).toHaveLength(0); // answered before any Graph work
  await drain();
  expect(graph.linksSent()).toHaveLength(1);

  await deliver(postback);
  await drain();
  expect(graph.linksSent()).toHaveLength(1);
});

it("rejects a postback with a bad signature", async () => {
  expect((await deliver(postback, "wrong")).status).toBe(401);
  expect(background).toHaveLength(0);
});
