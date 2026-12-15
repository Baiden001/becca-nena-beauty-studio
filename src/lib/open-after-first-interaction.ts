// Popups wait for the visitor's first scroll, tap or key press instead of a
// timer. A full-screen picture that appears on its own while the page loads
// becomes the page's "largest paint", and Google then scores the shop as
// slow. Shoppers almost always scroll within seconds, so they still see it.
const EVENTS = ["scroll", "pointerdown", "touchstart", "keydown"] as const;

export function openAfterFirstInteraction(open: () => void, delayMs = 400): () => void {
  let timer: number | undefined;
  const trigger = () => {
    remove();
    timer = window.setTimeout(open, delayMs);
  };
  const remove = () => {
    for (const event of EVENTS) window.removeEventListener(event, trigger);
  };
  for (const event of EVENTS) window.addEventListener(event, trigger, { passive: true, once: true });
  return () => {
    remove();
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
