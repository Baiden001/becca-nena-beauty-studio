import "server-only";
import { createHmac, timingSafeEqual } from "crypto";

// Flutterwave Standard (hosted payment page: Mobile Money MTN / Telecel / AT
// and cards, in GHS). Server-side only: the secret key never reaches the browser.
//
// Settings in Vercel:
//   FLUTTERWAVE_SECRET_KEY   Secret key (Flutterwave dashboard → Settings → API keys)
//   FLUTTERWAVE_SECRET_HASH  The "secret hash" you type in Flutterwave dashboard →
//                            Settings → Webhooks; Flutterwave sends it with every
//                            notification so we know it's really them.

const BASE = "https://api.flutterwave.com/v3";

function secretKey(): string {
  const k = process.env.FLUTTERWAVE_SECRET_KEY?.trim();
  if (!k) throw new Error("FLUTTERWAVE_SECRET_KEY is missing");
  return k;
}

export function flutterwaveConfigured(): boolean {
  return Boolean(process.env.FLUTTERWAVE_SECRET_KEY);
}

/** Starts a Flutterwave checkout and returns the page to send the customer to. */
export async function initiatePayment(input: {
  /** Our payment reference, e.g. BN-1047-a1b2c3d4 */
  txRef: string;
  /** In cedis */
  amount: number;
  redirectUrl: string;
  email: string;
  name?: string;
  phone?: string;
  orderNumber: string;
  logoUrl?: string;
}): Promise<string> {
  const res = await fetch(`${BASE}/payments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secretKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      tx_ref: input.txRef,
      amount: Math.round(input.amount * 100) / 100,
      currency: "GHS",
      redirect_url: input.redirectUrl,
      payment_options: "mobilemoneyghana, card",
      customer: {
        email: input.email,
        ...(input.name ? { name: input.name } : {}),
        ...(input.phone ? { phonenumber: input.phone } : {}),
      },
      customizations: {
        title: "Becca Nena Beauty Studio",
        description: `Order ${input.orderNumber}`,
        ...(input.logoUrl ? { logo: input.logoUrl } : {}),
      },
      meta: { order_number: input.orderNumber },
    }),
    cache: "no-store",
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.status !== "success" || !json?.data?.link) {
    throw new Error(`Flutterwave initiate failed (${res.status}): ${json?.message ?? "no message"}`);
  }
  return json.data.link as string;
}

export interface FlutterwaveTransaction {
  /** "successful", "failed", "pending"... */
  status: string;
  /** In cedis: what the order was for (fees are extra, in charged_amount). */
  amount: number;
  currency: string;
  paymentType: string | null;
  txRef: string;
}

/**
 * Asks Flutterwave directly what happened to a payment, by our reference.
 * The only thing trusted before an order is marked paid.
 */
export async function verifyByReference(txRef: string): Promise<FlutterwaveTransaction | null> {
  try {
    const res = await fetch(`${BASE}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`, {
      headers: { Authorization: `Bearer ${secretKey()}` },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const json = await res.json().catch(() => null);
    const d = json?.data;
    if (!res.ok || json?.status !== "success" || !d) return null;
    return {
      status: String(d.status ?? "").toLowerCase(),
      amount: Number(d.amount ?? 0),
      currency: String(d.currency ?? ""),
      paymentType: d.payment_type ? String(d.payment_type) : null,
      txRef: String(d.tx_ref ?? ""),
    };
  } catch (e) {
    console.warn("[flutterwave] verify failed:", e);
    return null;
  }
}

/**
 * Checks a notification really came from Flutterwave: the `verif-hash` header
 * must equal our secret hash, or (newer accounts) `flutterwave-signature` must
 * be the HMAC-SHA256 of the raw body keyed with it.
 */
export function isGenuineWebhook(rawBody: string, headers: Headers): boolean {
  const secret = process.env.FLUTTERWAVE_SECRET_HASH?.trim();
  if (!secret) return false;
  const same = (a: string, b: string) => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };
  const plain = headers.get("verif-hash");
  if (plain && same(plain, secret)) return true;
  const signature = headers.get("flutterwave-signature");
  if (signature) {
    const mac = createHmac("sha256", secret).update(rawBody);
    const digest = mac.digest();
    if (same(signature, digest.toString("base64")) || same(signature, digest.toString("hex"))) return true;
  }
  return false;
}

/** Flutterwave's names for how the customer paid, in the shop's terms. */
export function channelFromFlutterwave(type: string | null | undefined): string | null {
  const t = (type ?? "").toLowerCase();
  if (t.includes("mobilemoney") || t.includes("momo")) return "mobile_money";
  if (t.includes("card")) return "card";
  return t || null;
}
