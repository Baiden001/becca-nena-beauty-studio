/** Link to chat with the shop on WhatsApp (used on the storefront). */
export function waLink(message: string): string {
  const number = process.env.NEXT_PUBLIC_WHATSAPP_NUMBER || "";
  const params = new URLSearchParams({ text: message });
  return `https://wa.me/${number}?${params.toString()}`;
}

/** Ghana numbers are usually saved as 024xxxxxxx. WhatsApp links need 233xxxxxxxxx. */
export function whatsappDigits(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 9) return null;
  if (digits.startsWith("233")) return digits;
  if (digits.startsWith("0")) return `233${digits.slice(1)}`;
  if (digits.length === 9) return `233${digits}`;
  return digits;
}

/** Link that opens a chat with a customer's own WhatsApp number (null if the number is unusable). */
export function customerWaLink(number: string | null | undefined, message: string): string | null {
  const digits = whatsappDigits(number);
  if (!digits) return null;
  return `https://wa.me/${digits}?${new URLSearchParams({ text: message }).toString()}`;
}
