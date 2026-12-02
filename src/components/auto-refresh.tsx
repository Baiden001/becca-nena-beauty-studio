"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/** Re-checks the page every few seconds (for a payment still being confirmed). */
export function AutoRefresh({ everyMs = 4000, maxTimes = 15 }: { everyMs?: number; maxTimes?: number }) {
  const router = useRouter();
  const count = useRef(0);
  useEffect(() => {
    const t = setInterval(() => {
      count.current += 1;
      if (count.current > maxTimes) {
        clearInterval(t);
        return;
      }
      router.refresh();
    }, everyMs);
    return () => clearInterval(t);
  }, [router, everyMs, maxTimes]);
  return null;
}
