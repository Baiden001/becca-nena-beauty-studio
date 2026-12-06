import "server-only";

export type PaymentProvider = "paystack" | "hubtel" | "flutterwave";

/**
 * Which company takes online payments. Set PAYMENT_PROVIDER in Vercel to
 * "flutterwave", "hubtel" or "paystack" (the default) and redeploy to switch.
 * Orders started with any of them keep working: each one is confirmed by the
 * company it was paid with.
 */
export function paymentProvider(): PaymentProvider {
  const p = process.env.PAYMENT_PROVIDER?.trim().toLowerCase();
  return p === "hubtel" || p === "flutterwave" ? p : "paystack";
}
