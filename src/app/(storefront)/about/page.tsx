import type { Metadata } from "next";
import { LayoutImage } from "@/components/layout-image";

export const metadata: Metadata = {
  title: "About us",
  description:
    "The story behind Becca Nena Beauty Studio: a premium skincare and body care boutique in East Legon, Accra.",
  alternates: { canonical: "/about" },
};


export default function AboutPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <p className="eyebrow">About</p>
      <h1 className="mt-2 font-serif text-4xl text-brown">Becca Nena Beauty Studio</h1>
      <div className="mt-6">
        <LayoutImage
          src="images/about-store.jpg"
          alt="Inside Becca Nena Beauty Studio in East Legon, Accra"
          aspectClassName="aspect-[3/2]"
          bgClassName="bg-taupe/20"
          priority
          sizes="(min-width: 640px) 768px, 100vw"
        />
      </div>
      <p className="mt-8 max-w-xl text-brown/90">
        Becca Nena Beauty Studio is a premium cosmetics studio based in Accra. We curate
        makeup, skincare, body care, hair care, and fragrance the way we&apos;d
        recommend it to a friend. No clutter, no guesswork, just an edit
        worth trusting.
      </p>
      <p className="mt-4 max-w-xl text-brown/90">
        Every order is confirmed personally by our sales team over WhatsApp
        or phone, so you always know exactly what&apos;s happening with your
        beauty essentials.
      </p>
    </main>
  );
}
