"use client";

import { useCallback, useEffect, useState } from "react";
import { openAfterFirstInteraction } from "@/lib/open-after-first-interaction";
import Link from "next/link";
import { X } from "lucide-react";

interface SalePopupProps {
  id: string;
  name: string;
  percent: number;
  datesLabel: string;
  /** The designed sale artwork (portrait 9:16). */
  imageUrl: string | null;
  /** "soon": announced, not started yet. "on": running now. */
  phase: "soon" | "on";
  /** When the countdown reaches zero: the sale start ("soon") or end ("on"). */
  target: string;
}

function timeLeft(target: number, now: number) {
  const ms = Math.max(0, target - now);
  return {
    done: ms === 0,
    days: Math.floor(ms / 86_400_000),
    hours: Math.floor(ms / 3_600_000) % 24,
    mins: Math.floor(ms / 60_000) % 60,
    secs: Math.floor(ms / 1000) % 60,
  };
}

/**
 * The shop-wide sale popup: the sale artwork in the middle of the screen
 * with the rest of the site blurred behind it, and a live countdown to the
 * start (before the sale) or the end (during it). Tapping the card opens the
 * shop. Shows once per visit; the "on now" version shows again even if the
 * "coming soon" one was closed.
 */
export function SalePopup({ id, name, percent, datesLabel, imageUrl, phase, target }: SalePopupProps) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  const seenKey = `becca-nena-sale-seen-${id}`;
  const targetMs = new Date(target).getTime();

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(seenKey)) return;
    } catch {
      // Storage blocked: still show it, just can't remember it.
    }
    return openAfterFirstInteraction(() => {
      try {
        window.sessionStorage.setItem(seenKey, "1");
      } catch {
        // As above.
      }
      setOpen(true);
    });
  }, [seenKey]);

  // Tick every second while the popup is open.
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [open]);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, close]);

  if (!open) return null;

  const left = now === null ? null : timeLeft(targetMs, now);
  const label = phase === "soon" ? "Sale starts in" : "Sale ends in";
  const units = left
    ? [
        { v: left.days, l: "Days" },
        { v: left.hours, l: "Hrs" },
        { v: left.mins, l: "Mins" },
        { v: left.secs, l: "Secs" },
      ]
    : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
      <button aria-label="Close" onClick={close} className="absolute inset-0 bg-brown/40 backdrop-blur-lg" />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${name}: ${percent}% off all products, ${datesLabel}`}
        className="popup-in relative"
      >
        <button
          onClick={close}
          aria-label="Close"
          className="absolute -right-3 -top-3 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-cream text-brown shadow-lg ring-1 ring-brown/10 hover:text-rose"
        >
          <X size={18} strokeWidth={2} />
        </button>

        <Link
          href="/shop"
          onClick={close}
          className="relative block overflow-hidden rounded-2xl shadow-2xl transition-transform active:scale-[0.98]"
          // Portrait 9:16 card, sized to sit in the middle of the screen.
          style={{ height: "min(78vh, 640px, calc((100vw - 48px) * 16 / 9))", aspectRatio: "9 / 16", containerType: "size" }}
        >
          {imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={imageUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <div className="absolute inset-0 bg-cream" />
          )}

          {/* Live countdown, in the clear space under the shop address */}
          {left && !left.done && (
            <div className="absolute inset-x-0 flex flex-col items-center" style={{ top: "88.4%" }}>
              <p className="text-[1.45cqh] font-semibold uppercase tracking-[0.22em] text-[#7a2a32]">
                {label}
              </p>
              <div className="mt-[0.8cqh] flex gap-[0.9cqh]">
                {units.map((u) => (
                  <div
                    key={u.l}
                    className="flex min-w-[5.8cqh] flex-col items-center rounded-[0.9cqh] bg-brown px-[0.8cqh] py-[0.7cqh] text-cream shadow-sm"
                  >
                    <span className="font-serif text-[2.6cqh] leading-none tabular-nums">
                      {String(u.v).padStart(2, "0")}
                    </span>
                    <span className="mt-[0.3cqh] text-[1cqh] uppercase tracking-wider text-cream/70">
                      {u.l}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Link>
      </div>
    </div>
  );
}
