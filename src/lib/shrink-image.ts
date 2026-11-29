"use client";

// Shrinks product photos in the browser, so the shop serves web-sized pictures
// without needing an image service. Used when uploading and by the
// "Optimise photos" tool in the admin.

/** Longest side of a product photo after shrinking: sharp on phones and big screens. */
export const MAX_SIDE = 1600;

/**
 * Shrinks a photo in the browser before upload (longest side 1600px, WebP,
 * transparency kept), so the shop loads quickly without an image service.
 * Falls back to the original file if the browser can't do it.
 */
export async function shrinkImage(file: Blob & { name?: string }): Promise<{ blob: Blob; ext: string }> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const toBlob = (type: string, quality: number) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    const webp = await toBlob("image/webp", 0.85);
    if (webp && webp.type === "image/webp") {
      return webp.size < file.size || scale < 1 ? { blob: webp, ext: "webp" } : { blob: file, ext: (file.name ?? "").split(".").pop() || "jpg" };
    }
    // Older browsers without WebP: JPEG (loses transparency, fine for product photos).
    const jpeg = await toBlob("image/jpeg", 0.85);
    if (jpeg && (jpeg.size < file.size || scale < 1)) return { blob: jpeg, ext: "jpg" };
  } catch {
    /* use the original below */
  }
  return { blob: file, ext: (file.name ?? "").split(".").pop() || "jpg" };
}
