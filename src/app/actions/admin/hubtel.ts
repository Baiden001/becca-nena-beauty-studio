"use server";

import { revalidatePath } from "next/cache";
import { getCurrentStaff } from "@/lib/supabase/require-staff";
import { reconcileHubtelPayments } from "@/lib/hubtel-reconcile";

/** "Check pending payments" on the Orders page. */
export async function checkPendingHubtelPayments(): Promise<{ ok: boolean; message: string }> {
  const staff = await getCurrentStaff();
  if (!staff) return { ok: false, message: "Not signed in." };
  try {
    const r = await reconcileHubtelPayments();
    revalidatePath("/admin/orders");
    if (r.checked === 0) return { ok: true, message: "No online orders are waiting on Hubtel right now." };
    const parts = [`Checked ${r.checked} order${r.checked === 1 ? "" : "s"}.`];
    if (r.confirmed.length) parts.push(`Confirmed paid: ${r.confirmed.map((n) => `#${n}`).join(", ")}.`);
    if (r.unavailable)
      parts.push(
        `Hubtel didn't answer for ${r.unavailable}: its status check only works from server addresses registered with Hubtel (see HUBTEL_PROXY_URL).`
      );
    if (!r.confirmed.length && !r.unavailable) parts.push("None of them have been paid yet.");
    return { ok: true, message: parts.join(" ") };
  } catch (e) {
    console.error("[hubtel-reconcile] admin check failed:", e);
    return { ok: false, message: "The check couldn't run. Please try again." };
  }
}
