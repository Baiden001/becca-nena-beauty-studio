import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyTransaction } from "@/lib/paystack";
import { markOrderPaid } from "@/lib/payments";
import { checkStatus as checkHubtelStatus, channelFromHubtel } from "@/lib/hubtel";
import { channelFromFlutterwave, verifyByReference as verifyFlutterwave } from "@/lib/flutterwave";
import { AutoRefresh } from "@/components/auto-refresh";
import { waLink } from "@/lib/whatsapp";
import { formatCedis } from "@/lib/pricing";
import { ClearCartOnPaid } from "@/components/clear-cart-on-paid";
import { RetryPaymentButton } from "@/components/retry-payment-button";

export const metadata: Metadata = {
  title: "Order confirmation",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function OrderConfirmationPage({
  params,
  searchParams,
}: {
  params: { orderNumber: string };
  searchParams: {
    reference?: string;
    trxref?: string;
    provider?: string;
    cancelled?: string;
    // added by Flutterwave when it sends the customer back
    tx_ref?: string;
    status?: string;
  };
}) {
  const viaHubtel = searchParams.provider === "hubtel";
  const viaFlutterwave = searchParams.provider === "flutterwave";
  const viaAutoConfirm = viaHubtel || viaFlutterwave;
  const providerName = viaHubtel ? "Hubtel" : viaFlutterwave ? "Flutterwave" : "Paystack";
  const flutterwaveCancelled = viaFlutterwave && searchParams.status === "cancelled";
  const supabase = createAdminClient();

  const load = () =>
    supabase
      .from("orders")
      .select("id, order_number, payment_status, payment_reference, subtotal, discount_total, estimated_total")
      .eq("order_number", params.orderNumber)
      .maybeSingle();

  let { data: order, error } = await load();

  if (error) {
    console.error("[order-confirmation] failed to fetch order:", error);
    notFound();
  }
  if (!order) notFound();

  // When the payment company sends the customer back, ask it directly what
  // happened — its notification may still be on its way, and the URL alone
  // proves nothing.
  let attempt: "success" | "failed" | "unknown" = "unknown";
  const reference = searchParams.reference || searchParams.trxref || searchParams.tx_ref;

  if (
    order.payment_status !== "paid" &&
    reference &&
    reference.startsWith(`${order.order_number}-`)
  ) {
    try {
      if (viaFlutterwave) {
        // Never trust ?status= in the address: ask Flutterwave.
        const tx = await verifyFlutterwave(reference);
        if (tx && tx.status === "successful" && tx.txRef === reference) {
          const result = await markOrderPaid({
            reference,
            amount: Math.round(tx.amount * 100),
            currency: tx.currency,
            channel: channelFromFlutterwave(tx.paymentType),
          });
          if (result.ok) attempt = "success";
        } else if (tx && tx.status === "failed") {
          attempt = "failed";
        }
      } else if (viaHubtel) {
        // Hubtel may refuse status checks from servers it doesn't know; then
        // its notification confirms the payment and this page re-checks.
        const st = await checkHubtelStatus(reference);
        if (st && st.status.toLowerCase() === "paid") {
          const result = await markOrderPaid(
            {
              reference,
              amount: Math.round(st.amount * 100),
              currency: "GHS",
              channel: channelFromHubtel(st.paymentMethod),
            },
            { allowFeeShortfall: true }
          );
          if (result.ok) attempt = "success";
        } else if (searchParams.cancelled) {
          attempt = "failed";
        }
      } else {
        const tx = await verifyTransaction(reference);
        if (tx.status === "success") {
          const result = await markOrderPaid(tx);
          if (result.ok) attempt = "success";
        } else if (["failed", "abandoned", "reversed"].includes(tx.status)) {
          attempt = "failed";
        }
      }
    } catch (err) {
      console.error("[order-confirmation] verify failed:", err);
    }
    ({ data: order } = await load());
    if (!order) notFound();
  }

  const paid = order.payment_status === "paid";

  // What they bought. Order numbers are easy to guess and this page is
  // public, so the items only show to the person who paid: the payment
  // company sends them back with the order's secret payment reference.
  const isBuyer = Boolean(reference && order.payment_reference && reference === order.payment_reference);
  const { data: items } = isBuyer
    ? await supabase
        .from("order_items")
        .select("id, product_name, quantity, final_price, subtotal")
        .eq("order_id", order.id)
    : { data: null };
  // Back from a payment page (any company): keep checking by itself for a
  // minute while the payment is confirmed, so nobody has to refresh.
  const keepChecking = viaAutoConfirm || Boolean(reference);
  const failed =
    !paid && (attempt === "failed" || (viaHubtel && Boolean(searchParams.cancelled)) || flutterwaveCancelled);

  return (
    <main className="mx-auto max-w-xl px-6 py-24 text-center">
      {paid && <ClearCartOnPaid orderNumber={order.order_number} />}
      {/* Waiting for the payment company's confirmation: check again by itself for a minute. */}
      {!paid && !failed && keepChecking && <AutoRefresh />}

      <span
        className={`swatch-dot h-4 w-4 ${paid ? "bg-sage" : failed ? "bg-red-400" : "bg-rose-light"}`}
        aria-hidden
      />

      <p className="eyebrow mt-4">
        {paid ? "Payment received" : failed ? "Payment not completed" : "Confirming payment"}
      </p>

      <h1 className="mt-2 font-serif text-3xl text-brown">#{order.order_number}</h1>

      {paid && (
        <p className="mt-4 text-taupe">
          Thank you for shopping with Becca Nena Beauty Studio. We have received
          your payment. Our team will contact you shortly via WhatsApp or phone
          to confirm delivery.
        </p>
      )}

      {failed && (
        <p className="mt-4 text-taupe">
          Your payment didn&apos;t go through and you haven&apos;t been charged.
          Your items are still in your cart, so you can try again whenever
          you&apos;re ready.
        </p>
      )}

      {!paid && !failed && (
        <p className="mt-4 text-taupe">
          We&apos;re waiting for confirmation from {providerName}. This usually takes
          a few seconds{keepChecking ? " and this page updates by itself" : ". Refresh this page in a moment"}. If you approved a
          Mobile Money prompt and your payment still doesn&apos;t show, message
          us on WhatsApp with your order number.
        </p>
      )}

      {items && items.length > 0 && (
        <section className="mt-8 rounded-xl border border-rose/20 bg-white text-left" aria-label="Your order">
          <p className="border-b border-rose/10 px-5 py-3 text-xs font-medium uppercase tracking-[0.14em] text-taupe">
            {paid ? "What you bought" : "Your order"}
          </p>
          <ul className="divide-y divide-rose/10">
            {items.map((i) => (
              <li key={i.id} className="flex items-start justify-between gap-4 px-5 py-3 text-sm">
                <div className="min-w-0">
                  <p className="text-brown">{i.product_name}</p>
                  <p className="mt-0.5 text-xs text-taupe">
                    Qty {i.quantity} × {formatCedis(Number(i.final_price))}
                  </p>
                </div>
                <span className="whitespace-nowrap font-medium tabular-nums text-brown">
                  {formatCedis(Number(i.subtotal))}
                </span>
              </li>
            ))}
          </ul>
          <div className="space-y-1 border-t border-rose/15 px-5 py-3 text-sm">
            {Number(order.discount_total) > 0 && (
              <>
                <div className="flex justify-between text-taupe">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{formatCedis(Number(order.subtotal))}</span>
                </div>
                <div className="flex justify-between text-rose">
                  <span>Discount</span>
                  <span className="tabular-nums">−{formatCedis(Number(order.discount_total))}</span>
                </div>
              </>
            )}
            <div className="flex justify-between text-base font-semibold text-brown">
              <span>{paid ? "Total paid" : "Total"}</span>
              <span className="tabular-nums">{formatCedis(Number(order.estimated_total))}</span>
            </div>
            <p className="pt-1 text-xs text-taupe">Delivery is paid to the courier separately.</p>
          </div>
        </section>
      )}

      <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
        {!paid && <RetryPaymentButton orderNumber={order.order_number} />}

        <Link
          href="/shop"
          className="rounded-full border border-brown px-6 py-3 text-sm font-medium text-brown hover:border-rose hover:text-rose"
        >
          {paid ? "Continue Shopping" : "Back to shop"}
        </Link>

        <a
          href={waLink(`Hi Becca Nena, following up on my order #${order.order_number}.`)}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-rose px-6 py-3 text-sm font-medium text-cream hover:bg-brown"
        >
          Contact Us on WhatsApp
        </a>
      </div>
    </main>
  );
}
