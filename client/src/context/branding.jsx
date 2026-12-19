import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import PropTypes from "prop-types";
import { useAuth } from "@/context/auth";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { deriveBrandScale } from "@/utils/brandTheme";

// --brand-50..900 — the variables the Tailwind `brand` family resolves to.
const BRAND_SHADE_KEYS = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900"];

const DEFAULT_PALETTE = Object.freeze({
  primary: "#B4B239",
  accent: "#8E8C2D",
  light: "#E9E8C4",
  dark: "#484716",
});

const EMPTY_BRANDING = Object.freeze({
  palette: DEFAULT_PALETTE,
  logo: null,
  isCustom: false,
  updatedAt: null,
});

const BrandingContext = createContext(null);

export function BrandingProvider({ children }) {
  const { user, token: authToken, sessionKey, isLoading: authLoading } = useAuth();
  const companyId = user?.companyId || null;
  const [branding, setBranding] = useState(EMPTY_BRANDING);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const requestVersion = useRef(0);
  const requestController = useRef(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestController.current?.abort();
      requestController.current = null;
    };
  }, []);

  const refreshBranding = useCallback(async () => {
    const version = requestVersion.current + 1;
    requestVersion.current = version;
    requestController.current?.abort();
    const token = authToken || getAuthToken();

    if (!companyId || !token) {
      requestController.current = null;
      if (mounted.current && version === requestVersion.current) {
        setBranding(EMPTY_BRANDING);
        setLoading(false);
        setError(null);
      }
      return EMPTY_BRANDING;
    }

    const controller = new AbortController();
    requestController.current = controller;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(API_CONFIG.buildApiUrl("/company/branding"), {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.error || "Failed to load company branding");
      }

      const nextBranding = {
        ...EMPTY_BRANDING,
        ...(body.branding || {}),
        palette: {
          ...DEFAULT_PALETTE,
          ...(body.branding?.palette || {}),
        },
      };
      if (
        mounted.current
        && version === requestVersion.current
        && !controller.signal.aborted
        && getAuthToken() === token
      ) {
        setBranding(nextBranding);
        setLoading(false);
      }
      return nextBranding;
    } catch (requestError) {
      if (requestError?.name === "AbortError") return EMPTY_BRANDING;
      if (
        mounted.current
        && version === requestVersion.current
        && getAuthToken() === token
      ) {
        setBranding(EMPTY_BRANDING);
        setLoading(false);
        setError(requestError.message);
      }
      throw requestError;
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
      }
    }
  }, [companyId, authToken]);

  useEffect(() => {
    if (authLoading) return undefined;
    // Drop the previous tenant's palette immediately on any company/session change
    // (including a direct A->B login or cross-tab token switch with no intervening logout).
    setBranding(EMPTY_BRANDING);
    setError(null);
    if (!companyId || !sessionKey) {
      requestVersion.current += 1;
      requestController.current?.abort();
      requestController.current = null;
      setLoading(false);
      return undefined;
    }

    refreshBranding().catch(() => {});
    return () => {
      requestVersion.current += 1;
      requestController.current?.abort();
      requestController.current = null;
    };
  }, [authLoading, companyId, sessionKey, refreshBranding]);

  // Variable-writer effect: reflect the in-memory branding state onto
  // document.documentElement so the `brand-*` Tailwind utilities re-theme
  // without a page reload. The palette is NEVER persisted (THEME-04) — this
  // effect only reads the in-memory `branding` state. Removing the inline vars
  // (rather than re-writing the defaults) lets the :root stylesheet defaults
  // show through byte-identically on logout/company-switch (THEME-03/THEME-04).
  useEffect(() => {
    if (branding.isCustom) {
      const scale = deriveBrandScale(branding.palette);
      for (const key of BRAND_SHADE_KEYS) {
        document.documentElement.style.setProperty(`--brand-${key}`, scale[key]);
      }
    } else {
      for (const key of BRAND_SHADE_KEYS) {
        document.documentElement.style.removeProperty(`--brand-${key}`);
      }
    }
  }, [branding]);

  return (
    <BrandingContext.Provider value={{ branding, loading, error, refreshBranding }}>
      {children}
    </BrandingContext.Provider>
  );
}

export function useBrandingContext() {
  const context = useContext(BrandingContext);
  if (!context) {
    throw new Error("useBrandingContext must be used within a BrandingProvider");
  }
  return context;
}

BrandingProvider.propTypes = {
  children: PropTypes.node.isRequired,
};

export { BrandingContext };
