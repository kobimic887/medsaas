// Where to go after sign-in. `next` arrives in the URL, so anyone can write it:
// it is an allowlist of in-app dashboard pages, not a cleaned-up URL.

export const DEFAULT_RETURN_PATH = '/dashboard/simulation';
export const RETURN_PATH_PARAM = 'next';
const SIGN_IN_PATH = '/auth/sign-in';
const MAX_LENGTH = 2048;

// Exactly /dashboard/<page>. Every dashboard route has one plain segment, so
// "//host", "..", "%2f", "\" and deeper paths all fail without being decoded.
const DASHBOARD_PAGE = /^\/dashboard\/([A-Za-z0-9_-]+)\/?$/;
// The printable ASCII a browser leaves in location.search, minus the backslash.
const SAFE_QUERY = /^[\x21-\x5b\x5d-\x7e]*$/;

/** `value` when it is an app-level /dashboard/ path (no /staging base), else Home. */
export function safeReturnPath(value) {
  if (typeof value !== 'string' || value.length > MAX_LENGTH) return DEFAULT_RETURN_PATH;
  const [withoutHash] = value.split('#', 1);
  const queryAt = withoutHash.indexOf('?');
  const path = queryAt < 0 ? withoutHash : withoutHash.slice(0, queryAt);
  const query = queryAt < 0 ? '' : withoutHash.slice(queryAt + 1);
  const page = DASHBOARD_PAGE.exec(path)?.[1];
  if (!page || !SAFE_QUERY.test(query)) return DEFAULT_RETURN_PATH;
  // Only the order page still needs Stripe's session after sign-in, to confirm
  // the payment. Elsewhere it is a leftover that should not travel further.
  const kept = page === 'compound-orders'
    ? query
    : query.split('&').filter((part) => !/^session_id(=|$)/.test(part)).join('&');
  return kept ? `${path}?${kept}` : path;
}

/** Destination carried by the sign-in page's own query string. */
export function returnPathFromSearch(search) {
  return safeReturnPath(new URLSearchParams(search || '').get(RETURN_PATH_PARAM));
}

/** App-level sign-in path that remembers the page the user was on, unless it is Home. */
export function signInPathFor({ pathname = '', search = '' } = {}) {
  const next = safeReturnPath(`${pathname}${search || ''}`);
  return next === DEFAULT_RETURN_PATH
    ? SIGN_IN_PATH
    : `${SIGN_IN_PATH}?${RETURN_PATH_PARAM}=${encodeURIComponent(next)}`;
}
