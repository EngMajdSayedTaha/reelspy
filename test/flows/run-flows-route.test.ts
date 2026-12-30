import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/cron/run-flows/route";
import { resumeDueRuns } from "@/lib/flows/engine";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/flows/engine", () => ({
  resumeDueRuns: vi.fn(async () => ({ resumed: 1, closed: 0 })),
}));

const call = (token?: string) =>
  POST(
    new Request("https://app.test/api/cron/run-flows", {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
  );

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron-secret");
  rpc.mockReset().mockResolvedValue({ data: false });
  vi.mocked(resumeDueRuns).mockClear();
});
afterEach(() => vi.unstubAllEnvs());

it("refuses callers without a valid token", async () => {
  expect((await call()).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
  expect((await call("wrong")).status).toBe(401);
  rpc.mockResolvedValue({ data: null, error: { message: "down" } });
  expect((await call("wrong")).status).toBe(401);
  expect(resumeDueRuns).not.toHaveBeenCalled();
});

it("accepts the database's token and the cron secret", async () => {
  expect((await call("cron-secret")).status).toBe(200);
  rpc.mockResolvedValue({ data: true });
  expect(await (await call("vault-token")).json()).toEqual({ resumed: 1, closed: 0 });
  expect(rpc).toHaveBeenCalledWith("verify_flow_worker_token", { p_token: "vault-token" });
});
