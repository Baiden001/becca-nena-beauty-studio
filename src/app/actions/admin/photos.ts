"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentStaff } from "@/lib/supabase/require-staff";

export interface ProductPhoto {
  id: string;
  productId: string;
  productName: string;
  url: string;
}

async function catalogStaff() {
  const staff = await getCurrentStaff();
  return staff && (staff.role === "owner_admin" || staff.role === "sales_staff") ? staff : null;
}

/** Every product photo, for the "Optimise photos" tool. */
export async function listProductPhotos(): Promise<{ ok: boolean; photos: ProductPhoto[]; error?: string }> {
  if (!(await catalogStaff())) return { ok: false, photos: [], error: "Not allowed." };
  const supabase = createAdminClient();
  const photos: ProductPhoto[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await supabase
      .from("product_images")
      .select("id, product_id, image_url, products(name)")
      .order("product_id")
      .order("display_order")
      .range(from, from + 999);
    if (error) return { ok: false, photos: [], error: error.message };
    for (const r of data ?? []) {
      photos.push({
        id: r.id,
        productId: r.product_id,
        productName: (r.products as unknown as { name: string } | null)?.name ?? "Product",
        url: r.image_url,
      });
    }
    if (!data || data.length < 1000) break;
  }
  return { ok: true, photos };
}

/**
 * Points a product photo at its smaller copy. Only switches if the photo
 * still has the old address (nobody changed it in the meantime), so the
 * product is never left pointing at a missing file.
 */
export async function replaceProductPhoto(input: {
  id: string;
  oldUrl: string;
  newUrl: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!(await catalogStaff())) return { ok: false, error: "Not allowed." };
  if (!/^https:\/\/[^/]+\.supabase\.co\/storage\/v1\/object\/public\/product-images\//.test(input.newUrl)) {
    return { ok: false, error: "Unexpected photo address." };
  }
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("product_images")
    .update({ image_url: input.newUrl })
    .eq("id", input.id)
    .eq("image_url", input.oldUrl)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!data?.length) return { ok: false, error: "The photo changed while optimising; skipped." };
  revalidatePath("/shop");
  revalidatePath("/");
  return { ok: true };
}
