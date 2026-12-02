"use client";

import { useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { checkPendingHubtelPayments } from "@/app/actions/admin/hubtel";

/** Asks Hubtel about online orders still waiting for payment confirmation. */
export function CheckPendingPayments() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await checkPendingHubtelPayments();
            setMsg({ ok: r.ok, text: r.message });
          })
        }
        className="inline-flex items-center gap-2 rounded-full border border-brown/40 px-4 py-2 text-sm font-medium text-brown hover:border-rose hover:text-rose disabled:opacity-60"
      >
        <RefreshCw size={15} className={pending ? "animate-spin" : ""} aria-hidden />
        {pending ? "Checking with Hubtel…" : "Check pending payments"}
      </button>
      {msg && <p className={`max-w-md text-xs ${msg.ok ? "text-taupe" : "text-red-600"}`}>{msg.text}</p>}
    </div>
  );
}
