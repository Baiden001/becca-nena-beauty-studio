import { createAdminClient } from "@/lib/supabase/admin";
import { getBaseUrl } from "@/lib/base-url";
import type { PaystackTransaction } from "@/lib/paystack";
import { whatsappDigits } from "@/lib/whatsapp";

/**
 * Marks an order as paid after Paystack confirms a successful charge.
 * Safe to call more than once (webhook + confirmation page both call it):
 * only the first call flips the order and sends the staff notification.
 *
 * References look like "BN-1047-a1b2c3d4", so the order is found from the
 * reference itself. That keeps a late payment from an earlier attempt valid
 * even if the customer has since retried with a new reference.
 */
export async function markOrderPaid(
  tx: Pick<PaystackTransaction, "reference" | "amount" | "currency" | "channel">,
  opts: {
    /**
     * Hubtel can report the amount after its own small charges. Allow up to
     * 3% under the order total (the notification itself is already proven
     * genuine by our signature).
     */
    allowFeeShortfall?: boolean;
  } = {}
): Promise<{ ok: boolean; reason?: string }> {
  const supabase = createAdminClient();

  const match = /^(BN-\d+)-[A-Za-z0-9]+$/.exec(tx.reference);
  if (!match) return { ok: false, reason: "bad_reference" };

  const { data: order } = await supabase
    .from("orders")
    .select("id, order_number, estimated_total, payment_status")
    .eq("order_number", match[1])
    .maybeSingle();

  if (!order) return { ok: false, reason: "order_not_found" };
  if (order.payment_status === "paid") return { ok: true };

  // Never trust the amount that was *sent*; confirm what was actually paid.
  const expectedPesewas = Math.round(Number(order.estimated_total) * 100);
  const minimum = opts.allowFeeShortfall ? Math.floor(expectedPesewas * 0.97) : expectedPesewas;
  if (tx.currency !== "GHS" || tx.amount < minimum) {
    console.error("[payments] amount mismatch", {
      reference: tx.reference,
      expectedPesewas,
      paid: tx.amount,
      currency: tx.currency,
    });
    return { ok: false, reason: "amount_mismatch" };
  }

  const { data: updated, error } = await supabase
    .from("orders")
    .update({
      payment_status: "paid",
      payment_reference: tx.reference,
      payment_channel: tx.channel,
      paid_at: new Date().toISOString(),
    })
    .eq("id", order.id)
    .neq("payment_status", "paid")
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("[payments] failed to mark order paid:", error);
    return { ok: false, reason: "update_failed" };
  }

  // `updated` is null if another request got there first — don't double-notify
  // or take the stock twice.
  if (updated) {
    // Take the items off the shelves now that the order is paid (unpaid and
    // abandoned orders never touch stock). Each line also shows in the
    // product's stock history, like till sales.
    try {
      const { data: items } = await supabase
        .from("order_items")
        .select("product_id, quantity")
        .eq("order_id", order.id);
      const rows = (items ?? [])
        .filter((i) => i.product_id)
        .map((i) => ({
          product_id: i.product_id as string,
          quantity_change: -i.quantity,
          reason: `Online order #${order.order_number}`,
          order_id: order.id,
        }));
      if (rows.length) {
        const { error: stockError } = await supabase.from("inventory_transactions").insert(rows);
        if (stockError) console.error("[payments] stock update failed:", stockError, order.order_number);
      }
    } catch (e) {
      console.error("[payments] stock update failed:", e, order.order_number);
    }

    await notifyStaffOfPaidOrder(order.id).catch((e) =>
      console.error("[payments] staff notification failed:", e)
    );
    await sendCustomerReceipt(order.id).catch((e) =>
      console.error("[payments] customer receipt failed:", e, order.order_number)
    );
  }

  return { ok: true };
}

const escapeHtml = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const cedis = (n: number) =>
  `GH\u20B5${Number(n).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Emails everyone on ORDER_NOTIFICATION_EMAIL (one address, or several
 * separated by commas) the moment an online order is paid, with the customer's
 * contact details and a link straight to the order in the admin.
 */

/** Sends the store's walk-in sale email after the database transaction commits.
 * Email failure is handled by the caller and must never roll back a saved sale.
 */
export async function notifyStaffOfWalkInSale(orderId: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const recipients = (process.env.ORDER_NOTIFICATION_EMAIL ?? "")
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);
  if (!apiKey || recipients.length === 0) throw new Error("RESEND_API_KEY or ORDER_NOTIFICATION_EMAIL is missing");

  const supabase = createAdminClient();
  const { data: order, error: orderError } = await supabase
    .from("orders")
    // "*" so the email keeps working whether or not the discount columns exist yet.
    .select("*, customers(name, phone, whatsapp, email)")
    .eq("id", orderId)
    .single();
  if (orderError || !order) throw new Error("Walk-in order not found for notification");

  const [{ data: items }, { data: seller }, { data: payParts }] = await Promise.all([
    supabase.from("order_items").select("product_name, quantity, subtotal").eq("order_id", orderId),
    order.sold_by ? supabase.from("users").select("name, email").eq("id", order.sold_by).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("order_payments").select("method, amount").eq("order_id", orderId).order("created_at"),
  ]);
  const customer = order.customers as unknown as { name: string; phone: string | null; whatsapp: string | null; email: string | null } | null;
  const methodName = (m: string | null | undefined) =>
    ({ cash: "Cash", mobile_money: "Mobile Money", card: "Card", pos_terminal: "POS Terminal", bank_transfer: "Bank Transfer" } as Record<string, string>)[m ?? ""] ?? "Not specified";
  // A split payment lists every part, e.g. "Mobile Money GH₵100 + Cash GH₵140".
  const method =
    payParts && payParts.length > 1
      ? payParts.map((p) => `${methodName(p.method)} ${cedis(Number(p.amount))}`).join(" + ")
      : methodName(payParts?.[0]?.method ?? order.payment_method);
  const total = cedis(Number(order.estimated_total));
  const itemLines = (items ?? []).map((i) => `${i.quantity} x ${i.product_name} (${cedis(Number(i.subtotal))})`);
  const tillDiscount = Number((order as { manual_discount?: number }).manual_discount ?? 0);
  const discountReason = (order as { discount_reason?: string | null }).discount_reason ?? "";
  const discountLine =
    tillDiscount > 0 ? `Discount given: -${cedis(tillDiscount)}${discountReason ? ` (${discountReason})` : ""} by ${seller?.name ?? "staff"}` : "";
  const text = [
    `NEW WALK-IN SALE #${order.order_number}: ${total}`,
    `Date: ${new Date(order.created_at).toLocaleString("en-GH")}`,
    `Sold by: ${seller?.name ?? "Staff"}${seller?.email ? ` (${seller.email})` : ""}`,
    `Customer: ${customer?.name ?? "Walk-in customer"}`,
    `Phone: ${customer?.phone ?? ""}`,
    `WhatsApp: ${customer?.whatsapp ?? ""}`,
    `Payment: ${method}`,
    "", "Items:", ...itemLines, "", ...(discountLine ? [discountLine] : []), `Total: ${total}`,
  ].join("\n");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:auto;color:#2b2320"><p style="font-size:12px;letter-spacing:.12em;color:#8a7a72">NEW WALK-IN SALE</p><h2>#${escapeHtml(order.order_number)} · ${escapeHtml(total)}</h2><p><b>Sold by:</b> ${escapeHtml(seller?.name ?? "Staff")}${seller?.email ? ` (${escapeHtml(seller.email)})` : ""}</p><p><b>Customer:</b> ${escapeHtml(customer?.name ?? "Walk-in customer")}</p><p><b>Phone:</b> ${escapeHtml(customer?.phone ?? "")}</p><p><b>Payment:</b> ${escapeHtml(method)}</p><p><b>Date:</b> ${escapeHtml(new Date(order.created_at).toLocaleString("en-GH"))}</p><h3>Items</h3><ul>${itemLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>${discountLine ? `<p style="color:#b0413e"><b>${escapeHtml(discountLine)}</b></p>` : ""}<h3>Total: ${escapeHtml(total)}</h3></div>`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.RESEND_FROM_EMAIL || "Becca Nena <onboarding@resend.dev>",
      to: recipients,
      subject: `New walk-in sale #${order.order_number}: ${total}`,
      text, html,
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Resend responded ${response.status}: ${body}`);
  }
}

async function notifyStaffOfPaidOrder(orderId: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const recipients = (process.env.ORDER_NOTIFICATION_EMAIL ?? "")
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);

  if (!apiKey || recipients.length === 0) {
    throw new Error("RESEND_API_KEY or ORDER_NOTIFICATION_EMAIL is missing");
  }

  const supabase = createAdminClient();

  const { data: order } = await supabase
    .from("orders")
    .select(
      "order_number, estimated_total, delivery_location, notes, payment_channel, customers(name, phone, whatsapp, email)"
    )
    .eq("id", orderId)
    .single();

  const { data: items } = await supabase
    .from("order_items")
    .select("product_name, quantity, subtotal")
    .eq("order_id", orderId);

  if (!order) throw new Error("Order not found for notification");

  const customer = order.customers as unknown as {
    name: string;
    phone: string | null;
    whatsapp: string | null;
    email: string | null;
  } | null;

  // Link to the order in the admin (needs the site address; skipped if unknown).
  let siteUrl = "";
  try {
    siteUrl = getBaseUrl();
  } catch {
    siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
  }
  const adminLink = siteUrl ? `${siteUrl}/admin/orders/${orderId}` : "";

  const method = order.payment_channel === "mobile_money" ? "Mobile Money" : order.payment_channel === "card" ? "Card" : "Online";
  const wa = whatsappDigits(customer?.whatsapp ?? customer?.phone ?? null);
  const total = cedis(order.estimated_total);

  const itemLines = (items ?? []).map((i) => `${i.quantity} x ${i.product_name}  (${cedis(i.subtotal)})`);

  const text = [
    `NEW PAID ORDER #${order.order_number}: ${total} (${method})`,
    "",
    `Customer: ${customer?.name ?? ""}`,
    `Phone: ${customer?.phone ?? ""}`,
    `WhatsApp: ${customer?.whatsapp ?? ""}${wa ? `  https://wa.me/${wa}` : ""}`,
    customer?.email ? `Email: ${customer.email}` : "",
    `Delivery location: ${order.delivery_location}`,
    order.notes ? `Notes: ${order.notes}` : "",
    "",
    "Items:",
    ...itemLines,
    "",
    `Total paid: ${total}`,
    adminLink ? `\nOpen the order: ${adminLink}` : "",
  ]
    .filter((line, idx, arr) => line !== "" || arr[idx - 1] !== "")
    .join("\n");

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:auto;color:#2b2320">
  <p style="font-size:12px;letter-spacing:.12em;color:#8a7a72;margin:0">NEW PAID ORDER</p>
  <h2 style="margin:4px 0 2px">#${escapeHtml(order.order_number)} &middot; ${escapeHtml(total)}</h2>
  <p style="margin:0 0 16px;color:#8a7a72">Paid by ${escapeHtml(method)}</p>
  <table style="width:100%;border-collapse:collapse;font-size:14px">
    <tr><td style="padding:3px 0;color:#8a7a72">Customer</td><td>${escapeHtml(customer?.name ?? "")}</td></tr>
    <tr><td style="padding:3px 0;color:#8a7a72">Phone</td><td>${customer?.phone ? `<a href="tel:${escapeHtml(customer.phone)}">${escapeHtml(customer.phone)}</a>` : ""}</td></tr>
    <tr><td style="padding:3px 0;color:#8a7a72">WhatsApp</td><td>${wa ? `<a href="https://wa.me/${wa}">${escapeHtml(customer?.whatsapp ?? customer?.phone ?? "")}</a>` : escapeHtml(customer?.whatsapp ?? "")}</td></tr>
    <tr><td style="padding:3px 0;color:#8a7a72">Deliver to</td><td>${escapeHtml(order.delivery_location)}</td></tr>
    ${order.notes ? `<tr><td style="padding:3px 0;color:#8a7a72">Notes</td><td>${escapeHtml(order.notes)}</td></tr>` : ""}
  </table>
  <p style="margin:18px 0 6px;font-weight:bold">Items</p>
  <ul style="padding-left:18px;margin:0;font-size:14px">${itemLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>
  ${adminLink ? `<p style="margin:22px 0 0"><a href="${escapeHtml(adminLink)}" style="background:#b08d86;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-size:14px">Open the order</a></p>` : ""}
</div>`;

  const from = process.env.RESEND_FROM_EMAIL || "Becca Nena <onboarding@resend.dev>";

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: recipients,
      subject: `New paid order #${order.order_number}: ${total} (${method})`,
      text,
      html,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Resend responded ${response.status}: ${body}`);
  }
}

/**
 * Emails the customer a receipt for their paid online order: what they
 * bought, quantities, prices and the total. Sent once, when the order is
 * first marked paid. Skipped quietly if the customer gave no email.
 */
async function sendCustomerReceipt(orderId: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY is missing");

  const supabase = createAdminClient();
  const { data: order } = await supabase
    .from("orders")
    .select(
      "order_number, subtotal, discount_total, estimated_total, delivery_location, payment_channel, paid_at, customers(name, email)"
    )
    .eq("id", orderId)
    .single();
  if (!order) throw new Error("Order not found for receipt");

  const customer = order.customers as unknown as { name: string | null; email: string | null } | null;
  const email = customer?.email?.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;

  const { data: items } = await supabase
    .from("order_items")
    .select("product_name, quantity, final_price, subtotal")
    .eq("order_id", orderId);

  const method =
    order.payment_channel === "mobile_money" ? "Mobile Money" : order.payment_channel === "card" ? "Card" : "Online payment";
  const total = cedis(order.estimated_total);
  const discount = Number(order.discount_total ?? 0);
  const firstName = (customer?.name ?? "").trim().split(/\s+/)[0] ?? "";
  const paidOn = new Date(order.paid_at ?? Date.now()).toLocaleString("en-GH", {
    timeZone: "Africa/Accra",
    dateStyle: "medium",
    timeStyle: "short",
  });
  const shopWa = whatsappDigits(process.env.NEXT_PUBLIC_WHATSAPP_NUMBER ?? null);

  let siteUrl = "";
  try {
    siteUrl = getBaseUrl();
  } catch {
    siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
  }

  const lines = (items ?? []).map((i) => ({
    name: i.product_name as string,
    qty: Number(i.quantity),
    price: Number(i.final_price ?? 0),
    lineTotal: Number(i.subtotal ?? 0),
  }));

  const text = [
    `Hello${firstName ? ` ${firstName}` : ""},`,
    "",
    "Thank you for shopping with Becca Nena Beauty Studio. We have received your payment.",
    "Our team will contact you shortly via WhatsApp or phone to confirm delivery.",
    "",
    `Order #${order.order_number}`,
    `Paid: ${paidOn} (${method})`,
    "",
    "What you bought:",
    ...lines.map((l) => `${l.qty} x ${l.name} @ ${cedis(l.price)} = ${cedis(l.lineTotal)}`),
    "",
    ...(discount > 0 ? [`Subtotal: ${cedis(order.subtotal)}`, `Discount: -${cedis(discount)}`] : []),
    `Total paid: ${total}`,
    "",
    `Delivery to: ${order.delivery_location ?? ""}`,
    "Delivery is paid to the courier separately.",
    "",
    shopWa ? `Questions? WhatsApp us: https://wa.me/${shopWa}` : "",
    siteUrl ? siteUrl : "",
  ]
    .filter((line, idx, arr) => line !== "" || arr[idx - 1] !== "")
    .join("\n");

  const row = (label: string, value: string, bold = false) =>
    `<tr><td style="padding:4px 0;color:#8a7a72">${label}</td><td style="padding:4px 0;text-align:right;${bold ? "font-weight:bold;font-size:16px" : ""}">${value}</td></tr>`;

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:auto;color:#2b2320">
  <p style="font-size:12px;letter-spacing:.12em;color:#8a7a72;margin:0">BECCA NENA BEAUTY STUDIO</p>
  <h2 style="margin:6px 0 4px">Thank you for your order${firstName ? `, ${escapeHtml(firstName)}` : ""}</h2>
  <p style="margin:0 0 6px;font-size:14px">We have received your payment. Our team will contact you shortly via WhatsApp or phone to confirm delivery.</p>
  <p style="margin:0 0 18px;font-size:13px;color:#8a7a72">Order #${escapeHtml(order.order_number)} &middot; ${escapeHtml(paidOn)} &middot; ${escapeHtml(method)}</p>
  <table style="width:100%;border-collapse:collapse;font-size:14px">
    ${lines
      .map(
        (l) => `<tr style="border-bottom:1px solid #f0e6e2">
      <td style="padding:8px 0">${escapeHtml(l.name)}<br><span style="color:#8a7a72;font-size:12px">Qty ${l.qty} &times; ${escapeHtml(cedis(l.price))}</span></td>
      <td style="padding:8px 0;text-align:right;white-space:nowrap">${escapeHtml(cedis(l.lineTotal))}</td></tr>`
      )
      .join("")}
  </table>
  <table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:8px">
    ${discount > 0 ? row("Subtotal", escapeHtml(cedis(order.subtotal))) + row("Discount", `-${escapeHtml(cedis(discount))}`) : ""}
    ${row("Total paid", escapeHtml(total), true)}
  </table>
  <p style="margin:18px 0 2px;font-size:14px"><span style="color:#8a7a72">Delivery to:</span> ${escapeHtml(order.delivery_location ?? "")}</p>
  <p style="margin:0;font-size:12px;color:#8a7a72">Delivery is paid to the courier separately.</p>
  ${shopWa ? `<p style="margin:22px 0 0"><a href="https://wa.me/${shopWa}" style="background:#b08d86;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-size:14px">Questions? WhatsApp us</a></p>` : ""}
  ${siteUrl ? `<p style="margin:18px 0 0;font-size:12px;color:#8a7a72"><a href="${escapeHtml(siteUrl)}" style="color:#8a7a72">${escapeHtml(siteUrl.replace(/^https?:\/\//, ""))}</a></p>` : ""}
</div>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.RESEND_FROM_EMAIL || "Becca Nena <onboarding@resend.dev>",
      to: [email],
      subject: `Your Becca Nena receipt: order #${order.order_number}`,
      text,
      html,
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Resend responded ${response.status}: ${body}`);
  }
}

const REFUND_METHOD_LABELS: Record<string, string> = {
  cash: "Cash",
  mobile_money: "Mobile Money",
  card: "Card",
  pos_terminal: "POS terminal",
  bank_transfer: "Bank transfer",
};

/**
 * Emails everyone on ORDER_NOTIFICATION_EMAIL when a return is recorded in
 * the dashboard: the sale, the items and quantities, the refund and how it
 * was paid, the reason, whether items went back on the shelf, and who did it.
 */
export async function notifyStaffOfReturn(returnId: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const recipients = (process.env.ORDER_NOTIFICATION_EMAIL ?? "")
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);
  if (!apiKey || recipients.length === 0) throw new Error("RESEND_API_KEY or ORDER_NOTIFICATION_EMAIL is missing");

  const supabase = createAdminClient();
  const { data: ret } = await supabase
    .from("returns")
    .select(
      "id, return_number, order_id, refund_method, reason, notes, refund_total, created_at, users(name), orders(order_number, channel, estimated_total, created_at, customers(name, phone))"
    )
    .eq("id", returnId)
    .single();
  if (!ret) throw new Error("Return not found for notification");

  const { data: items } = await supabase
    .from("return_items")
    .select("product_name, quantity, unit_price, refund_amount, restocked")
    .eq("return_id", returnId);

  const staffName = (ret.users as unknown as { name: string } | null)?.name ?? "Unknown";
  const order = ret.orders as unknown as {
    order_number: string;
    channel: string;
    estimated_total: number;
    created_at: string;
    customers: { name: string | null; phone: string | null } | null;
  } | null;

  const when = (iso: string) =>
    new Date(iso).toLocaleString("en-GH", { timeZone: "Africa/Accra", dateStyle: "medium", timeStyle: "short" });
  const refund = cedis(ret.refund_total);
  const method = REFUND_METHOD_LABELS[ret.refund_method] ?? ret.refund_method;
  const saleType = order?.channel === "online" ? "Online order" : "Walk-in sale";
  const customerName = order?.customers?.name ?? "";

  let siteUrl = "";
  try {
    siteUrl = getBaseUrl();
  } catch {
    siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
  }
  const orderLink = siteUrl ? `${siteUrl}/admin/orders/${ret.order_id}` : "";

  const lines = (items ?? []).map((i) => ({
    text: `${i.quantity} x ${i.product_name}  (${cedis(i.refund_amount)})`,
    shelf: i.restocked ? "Back on the shelf" : "Not put back (damaged / not resellable)",
  }));

  const text = [
    `RETURN ${ret.return_number}: ${refund} refunded (${method})`,
    "",
    `Sale: #${order?.order_number ?? ""} (${saleType}${order ? `, ${when(order.created_at)}` : ""})`,
    customerName ? `Customer: ${customerName}${order?.customers?.phone ? `, ${order.customers.phone}` : ""}` : "",
    `Reason: ${ret.reason}`,
    ret.notes ? `Notes: ${ret.notes}` : "",
    `Recorded by: ${staffName} on ${when(ret.created_at)}`,
    "",
    "Items returned:",
    ...lines.map((l) => `${l.text} - ${l.shelf}`),
    "",
    `Total refunded: ${refund} (${method})`,
    orderLink ? `\nOpen the sale: ${orderLink}` : "",
  ]
    .filter((line, idx, arr) => line !== "" || arr[idx - 1] !== "")
    .join("\n");

  const row = (label: string, value: string) =>
    `<tr><td style="padding:3px 12px 3px 0;color:#8a7a72;vertical-align:top">${label}</td><td>${value}</td></tr>`;

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:auto;color:#2b2320">
  <p style="font-size:12px;letter-spacing:.12em;color:#8a7a72;margin:0">RETURN RECORDED</p>
  <h2 style="margin:4px 0 2px">${escapeHtml(ret.return_number)} &middot; ${escapeHtml(refund)} refunded</h2>
  <p style="margin:0 0 16px;color:#8a7a72">Refunded by ${escapeHtml(method)}</p>
  <table style="border-collapse:collapse;font-size:14px">
    ${row("Sale", `#${escapeHtml(order?.order_number ?? "")} (${escapeHtml(saleType)}${order ? `, ${escapeHtml(when(order.created_at))}` : ""})`)}
    ${customerName ? row("Customer", escapeHtml(customerName) + (order?.customers?.phone ? `, ${escapeHtml(order.customers.phone)}` : "")) : ""}
    ${row("Reason", escapeHtml(ret.reason))}
    ${ret.notes ? row("Notes", escapeHtml(ret.notes)) : ""}
    ${row("Recorded by", `${escapeHtml(staffName)}, ${escapeHtml(when(ret.created_at))}`)}
  </table>
  <p style="margin:18px 0 6px;font-weight:bold">Items returned</p>
  <ul style="padding-left:18px;margin:0;font-size:14px">${lines
    .map((l) => `<li>${escapeHtml(l.text)}<br><span style="color:#8a7a72;font-size:12px">${escapeHtml(l.shelf)}</span></li>`)
    .join("")}</ul>
  <p style="margin:16px 0 0;font-size:15px"><strong>Total refunded: ${escapeHtml(refund)}</strong> (${escapeHtml(method)})</p>
  ${orderLink ? `<p style="margin:22px 0 0"><a href="${escapeHtml(orderLink)}" style="background:#b08d86;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-size:14px">Open the sale</a></p>` : ""}
</div>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.RESEND_FROM_EMAIL || "Becca Nena <onboarding@resend.dev>",
      to: recipients,
      subject: `Return ${ret.return_number}: ${refund} refunded on #${order?.order_number ?? ""} (${method})`,
      text,
      html,
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Resend responded ${response.status}: ${body}`);
  }
}
