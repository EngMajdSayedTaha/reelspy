import { redirect } from "next/navigation";
import { requireAdminIdentityPage } from "@/lib/admin/auth";
import { enrollmentState, hasPendingTicket, readCredential } from "@/lib/admin/credentials";
import { SetupForm } from "@/components/admin/security/SetupForm";

export const metadata = { title: "Set up admin access · Admin" };

// First-time enrollment, and the recovery path for a forgotten passphrase.
// Requires a one-time code minted with the service-role key — see
// components/admin/security/SetupForm.tsx for why that indirection is the
// point rather than an inconvenience.
export default async function AdminSetupPage() {
  const { user, admin } = await requireAdminIdentityPage();
  const credential = await readCredential(admin, user.id).catch(() => null);
  const enrolled = enrollmentState(credential) === "enrolled";
  const invited = hasPendingTicket(credential);

  // Already enrolled and no code waiting: the way to a NEW passphrase is
  // /admin/security (which asks for the current one), not this screen. With a
  // code waiting, this is the forgotten-passphrase path — let them redeem it.
  if (enrolled && !invited) redirect("/admin/unlock");

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-xl font-semibold text-foreground">
          {enrolled ? "Choose a new admin passphrase" : "Set your admin passphrase"}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {enrolled
            ? "It replaces the one you have now, and locks the panel on every other device."
            : "One more secret, separate from your account password, that the control panel asks for before it opens."}{" "}
          Signed in as {user.email}.
        </p>
      </div>
      <SetupForm email={user.email ?? null} invited={invited} />
    </div>
  );
}
