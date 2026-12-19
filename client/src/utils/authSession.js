// Pure client auth session identity, staging-aware cross-tab storage event
// detection, and token-scoped `/api/validate-token` deduplication.
//
// Zero React/DOM dependency so every transition (cross-tab logout/switch,
// staging isolation, 200 valid:false cleanup, 5xx/offline resilience, and
// role-sensitive revalidation) is directly testable in Bun/Node.

import { matchStorageEventKey } from './storageNamespace.js';

export const USER_STORAGE_KEY = 'user_info';
export const ACCESS_TOKEN_KEY = 'access_token';
export const AUTH_TOKEN_KEY = 'auth_token';
export const LEGACY_USER_KEY = 'user';

export const AUTH_STORAGE_KEYS = new Set([
  USER_STORAGE_KEY,
  ACCESS_TOKEN_KEY,
  AUTH_TOKEN_KEY,
]);

export const VALIDATE_TOKEN_TIMEOUT_MS = 15_000;
export const TOKEN_VALIDATION_TTL_MS = 30_000;
const TOKEN_EXPIRY_SKEW_MS = 10_000;

/**
 * Decode a JWT payload without verifying the signature (client-side only — used
 * to check `exp` and cross-tab user/token consistency before mounting authed UI).
 */
export function decodeTokenPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** True when `token` is a JWT whose `exp` is sufficiently in the future. */
export function isTokenUnexpired(token, now = Date.now()) {
  const payload = decodeTokenPayload(token);
  if (!payload || typeof payload.exp !== 'number') return false;
  return payload.exp * 1000 > now + TOKEN_EXPIRY_SKEW_MS;
}

/** Deterministic non-secret fingerprint so React keys change across token rotations without exposing the JWT. */
export function tokenFingerprint(token) {
  if (!token || typeof token !== 'string') return '';
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/**
 * Stable account identity across user, company, and demo/live mode.
 * Prefers `username` (then `email`, and only falls back to `_id`/`id`/`userId`
 * when neither is present) so metadata enrichment from `/api/validate-token`
 * (which returns Mongo `_id` absent on `/api/signin`, `/api/signup`, and
 * `/api/demo-session`) keeps `accountKey` and `sessionKey` stable on fresh login.
 */
export function accountIdentityOf(user) {
  if (!user || typeof user !== 'object') return '';
  const principal = String(user.username || user.email || user.id || user._id || user.userId || '').trim();
  const companyId = String(user.companyId || '').trim();
  const mode = user.demo ? 'demo' : 'live';
  if (!principal) return '';
  return `${principal}::${companyId}::${mode}`;
}

export function sessionKeyFor(user, token) {
  const accountKey = accountIdentityOf(user);
  const fp = tokenFingerprint(token);
  if (!accountKey || !fp) return '';
  return `${accountKey}::${fp}`;
}

export function isSameAccount(previousUser, nextUser) {
  const previousKey = accountIdentityOf(previousUser);
  const nextKey = accountIdentityOf(nextUser);
  return Boolean(previousKey && nextKey && previousKey === nextKey);
}

/**
 * Guard against torn cross-tab writes when another tab updates `user_info` and
 * `access_token` in separate localStorage operations.
 * Server tokens omit `demo` for normal signin/signup and set `demo: true` for
 * demo sessions, so demo mode is compared as a boolean on both sides.
 */
export function isUserMatchingToken(user, token) {
  if (!user || typeof user !== 'object' || !token) return false;
  const payload = decodeTokenPayload(token);
  if (!payload) return false;
  if (payload.username && user.username && payload.username !== user.username) return false;
  if (
    Object.hasOwn(payload, 'companyId')
    && Object.hasOwn(user, 'companyId')
    && (payload.companyId || null) !== (user.companyId || null)
  ) {
    return false;
  }
  if (Boolean(payload.demo) !== Boolean(user.demo)) {
    return false;
  }
  return true;
}

export function getStoredTokenFrom(storage = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    return storage.getItem(ACCESS_TOKEN_KEY) || storage.getItem(AUTH_TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

export function getStoredUserFrom(storage = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  let raw = null;
  try {
    raw = storage.getItem(USER_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Read and validate the current stored auth session snapshot from localStorage. */
export function readStoredAuthSession(
  storage = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null,
  now = Date.now()
) {
  const empty = {
    authenticated: false,
    user: null,
    token: null,
    accountKey: '',
    sessionKey: '',
    torn: false,
    hasStaleKeys: false,
  };
  if (!storage || typeof storage.getItem !== 'function') return empty;

  let rawUser = null;
  let accessToken = null;
  let authToken = null;
  try {
    rawUser = storage.getItem(USER_STORAGE_KEY);
    accessToken = storage.getItem(ACCESS_TOKEN_KEY);
    authToken = storage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return empty;
  }

  const token = accessToken || authToken || null;
  let user = null;
  if (rawUser) {
    try {
      const parsed = JSON.parse(rawUser);
      if (parsed && typeof parsed === 'object') user = parsed;
    } catch {
      user = null;
    }
  }

  const unexpired = Boolean(token && isTokenUnexpired(token, now));
  if (user && unexpired) {
    if (!isUserMatchingToken(user, token)) {
      return { ...empty, torn: true };
    }
    const accountKey = accountIdentityOf(user);
    const sessionKey = sessionKeyFor(user, token);
    if (accountKey && sessionKey) {
      return {
        authenticated: true,
        user,
        token,
        accountKey,
        sessionKey,
        torn: false,
        hasStaleKeys: false,
      };
    }
  }

  const hasStaleKeys = Boolean(rawUser || accessToken || authToken);
  return { ...empty, hasStaleKeys };
}

/** True when a browser `storage` event affects auth keys in the active environment. */
export function isAuthStorageEvent(
  event,
  { isStaging = false, targetStorage = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null } = {}
) {
  if (!event || typeof event !== 'object') return false;
  if (event.storageArea && targetStorage && event.storageArea !== targetStorage) return false;
  return matchStorageEventKey(event.key, AUTH_STORAGE_KEYS, { isStaging });
}

/** Role-sensitive and credit-sensitive routes always bypass the short validation TTL. */
export function isRoleSensitivePath(pathname) {
  if (typeof pathname !== 'string') return false;
  const trimmed = pathname.split(/[?#]/, 1)[0].replace(/\/+$/, '');
  const normalized = trimmed.startsWith('/staging/') ? trimmed.slice('/staging'.length) : trimmed;
  return normalized === '/dashboard/company-admin' || normalized === '/dashboard/paid-plans';
}

/**
 * Classify `/api/validate-token` HTTP outcomes:
 *   - 200 `{ valid: true }`  -> valid (update live user/role/tokens)
 *   - 200 `{ valid: false }` or 401 -> invalid (clear session + sign out)
 *   - 5xx / 429 / malformed / other non-session errors -> transient-error
 *     (preserve session; never sign out or trigger GuestOnly redirect storm)
 */
export function classifyValidateTokenResponse({ status, ok, body }) {
  if (status === 401) return { status: 'invalid', reason: 'unauthorized' };
  if (status === 0 || status >= 500 || status === 429) {
    return { status: 'transient-error', httpStatus: status };
  }
  if (ok) {
    if (!body || typeof body !== 'object') {
      return { status: 'transient-error', reason: 'malformed-body' };
    }
    if (body.valid === false) {
      return { status: 'invalid', reason: body.error || 'invalid-token' };
    }
    if (body.valid === true) {
      return {
        status: 'valid',
        user: body.user && typeof body.user === 'object' ? body.user : null,
      };
    }
    return { status: 'transient-error', reason: 'malformed-body' };
  }
  return { status: 'transient-error', httpStatus: status };
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve({ status: 'aborted' });
  return new Promise((resolve) => {
    const onAbort = () => resolve({ status: 'aborted' });
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then((result) => {
      signal.removeEventListener('abort', onAbort);
      resolve(signal.aborted ? { status: 'aborted' } : result);
    });
  });
}

/**
 * Create a token-scoped `/api/validate-token` coordinator:
 *  - deduplicates concurrent in-flight validations for the same token,
 *  - caches verified successes for `ttlMs` on non-role-sensitive routes,
 *  - never caches transient errors (offline/timeout/5xx) or invalid outcomes,
 *  - never serves a cached or in-flight result across different tokens,
 *  - enforces a hard per-request timeout so hanging networks never wedge state.
 */
export function createTokenValidator({
  fetchImpl = (...args) => globalThis.fetch(...args),
  url,
  timeoutMs = VALIDATE_TOKEN_TIMEOUT_MS,
  ttlMs = TOKEN_VALIDATION_TTL_MS,
  now = () => Date.now(),
} = {}) {
  let inFlight = null;
  let lastValid = null;

  const reset = () => {
    if (inFlight) {
      clearTimeout(inFlight.timer);
      inFlight.controller.abort();
      inFlight = null;
    }
    lastValid = null;
  };

  const validate = ({ token, force = false, signal, requestUrl = url } = {}) => {
    if (!token) return Promise.resolve({ status: 'invalid', reason: 'missing-token' });
    if (signal?.aborted) return Promise.resolve({ status: 'aborted' });

    if (
      !force
      && lastValid
      && lastValid.token === token
      && now() - lastValid.validatedAt < ttlMs
    ) {
      return Promise.resolve({ status: 'valid', user: lastValid.user, cached: true });
    }

    if (inFlight && inFlight.token !== token) {
      clearTimeout(inFlight.timer);
      inFlight.controller.abort();
      inFlight = null;
    }

    if (!inFlight) {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      const entry = { token, controller, timer, promise: null };
      entry.promise = (async () => {
        try {
          const response = await fetchImpl(requestUrl, {
            method: 'POST',
            signal: controller.signal,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
          });
          const body = await response.json().catch(() => null);
          const outcome = classifyValidateTokenResponse({
            status: response.status,
            ok: response.ok,
            body,
          });
          if (outcome.status === 'valid') {
            lastValid = { token, user: outcome.user, validatedAt: now() };
          } else if (outcome.status === 'invalid' && lastValid?.token === token) {
            lastValid = null;
          }
          return outcome;
        } catch (error) {
          if (timedOut) return { status: 'transient-error', reason: 'timeout' };
          if (error?.name === 'AbortError') return { status: 'aborted' };
          return { status: 'transient-error', reason: 'network' };
        } finally {
          clearTimeout(timer);
          if (inFlight === entry) inFlight = null;
        }
      })();
      inFlight = entry;
    }

    return waitWithSignal(inFlight.promise, signal);
  };

  return { validate, reset };
}

const defaultTokenValidator = createTokenValidator();

export function validateSessionToken({ token, force = false, signal, requestUrl }) {
  return defaultTokenValidator.validate({ token, force, signal, requestUrl });
}

export function resetTokenValidationCache() {
  defaultTokenValidator.reset();
}
