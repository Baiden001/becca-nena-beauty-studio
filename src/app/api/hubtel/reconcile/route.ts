import { NextResponse } from "next/server";
import { reconcileHubtelPayments } from "@/lib/hubtel-reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Run on a schedule by Vercel Cron (see vercel.json). Vercel sends
 * "Authorization: Bearer <CRON_SECRET>" when CRON_SECRET is set in Vercel;
 * anyone else is refused.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  try {
    const result = await reconcileHubtelPayments();
    console.log("[hubtel-reconcile]", JSON.stringify(result));
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error("[hubtel-reconcile] failed:", e);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
