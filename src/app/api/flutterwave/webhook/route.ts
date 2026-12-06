import { NextResponse } from "next/server";
import { channelFromFlutterwave, isGenuineWebhook, verifyByReference } from "@/lib/flutterwave";
import { markOrderPaid } from "@/lib/payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Flutterwave calls this after a payment (set the address in the Flutterwave
 * dashboard → Settings → Webhooks: https://YOUR-DOMAIN/api/flutterwave/webhook).
 *
 * Two checks before an order is marked paid: the notification must carry our
 * secret hash, and Flutterwave itself must confirm the payment and its amount
 * when we ask it directly. The notification's own figures are never trusted.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  if (!isGenuineWebhook(raw, request.headers)) {
    console.warn("[flutterwave-webhook] rejected: missing or wrong secret hash");
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  let body: { event?: string; data?: { tx_ref?: string; txRef?: string; status?: string } } | null = null;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const txRef = body?.data?.tx_ref ?? body?.data?.txRef;
  if (body?.event && body.event !== "charge.completed") return NextResponse.json({ ok: true });
  if (!txRef) return NextResponse.json({ ok: true });

  const tx = await verifyByReference(txRef);
  if (!tx || tx.status !== "successful" || tx.txRef !== txRef) {
    console.log("[flutterwave-webhook] not a confirmed successful payment:", txRef, tx?.status);
    return NextResponse.json({ ok: true });
  }

  const result = await markOrderPaid({
    reference: txRef,
    amount: Math.round(tx.amount * 100),
    currency: tx.currency,
    channel: channelFromFlutterwave(tx.paymentType),
  });
  if (!result.ok) console.error("[flutterwave-webhook] could not mark paid:", result.reason, txRef);

  return NextResponse.json({ ok: true });
}
