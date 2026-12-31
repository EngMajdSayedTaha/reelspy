import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";

// /admin/setup is both the first-run screen and the only browser route back
// from a forgotten passphrase. It once bounced everyone who already had a
// passphrase to /admin/unlock, which left a freshly minted code with nowhere to
// be typed. Pinned here: who gets the form, and who gets sent away.

const h = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/admin/auth", () => ({
  requireAdminIdentityPage: async () => ({
    user: { id: "admin-1", email: "you@example.com" },
    admin: {
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: h.row, error: null }) }) }),
      }),
    },
  }),
}));
vi.mock("@/components/admin/security/SetupForm", () => ({
  SetupForm: ({ invited }: { invited: boolean }) => createElement("p", null, `form invited=${invited}`),
}));

import { renderToStaticMarkup } from "react-dom/server";
import AdminSetupPage from "@/app/admin/(gate)/setup/page";

const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const passphrase = { passphrase_hash: "scrypt$..." };
const code = (expiresIn: number) => ({ enrollment_hash: "x", enrollment_expires_at: minutes(expiresIn) });

async function html() {
  return renderToStaticMarkup(await AdminSetupPage());
}

describe("/admin/setup", () => {
  beforeEach(() => {
    h.row = null;
  });

  it("opens for a forgotten passphrase once a code is minted", async () => {
    h.row = { ...passphrase, ...code(30) };
    const page = await html();
    expect(page).toContain("form invited=true");
    expect(page).toContain("Choose a new admin passphrase");
  });

  it("sends an enrolled admin to unlock when no live code exists", async () => {
    h.row = passphrase;
    await expect(html()).rejects.toThrow("REDIRECT /admin/unlock");
    h.row = { ...passphrase, ...code(-1) };
    await expect(html()).rejects.toThrow("REDIRECT /admin/unlock");
  });

  it("still opens for first-time setup, with or without a code", async () => {
    expect(await html()).toContain("form invited=false");
    h.row = code(30);
    const page = await html();
    expect(page).toContain("form invited=true");
    expect(page).toContain("Set your admin passphrase");
  });
});
