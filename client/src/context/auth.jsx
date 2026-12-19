import PropTypes from "prop-types";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { IS_STAGING_BUILD } from "@/utils/appEnv";
import {
  ACCESS_TOKEN_KEY,
  AUTH_TOKEN_KEY,
  USER_STORAGE_KEY,
  accountIdentityOf,
  decodeTokenPayload,
  getStoredTokenFrom,
  getStoredUserFrom,
  isAuthStorageEvent,
  isSameAccount,
  isTokenUnexpired,
  isUserMatchingToken,
  readStoredAuthSession,
  resetTokenValidationCache,
  sessionKeyFor,
} from "@/utils/authSession";
import {
  clearAuthStorage,
  clearSessionClientStorage,
  clearTabPrivateStorage,
} from "@/utils/constants";

const AuthContext = createContext();

const EMPTY_SESSION = Object.freeze({
  authenticated: false,
  user: null,
  token: null,
  accountKey: "",
  sessionKey: "",
  torn: false,
  hasStaleKeys: false,
});

function usersDiffer(prevUser, nextUser) {
  if (prevUser === nextUser) return false;
  if (!prevUser || !nextUser) return true;
  try {
    return JSON.stringify(prevUser) !== JSON.stringify(nextUser);
  } catch {
    return true;
  }
}

function sessionsMatch(prev, next) {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.authenticated === next.authenticated
    && prev.token === next.token
    && prev.accountKey === next.accountKey
    && prev.sessionKey === next.sessionKey
    && prev.torn === next.torn
    && !usersDiffer(prev.user, next.user)
  );
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(() => readStoredAuthSession());
  const sessionRef = useRef(session);
  sessionRef.current = session;

  // Sweep expired or partial auth keys on initial mount without touching active sessions
  // or triggering an unnecessary re-render when initial state already matches storage.
  useEffect(() => {
    let initial = readStoredAuthSession();
    if (!initial.authenticated && initial.hasStaleKeys && !initial.torn) {
      clearAuthStorage();
      initial = EMPTY_SESSION;
    }
    if (!sessionsMatch(sessionRef.current, initial)) {
      sessionRef.current = initial;
      setSession(initial);
    } else {
      sessionRef.current = initial;
    }
  }, []);

  // Synchronize sign-out, account switch, token rotation, and user_info refreshes
  // across browser tabs while staying strictly isolated between prod and /staging/.
  useEffect(() => {
    const handleStorage = (event) => {
      if (!isAuthStorageEvent(event, { isStaging: IS_STAGING_BUILD })) return;
      const previous = sessionRef.current;
      const next = readStoredAuthSession();

      if (!next.authenticated) {
        // Never mutate shared localStorage inside a storage-event reaction: another
        // tab may be mid-login between writing user_info and access_token, and
        // deleting localStorage here would clobber that incoming session. Clear
        // THIS tab's per-tab sessionStorage/caches and unmount private UI instead.
        clearTabPrivateStorage();
        if (previous.authenticated || previous.sessionKey || previous.user) {
          sessionRef.current = next;
          setSession(next);
        }
        return;
      }

      if (previous.sessionKey !== next.sessionKey) {
        // Cross-tab login, account switch, or token replacement: clear THIS tab's
        // per-tab sessionStorage & caches without wiping the other tab's localStorage.
        clearTabPrivateStorage();
        sessionRef.current = next;
        setSession(next);
        return;
      }

      if (usersDiffer(previous.user, next.user)) {
        sessionRef.current = next;
        setSession(next);
      }
    };

    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const login = useCallback((userData, token) => {
    if (!userData || typeof userData !== "object" || !token) {
      return { success: false, error: "Invalid login payload" };
    }

    // Session-scoped client caches (viewer bundles, pinned comparison baselines,
    // command palette recents) must never carry across different accounts.
    const previousUser = getStoredUserFrom();
    const previousToken = getStoredTokenFrom();
    const accountChanged = !isSameAccount(previousUser, userData);
    if (accountChanged) {
      clearSessionClientStorage();
    } else if (previousToken !== token) {
      resetTokenValidationCache();
    }

    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(userData));
    localStorage.setItem(ACCESS_TOKEN_KEY, token);
    localStorage.setItem(AUTH_TOKEN_KEY, token);

    const parsed = readStoredAuthSession();
    const nextSession = parsed.authenticated
      ? parsed
      : {
          authenticated: true,
          user: userData,
          token,
          accountKey: accountIdentityOf(userData),
          sessionKey: sessionKeyFor(userData, token),
          torn: false,
          hasStaleKeys: false,
        };
    sessionRef.current = nextSession;
    setSession(nextSession);
    return { success: true, user: userData };
  }, []);

  const syncUser = useCallback((nextUser, expectedToken = null) => {
    if (!nextUser || typeof nextUser !== "object") return false;
    const liveToken = getStoredTokenFrom();
    if (!liveToken || !isTokenUnexpired(liveToken)) return false;
    if (expectedToken && liveToken !== expectedToken) return false;

    const current = sessionRef.current;
    const tokenIsDemo = Boolean(decodeTokenPayload(liveToken)?.demo);
    const mergedUser =
      (current.user?.demo || tokenIsDemo) && nextUser.demo === undefined
        ? { ...nextUser, demo: true }
        : nextUser;

    if (!isUserMatchingToken(mergedUser, liveToken)) return false;

    const nextAccountKey = accountIdentityOf(mergedUser);
    const nextSessionKey = sessionKeyFor(mergedUser, liveToken);
    if (!nextAccountKey || !nextSessionKey) return false;

    try {
      localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(mergedUser));
    } catch {
      // Ignore restricted storage write errors; still update in-memory state.
    }

    if (current.sessionKey && current.sessionKey !== nextSessionKey) {
      clearTabPrivateStorage();
    }

    const nextSession = {
      authenticated: true,
      user: mergedUser,
      token: liveToken,
      accountKey: nextAccountKey,
      sessionKey: nextSessionKey,
      torn: false,
      hasStaleKeys: false,
    };

    if (current.sessionKey !== nextSessionKey || usersDiffer(current.user, mergedUser)) {
      sessionRef.current = nextSession;
      setSession(nextSession);
    }
    return true;
  }, []);

  const logout = useCallback(() => {
    clearAuthStorage();
    sessionRef.current = EMPTY_SESSION;
    setSession(EMPTY_SESSION);
  }, []);

  const user = session.user;

  const isAdmin = useCallback(() => {
    // Demo sessions keep the account's real role in the JWT, but they must not
    // open company-admin chrome. Members and the public demo are the same path.
    if (user?.demo) return false;
    const role = user?.role;
    return role === "owner" || role === "admin";
  }, [user]);

  const isLoggedIn = useCallback(() => {
    const liveToken = getStoredTokenFrom();
    return Boolean(session.authenticated && user && liveToken && isTokenUnexpired(liveToken));
  }, [session.authenticated, user]);

  const value = useMemo(
    () => ({
      user,
      token: session.token,
      accountKey: session.accountKey,
      sessionKey: session.sessionKey,
      isAuthenticated: session.authenticated,
      login,
      logout,
      syncUser,
      isAdmin,
      isLoggedIn,
      isLoading: false,
    }),
    [
      user,
      session.token,
      session.accountKey,
      session.sessionKey,
      session.authenticated,
      login,
      logout,
      syncUser,
      isAdmin,
      isLoggedIn,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}

AuthProvider.propTypes = {
  children: PropTypes.node.isRequired,
};
