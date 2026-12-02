import "server-only";
import { createHmac, timingSafeEqual } from "crypto";
import { fetch as undiciFetch, ProxyAgent } from "undici";

// Hubtel Online Checkout (hosted payment page: Mobile Money on all networks
// and cards). Server-side only: the API keys never reach the browser.
//
// Follows Hubtel's "Online Checkout" API (Redirect Checkout):
// developers.hubtel.com/docs/api-documentation/payment-apis/online-checkout
//
// Settings in Vercel:
//   HUBTEL_API_ID            API ID from the Hubtel dashboard (Basic auth user)
//   HUBTEL_API_KEY           API Key (Basic auth password, keep secret)
//   HUBTEL_MERCHANT_ACCOUNT  Collection Account Number (Hubtel dashboard → keys)
//   HUBTEL_PROXY_URL         Optional. Status checks only work from addresses
//                            registered with Hubtel (max 4). Vercel has no fixed
//                            address, so set this to a fixed-address proxy
//                            (e.g. http://user:pass@proxy.example.com:8080) and
//                            register that proxy's address with Hubtel.
//   HUBTEL_CALLBACK_IPS      Optional. Comma-separated addresses Hubtel sends
//                            notifications from (Hubtel publishes 108.129.40.25).
//                            When set, notifications from anywhere else are refused.

const INITIATE_URL = "https://payproxyapi.hubtel.com/items/initiate";
const STATUS_URL = "https://api-txnstatus.hubtel.com/transactions";

function settings() {
  const apiId = process.env.HUBTEL_API_ID?.trim();
  const apiKey = process.env.HUBTEL_API_KEY?.trim();
  const merchant = process.env.HUBTEL_MERCHANT_ACCOUNT?.trim();
  if (!apiId || !apiKey || !merchant) {
    throw new Error("HUBTEL_API_ID, HUBTEL_API_KEY or HUBTEL_MERCHANT_ACCOUNT is missing");
  }
  return { apiId, apiKey, merchant, auth: `Basic ${Buffer.from(`${apiId}:${apiKey}`).toString("base64")}` };
}

export function hubtelConfigured(): boolean {
  return Boolean(process.env.HUBTEL_API_ID && process.env.HUBTEL_API_KEY && process.env.HUBTEL_MERCHANT_ACCOUNT);
}

// Hubtel doesn't sign its payment notifications. The notification address is
// sent by our server when the checkout starts (customers never see it), so we
// put our own signature of the payment reference in it and only trust
// notifications that carry the right one.
function signingKey(): string {
  const k = process.env.HUBTEL_API_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) throw new Error("No key available to sign Hubtel callbacks");
  return `hubtel-callback:${k}`;
}

export function signReference(reference: string): string {
  return createHmac("sha256", signingKey()).update(reference).digest("hex");
}

export function verifyReferenceSignature(reference: string, sig: string | null): boolean {
  if (!sig || !/^[0-9a-f]{64}$/i.test(sig)) return false;
  const a = Buffer.from(signReference(reference), "hex");
  const b = Buffer.from(sig, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Hubtel's checkout error codes, in plain words (from Hubtel's docs). */
const INITIATE_ERRORS: Record<string, string> = {
  "4000": "Hubtel rejected the payment details (validation error).",
  "4070": "Hubtel fees aren't set up for this account yet, or the amount is below Hubtel's minimum.",
  "2001": "Hubtel's payment processor declined the request.",
  "0005": "Hubtel couldn't reach its payment partner.",
};

export class HubtelError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
  }
}

/** Hubtel rejects special characters in the description: keep letters, numbers and spaces. */
const plainText = (s: string) => s.replace(/[^A-Za-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** Starts a Hubtel checkout and returns the page to send the customer to. */
export async function initiateCheckout(input: {
  /** In cedis, e.g. 245.5 */
  amount: number;
  description: string;
  /** Our payment reference. Hubtel allows at most 32 characters. */
  clientReference: string;
  callbackUrl: string;
  returnUrl: string;
  cancellationUrl: string;
  payeeName?: string;
  payeeMobileNumber?: string;
  payeeEmail?: string;
}): Promise<{ checkoutUrl: string; checkoutId: string | null }> {
  const s = settings();
  if (input.clientReference.length > 32) throw new Error("Hubtel references must be 32 characters or fewer");

  const res = await fetch(INITIATE_URL, {
    method: "POST",
    headers: { Authorization: s.auth, "Content-Type": "application/json", Accept: "application/json", "Cache-Control": "no-cache" },
    body: JSON.stringify({
      totalAmount: Math.round(input.amount * 100) / 100,
      description: plainText(input.description).slice(0, 100) || "Becca Nena order",
      callbackUrl: input.callbackUrl,
      returnUrl: input.returnUrl,
      cancellationUrl: input.cancellationUrl,
      merchantAccountNumber: s.merchant,
      clientReference: input.clientReference,
      ...(input.payeeName ? { payeeName: input.payeeName } : {}),
      ...(input.payeeMobileNumber ? { payeeMobileNumber: input.payeeMobileNumber } : {}),
      ...(input.payeeEmail ? { payeeEmail: input.payeeEmail } : {}),
    }),
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  const url = json?.data?.checkoutUrl ?? json?.data?.checkoutDirectUrl;
  if (!res.ok || json?.responseCode !== "0000" || !url) {
    const code = json?.responseCode ? String(json.responseCode) : null;
    throw new HubtelError(
      `Hubtel initiate failed (HTTP ${res.status}, code ${code ?? "none"}): ${
        (code && INITIATE_ERRORS[code]) || json?.message || json?.status || "no message"
      }`,
      code
    );
  }
  return { checkoutUrl: url, checkoutId: json?.data?.checkoutId ?? null };
}

export interface HubtelStatus {
  /** "Paid", "Unpaid", "Refunded"... */
  status: string;
  /** Amount the customer paid, in cedis. */
  amount: number;
  /** e.g. "mobilemoney", "card" */
  paymentMethod: string | null;
}

/**
 * Asks Hubtel what happened to a payment. Hubtel may only allow this from
 * server addresses registered with them; if it refuses, this returns null and
 * the payment is confirmed by Hubtel's notification instead.
 */
export async function checkStatus(clientReference: string): Promise<HubtelStatus | null> {
  try {
    const s = settings();
    const url = `${STATUS_URL}/${encodeURIComponent(s.merchant)}/status?clientReference=${encodeURIComponent(clientReference)}`;
    const headers = { Authorization: s.auth, Accept: "application/json" };
    const proxy = process.env.HUBTEL_PROXY_URL?.trim();
    // Through the fixed-address proxy when one is set (Hubtel only answers
    // status checks from registered addresses).
    const res = proxy
      ? await undiciFetch(url, { headers, dispatcher: new ProxyAgent(proxy), signal: AbortSignal.timeout(15000) })
      : await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(15000) });
    const json = (await res.json().catch(() => null)) as {
      responseCode?: string;
      message?: string;
      data?: { status?: string; amount?: number; paymentMethod?: string | null };
    } | null;
    if (!res.ok || json?.responseCode !== "0000" || !json?.data) {
      console.warn("[hubtel] status check unavailable:", res.status, json?.message ?? "");
      return null;
    }
    const d = json.data;
    return {
      status: String(d.status ?? ""),
      amount: Number(d.amount ?? 0),
      paymentMethod: d.paymentMethod ? String(d.paymentMethod) : null,
    };
  } catch (e) {
    console.warn("[hubtel] status check failed:", e);
    return null;
  }
}

/**
 * Optional check that a notification really came from Hubtel's servers
 * (HUBTEL_CALLBACK_IPS). Off unless set; the signature check always applies.
 */
export function callbackFromAllowedAddress(request: Request): boolean {
  const allowed = (process.env.HUBTEL_CALLBACK_IPS ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed.length === 0) return true;
  // On Vercel the caller's address is the first entry of x-forwarded-for.
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "";
  return allowed.includes(ip);
}

/** Hubtel's names for how the customer paid, in the shop's terms. */
export function channelFromHubtel(method: string | null | undefined): string | null {
  const m = (method ?? "").toLowerCase();
  if (m.includes("mobile") || m.includes("momo")) return "mobile_money";
  if (m.includes("card")) return "card";
  return m || null;
}
