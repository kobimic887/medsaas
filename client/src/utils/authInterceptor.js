// LANDMINE: same-origin 401 = dead session ONLY. This wrapper logs the user
// out and hard-redirects to sign-in. Do not return 401 for authorization
// (use 403), validation (400), or upstream credential failure (502).
//
// All API calls use raw `fetch` with a bearer token. Rather than retrofit
// ~20 call sites, we wrap window.fetch once at bootstrap.
//
// Hard redirect (window.location), not router navigate(): a full reload
// tears down every mounted dashboard page and stops the retry/replaceState
// storm an expired token triggers. A soft nav would leave components racing.

import { clearAuthStorage } from './constants.js';
import { APP_BASE_PATH } from './appEnv.js';
import { signInPathFor } from './returnPath.js';
import {
  AUTH_TOKEN_KEY,
  accountIdentityOf,
  decodeTokenPayload,
  getStoredTokenFrom,
  getStoredUserFrom,
  isUserMatchingToken,
} from './authSession.js';

export const OFFLINE_MESSAGE = 'Could not reach the server. Check your connection and try again.';

// The browser path includes the build base (e.g. "/staging/auth/sign-in");
// compare the app-level path instead so the guard works on both builds.
export function appPathname(pathname, basePath = APP_BASE_PATH) {
  if (!basePath) return pathname;
  return pathname.startsWith(basePath)
    ? pathname.slice(basePath.length) || '/'
    : pathname;
}

// Resolve the request URL from fetch's polymorphic first arg (string | URL | Request).
export function requestUrl(input) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input.url === 'string') return input.url; // Request object
  return '';
}

// Only act on requests to our own origin. Relative URLs ("/staging/api/...")
// are same-origin by definition (except protocol-relative "//other.host/...");
// absolute URLs are checked against location.origin so a 401 from Stripe/etc.
// can never log the user out.
export function isSameOrigin(url, locationObj = typeof window !== 'undefined' ? window.location : null) {
  if (!url || !locationObj) return false;
  if (url.startsWith('/') && !url.startsWith('//')) return true;
  try {
    return new URL(url, locationObj.href).origin === locationObj.origin;
  } catch {
    return false;
  }
}

function readHeaderValue(headersInit, targetName) {
  if (!headersInit) return null;
  const lowerTarget = targetName.toLowerCase();
  if (typeof headersInit.get === 'function') {
    try {
      return headersInit.get(targetName);
    } catch {
      return null;
    }
  }
  if (typeof Headers === 'function') {
    try {
      return new Headers(headersInit).get(targetName);
    } catch {
      // Fall through to manual lookup for non-standard header shapes.
    }
  }
  if (Array.isArray(headersInit)) {
    let found = null;
    for (let i = 0; i < headersInit.length; i += 1) {
      const entry = headersInit[i];
      if (Array.isArray(entry) && String(entry[0]).toLowerCase() === lowerTarget) {
        found = entry[1] == null ? '' : String(entry[1]);
      }
    }
    return found;
  }
  if (typeof headersInit === 'object') {
    for (const [key, value] of Object.entries(headersInit)) {
      if (key.toLowerCase() === lowerTarget) {
        return value == null ? null : String(value);
      }
    }
  }
  return null;
}

/**
 * Extract the effective Authorization header per Fetch Request + init rules:
 * when `init.headers` is provided (not `undefined`), it completely replaces
 * `input.headers` (even when `init.headers` is `{}` or an empty `Headers`).
 */
export function extractRequestAuth(input, init) {
  const hasInitHeaders = Boolean(init && typeof init === 'object' && init.headers !== undefined);
  const effectiveHeaders = hasInitHeaders
    ? init.headers
    : (input && typeof input === 'object' && input.headers ? input.headers : null);
  const raw = readHeaderValue(effectiveHeaders, 'authorization');
  if (!raw || typeof raw !== 'string') {
    return { kind: 'none', token: null, raw: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: 'none', token: null, raw: null };
  }
  const bearerMatch = /^bearer\s+(.+)$/i.exec(trimmed);
  if (bearerMatch) {
    const token = bearerMatch[1].trim();
    if (token) return { kind: 'bearer', token, raw: trimmed };
  }
  return { kind: 'other', token: null, raw: trimmed };
}

function safeGetItem(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function readAuthStorageSnapshot(
  storage = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null
) {
  const token = getStoredTokenFrom(storage);
  const authToken = safeGetItem(storage, AUTH_TOKEN_KEY);
  const user = getStoredUserFrom(storage);
  const accountKey = accountIdentityOf(user);
  const payload = token ? decodeTokenPayload(token) : null;
  const userTokenMismatch = Boolean(user && token && payload && !isUserMatchingToken(user, token));
  const userWithoutToken = Boolean(user && !token);
  return {
    token,
    authToken,
    user,
    accountKey,
    torn: userTokenMismatch || userWithoutToken,
  };
}

/**
 * Decide whether a same-origin 401 still belongs to the active browser session.
 * Rejects stale 401s from a previous token/account or during a mid-login torn
 * write across tabs, while preserving logout on genuine active-session 401s
 * (including bare/unauthenticated or non-Bearer same-origin 401s when the
 * session has not changed).
 */
export function shouldHandleAuthFailure({ requestAuth, startedSnapshot, currentSnapshot }) {
  if (!currentSnapshot) return false;

  // Never wipe storage while another tab is mid-login with torn user_info/token keys.
  if (currentSnapshot.torn) return false;

  // Protect against reverse-order mid-login writes where auth_token was updated first.
  if (
    startedSnapshot
    && currentSnapshot.authToken
    && currentSnapshot.authToken !== startedSnapshot.authToken
  ) {
    return false;
  }

  if (requestAuth?.kind === 'bearer' && requestAuth.token) {
    // Only log out if the failed bearer token is still the active stored token.
    if (!currentSnapshot.token || currentSnapshot.token !== requestAuth.token) {
      return false;
    }
    // Guard against a torn write where user_info already switched to another account
    // before access_token was overwritten (even for non-JWT tokens in synthetic tests).
    if (
      startedSnapshot?.accountKey
      && currentSnapshot.accountKey
      && startedSnapshot.accountKey !== currentSnapshot.accountKey
    ) {
      return false;
    }
    const reqPayload = decodeTokenPayload(requestAuth.token);
    if (reqPayload && currentSnapshot.user && !isUserMatchingToken(currentSnapshot.user, requestAuth.token)) {
      return false;
    }
    return true;
  }

  // Non-Bearer or bare same-origin requests: preserve current 401 logout semantics
  // unless another tab switched sessions, rotated tokens, or logged in while in flight.
  if (startedSnapshot) {
    if (currentSnapshot.token !== startedSnapshot.token) return false;
    if (
      startedSnapshot.accountKey
      && currentSnapshot.accountKey
      && startedSnapshot.accountKey !== currentSnapshot.accountKey
    ) {
      return false;
    }
    if (!startedSnapshot.accountKey && currentSnapshot.accountKey) return false;
  }
  return true;
}

export function createAuthFetch({
  originalFetch,
  getLocation = () => (typeof window !== 'undefined' ? window.location : null),
  getStorage = () => (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null),
  basePath = APP_BASE_PATH,
  onClearAuth = clearAuthStorage,
  onRedirect = (path) => {
    const loc = getLocation();
    if (loc) loc.href = path;
  },
} = {}) {
  let isRedirecting = false;

  const handleAuthFailure = (requestAuth, startedSnapshot) => {
    // Guard: /activity and /simulation-logs (and others) can 401 concurrently —
    // we want a single redirect, not one per failed request.
    if (isRedirecting) return false;
    const loc = getLocation();
    // Never bounce while already on an auth page (avoids a redirect loop and
    // avoids reacting to a 401 from the login request itself).
    const pathname = loc ? appPathname(loc.pathname, basePath) : '';
    if (!loc || pathname.startsWith('/auth')) return false;
    const currentSnapshot = readAuthStorageSnapshot(getStorage());
    if (!shouldHandleAuthFailure({ requestAuth, startedSnapshot, currentSnapshot })) {
      return false;
    }
    isRedirecting = true;
    onClearAuth();
    // An expired session returns to this page after sign-in. A full page load is
    // outside the router, so the build base goes back on.
    onRedirect(`${basePath}${signInPathFor({ pathname, search: loc.search })}`);
    return true;
  };

  return async function authInterceptedFetch(input, init) {
    const url = requestUrl(input);
    const requestAuth = extractRequestAuth(input, init);
    const startedSnapshot = readAuthStorageSnapshot(getStorage());
    let response;
    try {
      response = await originalFetch(input, init);
    } catch (error) {
      // Pages show error.message, and the browser's own text ("Failed to fetch",
      // "Load failed") means nothing to a reader. Aborts are not TypeErrors.
      if (error instanceof TypeError && isSameOrigin(url, getLocation())) {
        throw new TypeError(OFFLINE_MESSAGE, { cause: error });
      }
      throw error;
    }
    // Read status only — never touch the body, or we'd consume the stream the
    // real caller needs to .json()/.text().
    if (response.status === 401 && isSameOrigin(url, getLocation())) {
      handleAuthFailure(requestAuth, startedSnapshot);
    }
    return response;
  };
}

export function installAuthInterceptor() {
  if (typeof window === 'undefined' || window.__authInterceptorInstalled) return;
  window.__authInterceptorInstalled = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = createAuthFetch({ originalFetch });
}
