import { NextResponse } from "next/server";
import { verifyReferenceSignature, channelFromHubtel, callbackFromAllowedAddress } from "@/lib/hubtel";
import { markOrderPaid } from "@/lib/payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Hubtel calls this when a checkout payment completes. It's the reliable way
 * to learn a payment succeeded: the customer may close the page before they
 * are sent back to the shop.
 *
 * Hubtel doesn't sign these, so the address we gave Hubtel when the checkout
 * started carries our own signature of the payment reference (?sig=...).
 * Anything without the right signature is ignored.
 *
 * Expected body (Hubtel Online Checkout):
 *   { ResponseCode: "0000", Status: "Success",
 *     Data: { ClientReference, Amount, Status: "Success", CheckoutId,
 *             SalesInvoiceId, PaymentDetails: { PaymentType, Channel, ... } } }
 */
export async function POST(request: Request) {
  if (!callbackFromAllowedAddress(request)) {
    console.warn("[hubtel-callback] rejected: not from an allowed Hubtel address");
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  let body: Record<string, unknown> | null = null;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const data = ((body?.Data ?? body?.data ?? body) || {}) as Record<string, unknown>;
  const reference = String(data.ClientReference ?? data.clientReference ?? "");
  const sig = new URL(request.url).searchParams.get("sig");

  if (!reference || !verifyReferenceSignature(reference, sig)) {
    console.warn("[hubtel-callback] rejected: missing reference or bad signature", reference);
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const responseCode = String(body?.ResponseCode ?? body?.responseCode ?? "");
  const status = String(data.Status ?? data.status ?? body?.Status ?? "").toLowerCase();
  const succeeded = (responseCode === "0000" || responseCode === "") && ["success", "successful", "paid"].includes(status);

  if (!succeeded) {
    console.log("[hubtel-callback] not a successful payment:", reference, responseCode, status);
    return NextResponse.json({ ok: true });
  }

  const amountCedis = Number(data.Amount ?? data.amount ?? 0);
  const details = (data.PaymentDetails ?? data.paymentDetails ?? {}) as Record<string, unknown>;
  const result = await markOrderPaid(
    {
      reference,
      amount: Math.round(amountCedis * 100),
      currency: "GHS",
      channel: channelFromHubtel(String(details.PaymentType ?? details.paymentType ?? "")),
    },
    { allowFeeShortfall: true }
  );
  if (!result.ok) console.error("[hubtel-callback] could not mark paid:", result.reason, reference);

  // Always 200 for genuine notifications so Hubtel doesn't keep retrying.
  return NextResponse.json({ ok: true });
}

// Hubtel sometimes checks the address is reachable.
export async function GET() {
  return NextResponse.json({ ok: true });
}
