import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { markOrderPaid } from "@/lib/payments";
import { channelFromHubtel, checkStatus, hubtelConfigured } from "@/lib/hubtel";

export interface ReconcileResult {
  checked: number;
  confirmed: string[];
  /** Hubtel refused or didn't answer (usually: the server address isn't registered). */
  unavailable: number;
}

/**
 * Hubtel requires a status check for any payment with no final notification
 * after 5 minutes. This looks at online orders still awaiting payment (from
 * the last 3 days, with a payment started over 5 minutes ago) and asks Hubtel
 * about each; paid ones are marked paid and staff are emailed as usual.
 */
export async function reconcileHubtelPayments(): Promise<ReconcileResult> {
  const result: ReconcileResult = { checked: 0, confirmed: [], unavailable: 0 };
  if (!hubtelConfigured()) return result;

  const supabase = createAdminClient();
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString();
  const { data: orders, error } = await supabase
    .from("orders")
    .select("order_number, payment_reference")
    .eq("channel", "online")
    .neq("payment_status", "paid")
    .neq("status", "cancelled")
    .not("payment_reference", "is", null)
    .gte("created_at", threeDaysAgo)
    .lte("updated_at", fiveMinutesAgo)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`Could not load pending orders: ${error.message}`);

  for (const o of orders ?? []) {
    const reference = o.payment_reference as string;
    result.checked += 1;
    const st = await checkStatus(reference);
    if (!st) {
      result.unavailable += 1;
      continue;
    }
    if (st.status.toLowerCase() !== "paid") continue;
    const marked = await markOrderPaid(
      { reference, amount: Math.round(st.amount * 100), currency: "GHS", channel: channelFromHubtel(st.paymentMethod) },
      { allowFeeShortfall: true }
    );
    if (marked.ok) result.confirmed.push(o.order_number);
  }
  return result;
}
