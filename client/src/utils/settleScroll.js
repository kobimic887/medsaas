// Pages fill in after they open (lists load, chunks arrive), so one scroll at
// mount lands in the wrong place. Repeat `align` while the page keeps growing,
// and stop for good as soon as the reader scrolls, types or presses anything.
const READER_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"];

export function settleScroll(align, { timeout = 4000 } = {}) {
  align();
  if (typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(() => align());
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
    for (const name of READER_EVENTS) window.removeEventListener(name, stop, true);
  };
  const timer = window.setTimeout(stop, timeout);
  for (const name of READER_EVENTS) window.addEventListener(name, stop, { capture: true, passive: true });
  observer.observe(document.body);
  return stop;
}

/** Where a navigation should put the page, or null to leave the scroll alone. */
export function routeScrollTarget({ samePage, navigationType, saved, hash = "" }) {
  if (samePage) return null;
  if (navigationType === "POP") return saved ?? 0;
  return hash ? null : 0;
}
