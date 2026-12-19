export const RESULT_BASELINE_STORAGE_KEY = 'pyxis.home.comparisonBaseline.v1';

// Pinned comparison baselines hold compound codes and computed property metrics
// from the signed-in account's results, so sign-out, 401 expiry, and account
// switches must clear them. Report drafts stay in component state only and are
// never written to localStorage or sessionStorage.
export function clearResultViewStorage(storage) {
  const target = storage ?? (typeof globalThis.sessionStorage !== 'undefined' ? globalThis.sessionStorage : null);
  if (!target || typeof target.removeItem !== 'function') return;
  try {
    target.removeItem(RESULT_BASELINE_STORAGE_KEY);
  } catch {
    // sessionStorage can throw in restricted browser modes; ignore safely.
  }
}
