import type { Metadata } from "next";
import { LayoutImage } from "@/components/layout-image";

export const metadata: Metadata = {
  title: "About us",
  description:
    "Becca Nena Beauty Studio is a premium beauty destination in East Legon, Accra: quality beauty essentials, luxurious hair extensions and carefully curated products.",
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
        The Becca Nena Beauty Studio is a premium beauty destination dedicated to bringing women
        quality beauty essentials, luxurious hair extensions and carefully curated products that
        make beauty and self-care an experience.
      </p>
      <p className="mt-4 max-w-xl text-brown/90">
        We believe every woman deserves to feel beautiful, confident and effortlessly elegant.
      </p>
    </main>
  );
}
