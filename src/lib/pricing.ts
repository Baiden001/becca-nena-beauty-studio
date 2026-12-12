import type { Database } from "@/types/database";

type Product = Database["public"]["Tables"]["products"]["Row"];

export function formatCedis(amount: number): string {
  return `GH₵${amount.toLocaleString("en-GH", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Shop-wide sales: a percentage off every product between two dates.
 * Ghana time is the same as UTC, so "T00:00:00Z" is midnight in Accra.
 * `end` is the moment the sale stops (the day after the last sale day).
 */
export interface StoreSale {
  name: string;
  percent: number;
  start: string;
  end: string;
  /** From when the website popup announces it ("coming soon"), before it starts. */
  announceFrom?: string;
  /** Shown on the popup card, e.g. "15 – 30 December". */
  datesLabel: string;
  /** Designed sale artwork for the popup (in /public), portrait 9:16. */
  imageUrl?: string;
}

export const STORE_SALES: StoreSale[] = [
  // Christmas sale: 20% off everything, 15 to 30 December 2026 (inclusive).
  {
    name: "Christmas Sale",
    percent: 20,
    start: "2026-12-15T00:00:00Z",
    end: "2026-12-31T00:00:00Z",
    announceFrom: "2026-12-08T00:00:00Z",
    datesLabel: "15 \u2013 30 December",
    imageUrl: "/promos/christmas-sale-2026.jpg",
  },
];

/** A sale to show in the website popup now: announced ("soon") or running ("on"). */
export function saleToAnnounce(now: number = Date.now()): { sale: StoreSale; phase: "soon" | "on"; days: number } | null {
  const DAY = 86_400_000;
  for (const sale of STORE_SALES) {
    const start = new Date(sale.start).getTime();
    const end = new Date(sale.end).getTime();
    const from = sale.announceFrom ? new Date(sale.announceFrom).getTime() : start;
    if (now >= start && now < end) return { sale, phase: "on", days: Math.ceil((end - now) / DAY) };
    if (now >= from && now < start) return { sale, phase: "soon", days: Math.ceil((start - now) / DAY) };
  }
  return null;
}

/** The shop-wide sale running right now, if any. */
export function activeStoreSale(now: number = Date.now()) {
  return (
    STORE_SALES.find((s) => new Date(s.start).getTime() <= now && now < new Date(s.end).getTime()) ?? null
  );
}

/**
 * The product's own discount (set on the product in the admin), if it is
 * live: configured AND (when dates are set) today falls inside its window.
 */
function ownSalePrice(product: Product): number | null {
  if (product.discount_type === "none" || !product.sale_price) return null;

  const now = Date.now();
  if (product.discount_start && new Date(product.discount_start).getTime() > now) return null;
  if (product.discount_end && new Date(product.discount_end).getTime() < now) return null;
  return Number(product.sale_price);
}

/**
 * What the customer pays per unit today. During a shop-wide sale the
 * customer gets whichever is cheaper: the sale price or the product's own
 * discount (they are not added together).
 */
export function currentPrice(product: Product): number {
  const regular = Number(product.regular_price);
  let price = regular;
  const own = ownSalePrice(product);
  if (own !== null && own < price) price = own;
  const sale = activeStoreSale();
  if (sale) {
    const salePrice = Math.round(regular * (1 - sale.percent / 100) * 100) / 100;
    if (salePrice < price) price = salePrice;
  }
  return price;
}

/** True when the product is cheaper than its normal price today. */
export function isDiscountActive(product: Product): boolean {
  return currentPrice(product) < Number(product.regular_price) - 0.004;
}

export function discountPercent(product: Product): number {
  if (!isDiscountActive(product)) return 0;
  return Math.round((1 - currentPrice(product) / Number(product.regular_price)) * 100);
}

export function stockLabel(status: Product["stock_status"]): string {
  switch (status) {
    case "in_stock":
      return "In stock";
    case "low_stock":
      return "Only a few left";
    case "out_of_stock":
      return "Out of stock";
  }
}
