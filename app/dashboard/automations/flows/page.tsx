import { redirect } from "next/navigation";

// Flows are listed with every other reply on the Auto-Reply page.
export default function FlowsPage() {
  redirect("/dashboard/automations");
}
