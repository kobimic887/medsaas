// API Configuration Constants
import {
  getApiBaseUrl,
  API_HOSTNAME as RESOLVED_API_HOSTNAME,
  API_PORT as RESOLVED_API_PORT,
} from './api.js';
import {
  ACCESS_TOKEN_KEY,
  AUTH_TOKEN_KEY,
  LEGACY_USER_KEY,
  USER_STORAGE_KEY,
  decodeTokenPayload,
  getStoredTokenFrom,
  isTokenUnexpired,
  resetTokenValidationCache,
} from './authSession.js';
import { IS_STAGING_BUILD } from './appEnv.js';
import { scopedStorageKey } from './storageNamespace.js';
import { clearCommandPaletteStorage, takeQueuedHomeSearchFocus } from './commandPaletteStorage.js';
import { clearResultViewStorage } from './resultViewStorage.js';
import { clearSessionHandoffQueues } from './sessionQueues.js';
import { clearViewerHandoffFlag, clearViewerStorage } from './viewerStorage.js';

export { decodeTokenPayload };

// Utility function to check if running on localhost
export const isLocalhost = () => {
  return window.location.hostname === 'localhost' || 
         window.location.hostname === '127.0.0.1' || 
         window.location.hostname === '::1';
};

// Utility function to get auth token
export const getAuthToken = () => {
  return getStoredTokenFrom();
};

// True if a token exists and its `exp` is in the future (with a small skew margin).
export const hasValidToken = () => {
  return isTokenUnexpired(getAuthToken());
};

// Clear per-tab private state (sessionStorage + in-memory handoff queues + validation
// cache) without touching shared localStorage. Used when another tab switches accounts.
export const clearTabPrivateStorage = () => {
  clearViewerHandoffFlag();
  clearResultViewStorage();
  clearSessionHandoffQueues();
  takeQueuedHomeSearchFocus();
  resetTokenValidationCache();
};

// Clear all client storage scoped to an authenticated session (viewer bundles,
// command palette recents, pinned comparison baselines, handoff queues, and
// token validation cache). Viewer TTL expiry calls clearViewerStorage() directly
// and never runs this.
export const clearSessionClientStorage = () => {
  clearViewerStorage();
  clearCommandPaletteStorage();
  try {
    localStorage.removeItem('moleculeCart');
    localStorage.removeItem('compoundCheckoutAttempt');
    // Storage.key returns raw names even when staging wraps removeItem.
    const prefix = scopedStorageKey('compoundOrderCart:', IS_STAGING_BUILD);
    const snapshots = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) snapshots.push(key.slice(prefix.length));
    }
    for (const id of snapshots) localStorage.removeItem(`compoundOrderCart:${id}`);
  } catch {
    // Restricted browser storage must not prevent logout.
  }
  clearTabPrivateStorage();
};

// Remove every auth-related key. Mirrors AuthContext.logout() for use outside React.
// Removing `user_info` first lets other tabs detect logout on the very first storage event.
export const clearAuthStorage = () => {
  clearSessionClientStorage();
  try {
    localStorage.removeItem(USER_STORAGE_KEY);
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(LEGACY_USER_KEY);
  } catch {
    // Ignore restricted browser storage errors.
  }
};

export const API_CONFIG = {
  hostname: RESOLVED_API_HOSTNAME,
  port: RESOLVED_API_PORT,
  
  // Helper function to build API URLs using the existing api utility
  buildApiUrl: (endpoint) => {
    const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const base = getApiBaseUrl();
    return `${base}/api${path}`;
  },

  // Non-/api routes (Stripe checkout, Tanimoto proxy, etc.)
  buildUrl: (endpoint) => {
    const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    return `${getApiBaseUrl()}${path}`;
  },
};

// Individual exports for backward compatibility
export const API_HOSTNAME = RESOLVED_API_HOSTNAME;
export const API_PORT = RESOLVED_API_PORT;
