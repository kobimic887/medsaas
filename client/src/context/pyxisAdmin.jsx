import PropTypes from "prop-types";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/context/auth";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { IS_STAGING_BUILD } from "@/utils/appEnv";
import {
  buildPyxisAdminAccountKey,
  canCommitPyxisAdminResponse,
  fetchPyxisAdminStatus,
} from "@/utils/pyxisAdminStatus";

const INITIAL_STATE = Object.freeze({
  status: "idle", // 'idle' | 'loading' | 'authorized' | 'denied' | 'error'
  isPyxisAdmin: false,
  actor: null,
  error: "",
});

const AUTH_STORAGE_KEYS = new Set(
  IS_STAGING_BUILD
    ? ["pxstg__access_token", "pxstg__auth_token", "pxstg__user_info"]
    : ["access_token", "auth_token", "user_info"]
);

const PyxisAdminContext = createContext({
  ...INITIAL_STATE,
  accountKey: "",
  refreshStatus: () => {},
  markDenied: () => {},
});

/**
 * Dashboard-scoped Pyxis Admin capability check.
 *
 * Queries ONLY GET /api/pyxis-admin/status for the active authenticated
 * non-demo account so sidebar/command-palette navigation stays hidden unless
 * the server explicitly returns { isPyxisAdmin: true }. Never persists grants
 * and never fetches accounts or orders in the ordinary dashboard.
 */
export function PyxisAdminProvider({ children }) {
  const { user, isLoading: authLoading } = useAuth();
  const [state, setState] = useState(INITIAL_STATE);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const accountKey = useMemo(() => buildPyxisAdminAccountKey(user), [user]);
  const activeToken = authLoading ? null : getAuthToken();

  const requestSeqRef = useRef(0);
  const controllerRef = useRef(null);
  const currentAccountKeyRef = useRef(accountKey);
  const currentTokenRef = useRef(activeToken);

  currentAccountKeyRef.current = accountKey;
  currentTokenRef.current = activeToken;

  // React to cross-tab logout or account switch immediately.
  useEffect(() => {
    const onStorage = (event) => {
      if (event.key !== null && !AUTH_STORAGE_KEYS.has(event.key)) return;
      controllerRef.current?.abort();
      controllerRef.current = null;
      requestSeqRef.current += 1;
      setState({ status: "denied", isPyxisAdmin: false, actor: null, error: "" });
      setRefreshNonce((value) => value + 1);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    const requestSeq = ++requestSeqRef.current;

    if (authLoading) {
      setState({ status: "loading", isPyxisAdmin: false, actor: null, error: "" });
      return undefined;
    }

    const token = getAuthToken();
    currentTokenRef.current = token;

    if (!user || !accountKey || !token || user.demo) {
      setState({ status: "denied", isPyxisAdmin: false, actor: null, error: "" });
      return undefined;
    }

    // Immediately drop any prior account's grant before starting the check.
    setState({ status: "loading", isPyxisAdmin: false, actor: null, error: "" });

    const controller = new AbortController();
    controllerRef.current = controller;
    const requestAccountKey = accountKey;
    const requestToken = token;

    fetchPyxisAdminStatus({
      token: requestToken,
      signal: controller.signal,
      buildApiUrl: API_CONFIG.buildApiUrl,
    })
      .then((result) => {
        const stillValid = canCommitPyxisAdminResponse({
          requestSeq,
          currentSeq: requestSeqRef.current,
          requestAccountKey,
          currentAccountKey: currentAccountKeyRef.current,
          requestToken,
          currentToken: getAuthToken(),
          aborted: controller.signal.aborted,
        });
        if (!stillValid) return;

        setState({
          status: result.status,
          isPyxisAdmin: result.isPyxisAdmin === true,
          actor: result.isPyxisAdmin === true ? result.actor : null,
          error: result.error || "",
        });
      })
      .catch((error) => {
        if (error?.name === "AbortError") return;
        const stillValid = canCommitPyxisAdminResponse({
          requestSeq,
          currentSeq: requestSeqRef.current,
          requestAccountKey,
          currentAccountKey: currentAccountKeyRef.current,
          requestToken,
          currentToken: getAuthToken(),
          aborted: controller.signal.aborted,
        });
        if (!stillValid) return;
        setState({
          status: "error",
          isPyxisAdmin: false,
          actor: null,
          error: "Unable to verify Pyxis Admin access.",
        });
      })
      .finally(() => {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
        }
      });

    return () => {
      controller.abort();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      requestSeqRef.current += 1;
    };
  }, [authLoading, accountKey, activeToken, user, refreshNonce]);

  const refreshStatus = useCallback(() => {
    setRefreshNonce((value) => value + 1);
  }, []);

  const markDenied = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    requestSeqRef.current += 1;
    setState({ status: "denied", isPyxisAdmin: false, actor: null, error: "" });
  }, []);

  const value = useMemo(
    () => ({
      ...state,
      accountKey,
      refreshStatus,
      markDenied,
    }),
    [state, accountKey, refreshStatus, markDenied]
  );

  return <PyxisAdminContext.Provider value={value}>{children}</PyxisAdminContext.Provider>;
}

export function usePyxisAdmin() {
  return useContext(PyxisAdminContext);
}

PyxisAdminProvider.propTypes = {
  children: PropTypes.node.isRequired,
};
