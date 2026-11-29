"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ImageDown, Loader2 } from "lucide-react";
import { listProductPhotos, replaceProductPhoto, type ProductPhoto } from "@/app/actions/admin/photos";
import { createClient } from "@/lib/supabase/client";
import { shrinkImage } from "@/lib/shrink-image";

const BUCKET = "product-images";
/** Photos smaller than this are already fine for the web and are left alone. */
const SMALL_ENOUGH = 300 * 1024;

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

function pathFromPublicUrl(url: string): string | null {
  const marker = `/object/public/${BUCKET}/`;
  const i = url.indexOf(marker);
  return i === -1 ? null : decodeURIComponent(url.slice(i + marker.length).split("?")[0]);
}

type Outcome = { photo: ProductPhoto; status: "shrunk" | "skipped" | "failed"; detail: string };

/**
 * Goes through every product photo and replaces the large ones with a
 * web-sized copy (1600px, WebP). Runs in this browser tab: each photo is
 * downloaded, shrunk, uploaded as a new file, the product switched to it,
 * and only then the old file removed.
 */
export function PhotoOptimiser() {
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [total, setTotal] = useState(0);
  const [current, setCurrent] = useState(0);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [saved, setSaved] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef(false);

  async function run() {
    setRunning(true);
    setDone(false);
    setError(null);
    setOutcomes([]);
    setSaved(0);
    setCurrent(0);
    stopRef.current = false;

    const list = await listProductPhotos();
    if (!list.ok) {
      setError(list.error ?? "Could not load the photos.");
      setRunning(false);
      return;
    }
    setTotal(list.photos.length);
    const supabase = createClient();
    let savedBytes = 0;

    for (let i = 0; i < list.photos.length; i++) {
      if (stopRef.current) break;
      const photo = list.photos[i];
      setCurrent(i + 1);
      const add = (o: Omit<Outcome, "photo">) => setOutcomes((cur) => [{ photo, ...o }, ...cur]);
      try {
        const oldPath = pathFromPublicUrl(photo.url);
        if (!oldPath) {
          add({ status: "skipped", detail: "Not stored in the shop's photo library." });
          continue;
        }
        const res = await fetch(photo.url, { cache: "no-store" });
        if (!res.ok) {
          add({ status: "failed", detail: `Couldn't download it (${res.status}). Upload it again on the product.` });
          continue;
        }
        const original = await res.blob();
        if (original.size <= SMALL_ENOUGH) {
          add({ status: "skipped", detail: `Already small (${kb(original.size)}).` });
          continue;
        }
        const { blob, ext } = await shrinkImage(original);
        if (blob === original || blob.size > original.size * 0.9) {
          add({ status: "skipped", detail: `Can't be made noticeably smaller (${kb(original.size)}).` });
          continue;
        }

        const folder = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "optimised";
        const newPath = `${folder}/${crypto.randomUUID()}.${ext}`;
        const { error: upErr } = await supabase.storage
          .from(BUCKET)
          .upload(newPath, blob, { cacheControl: "31536000", upsert: false, contentType: blob.type });
        if (upErr) {
          add({ status: "failed", detail: `Upload failed: ${upErr.message}` });
          continue;
        }
        const newUrl = supabase.storage.from(BUCKET).getPublicUrl(newPath).data.publicUrl;

        const swap = await replaceProductPhoto({ id: photo.id, oldUrl: photo.url, newUrl });
        if (!swap.ok) {
          await supabase.storage.from(BUCKET).remove([newPath]); // tidy the unused copy
          add({ status: "failed", detail: swap.error ?? "Couldn't switch the product to the new photo." });
          continue;
        }
        // The product now uses the new file; remove the old one (best effort).
        await supabase.storage.from(BUCKET).remove([oldPath]);
        savedBytes += original.size - blob.size;
        setSaved(savedBytes);
        add({ status: "shrunk", detail: `${kb(original.size)} → ${kb(blob.size)}` });
      } catch (e) {
        add({ status: "failed", detail: e instanceof Error ? e.message : "Something went wrong." });
      }
    }

    setRunning(false);
    setDone(true);
  }

  const shrunk = outcomes.filter((o) => o.status === "shrunk").length;
  const skipped = outcomes.filter((o) => o.status === "skipped").length;
  const failed = outcomes.filter((o) => o.status === "failed").length;
  const pct = total ? Math.round((current / total) * 100) : 0;

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-rose/15 bg-white p-5">
        <p className="text-sm text-brown">
          Large product photos make the shop slow on mobile data. This replaces each one over{" "}
          {kb(SMALL_ENOUGH)} with a sharp, web-sized copy (1600 px, WebP). Small photos are left alone.
        </p>
        <p className="mt-2 text-xs text-taupe">
          Keep this tab open while it runs. You can stop at any time; photos already done stay done, and each product
          keeps a working photo throughout.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {!running ? (
            <button
              type="button"
              onClick={() => void run()}
              className="inline-flex items-center gap-2 rounded-lg bg-brown px-5 py-2.5 text-sm font-medium text-cream hover:bg-rose"
            >
              <ImageDown size={16} aria-hidden />
              {done ? "Run again" : "Optimise all product photos"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                stopRef.current = true;
              }}
              className="rounded-lg border border-brown/30 px-5 py-2.5 text-sm font-medium text-brown hover:border-brown"
            >
              Stop after this photo
            </button>
          )}
          <Link href="/admin/products" className="rounded-lg px-4 py-2.5 text-sm text-taupe hover:text-brown">
            Back to products
          </Link>
        </div>
      </div>

      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      {(running || done) && total > 0 && (
        <div className="rounded-xl border border-rose/15 bg-white p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <p className="flex items-center gap-2 font-medium text-brown">
              {running ? (
                <Loader2 size={16} className="animate-spin" aria-hidden />
              ) : (
                <CheckCircle2 size={16} className="text-sage" aria-hidden />
              )}
              {running ? `Photo ${current} of ${total}` : `Finished: ${current} of ${total} checked`}
            </p>
            <p className="text-taupe">
              {shrunk} made smaller · {skipped} already fine · {failed} need attention
              {saved > 0 && ` · ${kb(saved)} saved`}
            </p>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-cream" aria-hidden>
            <div className="h-full rounded-full bg-rose transition-all" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      {outcomes.length > 0 && (
        <ul className="max-h-[480px] divide-y divide-rose/10 overflow-auto rounded-xl border border-rose/15 bg-white text-sm">
          {outcomes.map((o, i) => (
            <li key={`${o.photo.id}-${i}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-2.5">
              <Link href={`/admin/products/${o.photo.productId}`} className="min-w-0 truncate text-brown hover:text-rose">
                {o.photo.productName}
              </Link>
              <span
                className={`text-xs ${
                  o.status === "shrunk" ? "text-brown" : o.status === "failed" ? "text-red-600" : "text-taupe"
                }`}
              >
                {o.detail}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
