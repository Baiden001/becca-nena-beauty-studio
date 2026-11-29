import type { Metadata } from "next";
import { requireCatalogStaff } from "@/lib/supabase/require-staff";
import { PhotoOptimiser } from "@/components/admin/photo-optimiser";

export const metadata: Metadata = { title: "Optimise photos" };

export default async function OptimisePhotosPage() {
  await requireCatalogStaff();
  return (
    <div className="max-w-3xl">
      <p className="eyebrow">Products</p>
      <h1 className="font-serif text-2xl text-brown">Optimise product photos</h1>
      <div className="mt-5">
        <PhotoOptimiser />
      </div>
    </div>
  );
}
