import "server-only";

export type PaymentProvider = "paystack" | "hubtel";

/**
 * Which company takes online payments. Set PAYMENT_PROVIDER in Vercel to
 * "hubtel" or "paystack" (default) and redeploy to switch. Orders started with
 * either keep working: each one is confirmed by the company it was paid with.
 */
export function paymentProvider(): PaymentProvider {
  return process.env.PAYMENT_PROVIDER?.trim().toLowerCase() === "hubtel" ? "hubtel" : "paystack";
}
