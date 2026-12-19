// Lightweight shell-safe helpers for the Spotlight Command Palette.
//
// Imported statically by the dashboard navbar and auth cleanup paths, so this
// module stays tiny with zero UI or chemistry dependencies.
//
// Privacy rule: persistent recents store ONLY allow-listed static dashboard
// page paths (e.g. "/dashboard/controlpanel"). Saved set names, project names,
// search queries, SMILES, notes, and user identifiers are NEVER written here.

export const RECENT_PAGES_STORAGE_KEY = 'pyxis.commandPalette.recentPages.v1';
export const MAX_RECENT_PAGES = 5;

export const HOME_FOCUS_EVENT = 'pyxis:focus-home-search';
export const WORKSPACE_CHANGED_EVENT = 'pyxis:workspace-changed';

export const KNOWN_PAGE_PATHS = new Set([
  '/dashboard/simulation',
  '/dashboard/controlpanel',
  '/dashboard/link-fragments',
  '/dashboard/molstar3d',
  '/dashboard/moleculeviewer',
  '/dashboard/generate-molecules',
  '/dashboard/protein-folding',
  '/dashboard/deep-similarity',
  '/dashboard/literature',
  '/dashboard/compound-orders',
  '/dashboard/paid-plans',
  '/dashboard/company-admin',
  '/dashboard/pyxis-admin',
]);

export function normalizeDashboardPath(pathname) {
  if (typeof pathname !== 'string') return '';
  const withoutQuery = pathname.split(/[?#]/, 1)[0].trim();
  const trimmed = withoutQuery.length > 1 ? withoutQuery.replace(/\/+$/, '') : withoutQuery;
  return trimmed === '/dashboard' ? '/dashboard/simulation' : trimmed;
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
}

/** Read validated static page paths from storage (never throws, drops unknown/private values). */
export function readRecentPagePaths(storage) {
  const target = resolveStorage(storage);
  if (!target || typeof target.getItem !== 'function') return [];
  try {
    const raw = target.getItem(RECENT_PAGES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const valid = [];
    for (const entry of parsed) {
      if (typeof entry !== 'string') continue;
      // Reject anything containing query strings, hashes, or non-allowlisted routes.
      if (entry.includes('?') || entry.includes('#')) continue;
      const normalized = normalizeDashboardPath(entry);
      if (!KNOWN_PAGE_PATHS.has(normalized) || seen.has(normalized)) continue;
      seen.add(normalized);
      valid.push(normalized);
      if (valid.length >= MAX_RECENT_PAGES) break;
    }
    return valid;
  } catch {
    return [];
  }
}

/** Record an allow-listed static page path visit in persistent recents. */
export function recordRecentPagePath(pathname, storage) {
  const normalized = normalizeDashboardPath(pathname);
  if (!KNOWN_PAGE_PATHS.has(normalized)) return readRecentPagePaths(storage);
  const target = resolveStorage(storage);
  const next = [normalized, ...readRecentPagePaths(target).filter((path) => path !== normalized)].slice(0, MAX_RECENT_PAGES);
  if (target && typeof target.setItem === 'function') {
    try {
      target.setItem(RECENT_PAGES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Restricted browser storage modes can reject writes; ignore safely.
    }
  }
  return next;
}

/** Clear persistent recent destinations on logout, 401 expiry, or account switch. */
export function clearCommandPaletteStorage(storage) {
  const target = resolveStorage(storage);
  if (!target || typeof target.removeItem !== 'function') return;
  try {
    target.removeItem(RECENT_PAGES_STORAGE_KEY);
  } catch {
    // Ignore restricted storage errors.
  }
}

// One-shot Home query-input focus request, consumed when Home is active.
let queuedHomeFocus = false;
export function queueHomeSearchFocus() {
  queuedHomeFocus = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(HOME_FOCUS_EVENT));
  }
}

export function takeQueuedHomeSearchFocus() {
  const pending = queuedHomeFocus;
  queuedHomeFocus = false;
  return pending;
}

/** True when the event originates from an editable control or another dialog/modal. */
export function isEditableOrModalTarget(target, activePaletteElement = null) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable) return true;
  if (typeof target.closest === 'function') {
    const match = target.closest(
      'input, textarea, select, [contenteditable], [role="dialog"], [role="alertdialog"], dialog'
    );
    if (match && (!activePaletteElement || !activePaletteElement.contains(match))) {
      return true;
    }
  }
  return false;
}

/**
 * Decide whether a global keydown event should open or close the command palette.
 * Protects IME composition, editable fields, modifier combos, and other dialogs.
 */
export function shouldHandleCommandPaletteShortcut(
  event,
  { isOpen = false, hasOtherModal = false, paletteElement = null } = {}
) {
  if (!event || event.defaultPrevented) return null;
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.key === 'Escape' && isOpen) return 'close';
  if (event.repeat || event.altKey || event.shiftKey) return null;
  if (!(event.metaKey || event.ctrlKey)) return null;
  if (String(event.key || '').toLowerCase() !== 'k') return null;
  if (!isOpen) {
    if (hasOtherModal) return null;
    if (isEditableOrModalTarget(event.target, paletteElement)) return null;
    return 'open';
  }
  return 'close';
}

export function isMacLikePlatform(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const hint = `${nav?.userAgentData?.platform || ''} ${nav?.platform || ''} ${nav?.userAgent || ''}`;
  return /mac|iphone|ipad|ipod/i.test(hint);
}
