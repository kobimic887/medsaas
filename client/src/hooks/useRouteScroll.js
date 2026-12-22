import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { routeScrollTarget, settleScroll } from "@/utils/settleScroll";

// Bootstrap makes every scroll smooth; a page change must not glide.
const scrollInstantly = (top) => window.scrollTo({ top, behavior: "instant" });
const LEFT_AT = "pyxis-left-at";

function takeLeftAt(pathname) {
  try {
    const [path, y] = JSON.parse(sessionStorage.getItem(LEFT_AT) || "[]");
    sessionStorage.removeItem(LEFT_AT);
    // Typing an address or following a link opens at the top; only a reload or
    // Back/Forward returns to the old place.
    const type = performance.getEntriesByType("navigation")[0]?.type;
    return path === pathname && (type === "reload" || type === "back_forward") ? y : 0;
  } catch {
    return 0;
  }
}

/**
 * Open every page at its top, and return to the old position on Back/Forward.
 * Without this a page inherited the scroll of the one before it: opening a run
 * from the bottom of History on a phone started halfway down the results.
 *
 * Positions live in memory only, so they end with the layout (and the session).
 */
export function useRouteScroll() {
  const { key, pathname, hash } = useLocation();
  const navigationType = useNavigationType();
  const positions = useRef(new Map());
  const current = useRef({ key, pathname });

  useEffect(() => {
    // The browser restores too early, before the page has its content. A reload,
    // or a return from an outside site, reads the position left for this tab.
    const history = window.history;
    history.scrollRestoration = "manual";
    const remember = () => positions.current.set(current.current.key, window.scrollY);
    const keep = () => {
      try { sessionStorage.setItem(LEFT_AT, JSON.stringify([window.location.pathname, window.scrollY])); } catch { /* storage is off */ }
    };
    window.addEventListener("scroll", remember, { passive: true });
    window.addEventListener("pagehide", keep);
    const left = takeLeftAt(window.location.pathname);
    const stop = left > 0 ? settleScroll(() => scrollInstantly(left)) : undefined;
    return () => {
      stop?.();
      history.scrollRestoration = "auto";
      window.removeEventListener("scroll", remember);
      window.removeEventListener("pagehide", keep);
    };
  }, []);

  useLayoutEffect(() => {
    const samePage = current.current.pathname === pathname;
    const target = routeScrollTarget({ samePage, navigationType, saved: positions.current.get(key), hash });
    // A filter or focus change on the same page keeps the reader where they are.
    if (samePage && !positions.current.has(key)) positions.current.set(key, window.scrollY);
    current.current = { key, pathname };
    if (target === null) return undefined;
    if (target === 0) {
      scrollInstantly(0);
      return undefined;
    }
    return settleScroll(() => scrollInstantly(target));
  }, [key, pathname, hash, navigationType]);
}
