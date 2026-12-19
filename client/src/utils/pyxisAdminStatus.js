// Lightweight, shell-safe Pyxis Admin status discovery and stale-response guards.
//
// Imported statically by the dashboard layout context so ordinary dashboard
// navigation can check whether to show the Pyxis Admin link without pulling in
// any Pyxis Admin page code or loading accounts/orders data.
//
// Pure ES module (no React or Vite-only imports) so it can be unit-tested
// directly in Bun and Node.

export const PYXIS_ADMIN_STATUS_ENDPOINT = '/pyxis-admin/status';
export const PYXIS_ADMIN_STATUS_TIMEOUT_MS = 10_000;

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Strict stale-response guard for async Pyxis Admin requests.
 * Drops responses from superseded sequences, aborted requests, logged-out
 * sessions, switched accounts, or rotated tokens.
 */
export function canCommitPyxisAdminResponse({
  requestSeq,
  currentSeq,
  requestAccountKey,
  currentAccountKey,
  requestToken,
  currentToken,
  aborted = false,
} = {}) {
  if (aborted) return false;
  if (requestSeq !== currentSeq) return false;
  if (!requestAccountKey || requestAccountKey !== currentAccountKey) return false;
  if (!requestToken || requestToken !== currentToken) return false;
  return true;
}

/** Only an explicit boolean `isPyxisAdmin === true` from the server grants access. */
export function parsePyxisAdminStatus(payload) {
  return { isPyxisAdmin: payload?.isPyxisAdmin === true };
}

/**
 * Query GET /api/pyxis-admin/status for the active authenticated session.
 * Never sends an unauthenticated request (a same-origin 401 would log the user out).
 * Returns { status: 'authorized' | 'denied' | 'error', isPyxisAdmin, httpStatus, error }.
 */
export async function fetchPyxisAdminStatus({
  token,
  signal,
  buildApiUrl,
  fetchImpl = fetch,
  timeoutMs = PYXIS_ADMIN_STATUS_TIMEOUT_MS,
} = {}) {
  const cleanToken = trimString(token);
  if (!cleanToken) {
    return { status: 'denied', isPyxisAdmin: false, httpStatus: 0, error: '' };
  }
  if (typeof buildApiUrl !== 'function') {
    throw new Error('buildApiUrl is required to check Pyxis Admin status.');
  }

  const localController = new AbortController();
  let timedOut = false;
  const onParentAbort = () => localController.abort();
  if (signal?.aborted) {
    localController.abort();
  } else if (signal) {
    signal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    localController.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(buildApiUrl(PYXIS_ADMIN_STATUS_ENDPOINT), {
      method: 'GET',
      signal: localController.signal,
      headers: {
        accept: 'application/json',
        Authorization: `Bearer ${cleanToken}`,
      },
    });

    const payload = await response.json().catch(() => null);

    if (response.status === 401 || response.status === 403) {
      return {
        status: 'denied',
        isPyxisAdmin: false,
       
        httpStatus: response.status,
        error: trimString(payload?.error || payload?.message),
      };
    }

    if (!response.ok) {
      return {
        status: 'error',
        isPyxisAdmin: false,
       
        httpStatus: response.status,
        error: trimString(payload?.error || payload?.message) || `Unable to verify Pyxis Admin access (HTTP ${response.status}).`,
      };
    }

    const parsed = parsePyxisAdminStatus(payload);
    return {
      status: parsed.isPyxisAdmin ? 'authorized' : 'denied',
      isPyxisAdmin: parsed.isPyxisAdmin,
      httpStatus: response.status,
      error: '',
    };
  } catch (error) {
    if (error?.name === 'AbortError' && !timedOut) {
      throw error;
    }
    return {
      status: 'error',
      isPyxisAdmin: false,
     
      httpStatus: 0,
      error: timedOut
        ? 'Pyxis Admin status check timed out. Try again.'
        : 'Unable to reach the server to verify Pyxis Admin access.',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
