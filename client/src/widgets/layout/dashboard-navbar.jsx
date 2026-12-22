import { useLocation, useNavigate } from "react-router-dom";
import {
  BellIcon,
  CreditCardIcon,
  Bars3Icon,
  MagnifyingGlassIcon,
  XMarkIcon,
  TrashIcon,
  MoonIcon,
  SunIcon,
  UserIcon,
} from "@heroicons/react/24/solid";
import {
  useMaterialTailwindController,
  setOpenSidenav,
  SIDENAV_DOCK_MIN_WIDTH,
} from "@/context";
import { useThemeMode } from "@/context/theme";
import { useAuth } from "@/context/auth";
import { usePyxisAdmin } from "@/context/pyxisAdmin";
import { lazy, Suspense, useCallback, useState, useEffect, useRef } from "react";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { isRoleSensitivePath, resetTokenValidationCache, validateSessionToken } from "@/utils/authSession";
import { IS_STAGING_BUILD } from "@/utils/appEnv";
import { createCreditRefresher } from "@/utils/creditRefresh";
import { CREDITS_CHANGED_EVENT } from "@/utils/sessionQueues";
import { matchStorageEventKey } from "@/utils/storageNamespace";
import { buildCartEnquiryText, readShopCart, writeShopCart, shopCartTotal, shopCurrency, shopMoney, shopUnitCents, isOwnedCartItem } from "@/utils/compoundShop";
import {
  isMacLikePlatform,
  recordRecentPagePath,
  shouldHandleCommandPaletteShortcut,
} from "@/utils/commandPaletteStorage";
import { initialsOf } from "@/utils/initials";
import { pageTitleFor } from "@/utils/pageTitles";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { NavbarDropdown } from "@/widgets/layout/navbar-dropdown";

const loadCommandPalette = () => import("@/widgets/layout/command-palette");
const LazyCommandPalette = lazy(loadCommandPalette);

const CART_FETCH_TIMEOUT_MS = 15_000;

const getStoredNavbarUser = (authUser = null) => {
  if (authUser && typeof authUser === "object") {
    return {
      name: authUser.username || authUser.email || "User",
      simulationTokens: Number(authUser.simulationTokens) || 0,
    };
  }
  try {
    const storedUser = JSON.parse(localStorage.getItem("user_info") || "null");
    if (!storedUser) return { name: "", simulationTokens: 0 };
    return {
      name: storedUser.username || storedUser.email || "User",
      simulationTokens: Number(storedUser.simulationTokens) || 0,
    };
  } catch {
    return { name: "", simulationTokens: 0 };
  }
};

export function DashboardNavbar() {
  const [controller, dispatch] = useMaterialTailwindController();
  const { openSidenav } = controller;
  const { isDark, toggleTheme } = useThemeMode();
  const { logout: clearAuthSession } = useAuth();
  const { user: authUser, sessionKey, syncUser, isAdmin } = useAuth();
  const { isPyxisAdmin } = usePyxisAdmin();
  const { pathname } = useLocation();
  const pageLabel = pageTitleFor(pathname);
  useDocumentTitle(pathname);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteLoaded, setPaletteLoaded] = useState(false);
  const shortcutLabel = isMacLikePlatform() ? "⌘K" : "Ctrl K";
  const accountKey = sessionKey || "";

  // Derive navbar display from live AuthContext so cross-tab updates and
  // /api/validate-token refreshes stay synchronized without duplicate state.
  const user = getStoredNavbarUser(authUser);
  const [cartItems, setCartItems] = useState([]);
  const [cartTotal, setCartTotal] = useState(0);
  const [cartAction, setCartAction] = useState(null);
  const [shopConfig, setShopConfig] = useState(null);
  const [actionMessage, setActionMessage] = useState("");
  const [actionMessageType, setActionMessageType] = useState("success");
  const actionMessageTimerRef = useRef(null);
  const cartRequestControllerRef = useRef(null);
  const cartTimeoutRef = useRef(null);
  const navigate = useNavigate();
  const authHandlersRef = useRef({ clearAuthSession, syncUser, isAdmin });
  authHandlersRef.current = { clearAuthSession, syncUser, isAdmin };

  const paletteToggleRef = useRef(null);
  const previousFocus = useRef(null);

  const openPalette = useCallback((returnFocusTo = null) => {
    previousFocus.current = returnFocusTo || document.activeElement;
    // Close the mobile navigation drawer so it never competes with the modal backdrop.
    if (openSidenav && typeof window !== "undefined" && window.innerWidth < SIDENAV_DOCK_MIN_WIDTH) {
      setOpenSidenav(dispatch, false);
      // Focus cannot return into the closed (inert) drawer.
      if (document.getElementById("left-sidebar")?.contains(previousFocus.current)) {
        previousFocus.current = document.getElementById("mobile-menu-toggle");
      }
    }
    setPaletteLoaded(true);
    setPaletteOpen(true);
  }, [dispatch, openSidenav]);

  const closePalette = useCallback((restore = false) => {
    setPaletteOpen(false);
    const target = previousFocus.current;
    previousFocus.current = null;
    if (restore && target && typeof target.focus === "function" && target.isConnected !== false) {
      window.requestAnimationFrame(() => {
        target.focus({ preventScroll: true });
      });
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      const paletteElement = document.getElementById("command-palette-dialog");
      const hasOtherModal = Boolean(
        document.querySelector('[aria-modal="true"]:not(#command-palette-dialog), dialog[open]')
      );
      const intent = shouldHandleCommandPaletteShortcut(event, {
        isOpen: paletteOpen,
        hasOtherModal,
        paletteElement,
      });
      if (!intent) return;
      event.preventDefault();
      if (intent === "close") closePalette(true);
      else openPalette(document.activeElement);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen, openPalette, closePalette]);

  // durationMs 0 keeps the message until dismissed or replaced — used for the
  // checkout price-review notice, which must survive longer than a glance.
  const showActionMessage = (message, type = "success", durationMs = 6000) => {
    if (actionMessageTimerRef.current) window.clearTimeout(actionMessageTimerRef.current);
    setActionMessage(message);
    setActionMessageType(type);
    actionMessageTimerRef.current = durationMs
      ? window.setTimeout(() => {
        setActionMessage("");
        actionMessageTimerRef.current = null;
      }, durationMs)
      : null;
  };

  useEffect(() => {
    // Load cart data from localStorage
    loadCartFromStorage();
    
    // Set up storage event listener to update cart when changed in other tabs/components
    const handleStorageChange = (e) => {
      if (matchStorageEventKey(e.key, ["moleculeCart"], { isStaging: IS_STAGING_BUILD })) {
        loadCartFromStorage();
      }
    };
    
    window.addEventListener('storage', handleStorageChange);
    
    // Also set up a custom event listener for cart updates within the same tab
    const handleCartUpdate = () => {
      loadCartFromStorage();
    };
    
    window.addEventListener('cartUpdated', handleCartUpdate);
    
    // Cleanup
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('cartUpdated', handleCartUpdate);
      if (actionMessageTimerRef.current) window.clearTimeout(actionMessageTimerRef.current);
      window.clearTimeout(cartTimeoutRef.current);
      cartRequestControllerRef.current?.abort();
      cartRequestControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!accountKey) setPaletteOpen(false);
  }, [accountKey]);

  const validateTokenAndLoadUser = useCallback(async (signal, currentPath, { fresh = false } = {}) => {
    const token = getAuthToken();
    if (!token) {
      // Another tab is signing out or in; its storage events settle the session.
      if (fresh) return;
      authHandlersRef.current.clearAuthSession();
      navigate("/auth/sign-in", { replace: true });
      return;
    }

    // A validation already in flight may have read the balance before the change,
    // and even a forced call would join it. Drop it so this read is newer.
    if (fresh) resetTokenValidationCache();
    const outcome = await validateSessionToken({
      token,
      force: fresh || isRoleSensitivePath(currentPath),
      signal,
      requestUrl: API_CONFIG.buildApiUrl("/validate-token"),
    });

    if (signal?.aborted || outcome.status === "aborted") return;
    // Ignore stale validation results if another tab switched or cleared the token.
    if (getAuthToken() !== token) return;

    if (outcome.status === "invalid") {
      authHandlersRef.current.clearAuthSession();
      navigate("/auth/sign-in", { replace: true });
      return;
    }

    if (outcome.status === "valid" && outcome.user) {
      authHandlersRef.current.syncUser(outcome.user, token);
    }
    // Transient offline/5xx/timeout outcomes keep the active session intact and
    // never redirect to /auth/sign-in (avoiding a GuestOnly redirect storm).
  }, [navigate]);

  useEffect(() => {
    closePalette(false);
    if ((pathname !== "/dashboard/company-admin" || authHandlersRef.current.isAdmin())
      && (pathname !== "/dashboard/pyxis-admin" || isPyxisAdmin)) {
      recordRecentPagePath(pathname);
    }
    const controller = new AbortController();
    validateTokenAndLoadUser(controller.signal, pathname);
    return () => {
      controller.abort();
    };
  }, [pathname, sessionKey, closePalette, validateTokenAndLoadUser]);

  // Re-read the balance after a metered request settles. Same path as the route
  // check: syncUser keeps sessionKey, and transient errors leave the session alone.
  useEffect(() => {
    const refresher = createCreditRefresher({
      refresh: (signal) => { void validateTokenAndLoadUser(signal, window.location.pathname, { fresh: true }); },
    });
    window.addEventListener(CREDITS_CHANGED_EVENT, refresher.schedule);
    return () => {
      window.removeEventListener(CREDITS_CHANGED_EVENT, refresher.schedule);
      refresher.dispose();
    };
  }, [validateTokenAndLoadUser]);

  const loadCartFromStorage = () => {
    const items = readShopCart(localStorage);
    setCartItems(items);
    setCartTotal(shopCartTotal(items) / 100);
  };

  const updateCart = (items) => {
    writeShopCart(localStorage, items);
    window.dispatchEvent(new Event('cartUpdated'));
  };
  const removeFromCart = (index) => updateCart(readShopCart(localStorage).filter((_, itemIndex) => itemIndex !== index));
  const updateQuantity = (index, quantity) => {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) return;
    updateCart(readShopCart(localStorage).map((item, itemIndex) => itemIndex === index ? { ...item, quantity } : item));
  };
  useEffect(() => {
    const token = getAuthToken();
    if (!token || authUser?.demo) return undefined;
    const controller = new AbortController();
    fetch(API_CONFIG.buildApiUrl('/compound-shop/config'), { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } })
      .then(async (response) => {
        if (!response.ok || controller.signal.aborted || getAuthToken() !== token) return;
        const data = await response.json().catch(() => null);
        if (!controller.signal.aborted && getAuthToken() === token && data) setShopConfig(data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [sessionKey, authUser?.demo]);

  const handleSendEnquiry = async () => {
    cartRequestControllerRef.current?.abort();
    window.clearTimeout(cartTimeoutRef.current);
    const controller = new AbortController();
    cartRequestControllerRef.current = controller;
    let timedOut = false;
    cartTimeoutRef.current = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, CART_FETCH_TIMEOUT_MS);
    setCartAction("enquiry");
    try {
      // Get logged-in user email from localStorage
      const storedUser = localStorage.getItem("user_info");
      let userEmail = 'unknown@example.com';
      let userName = user.name || 'Customer';
      
      if (storedUser) {
        try {
          const parsedUser = JSON.parse(storedUser);
          userEmail = parsedUser.email || userEmail;
          userName = parsedUser.username || parsedUser.email || userName;
        } catch (e) {
          console.error("Error parsing stored user info:", e);
        }
      }

      const emailMessage = buildCartEnquiryText(cartItems, {
        name: userName,
        email: userEmail,
        credits: user.simulationTokens,
      });

      // Use the existing /api/send-email endpoint with the correct format.
      // It requires a bearer token — without one it answers 401, and the global
      // interceptor reads any same-origin 401 as a dead session, so submitting a
      // cart enquiry signed the customer out instead of sending the enquiry.
      const emailToken = getAuthToken();
      const response = await fetch(API_CONFIG.buildApiUrl('/send-email'), {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(emailToken ? { Authorization: `Bearer ${emailToken}` } : {})
        },
        body: JSON.stringify({
          name: userName,
          subject: `Shopping Cart Enquiry from ${userName}`,
          message: emailMessage,
          // The visitor's own address, not a destination. /api/send-email always
          // delivers to CONTACT_RECIPIENT/EMAIL_USER and uses this only as the
          // reply-to, so sending a brand mailbox here made every cart enquiry
          // reply to itself instead of to the customer.
          recipientEmail: userEmail
        })
      });

      const result = await response.json().catch(() => null);
      
      if (response.ok && result?.success) {
        showActionMessage('Enquiry sent. We will contact you soon.');
      } else {
        throw new Error(result?.error || `Failed to send enquiry (HTTP ${response.status})`);
      }
    } catch (error) {
      if (error.name === "AbortError") {
        if (timedOut) showActionMessage('Enquiry timed out. Please try again.', 'error');
        return;
      }
      console.error('Error sending enquiry:', error);
      showActionMessage(`Failed to send enquiry: ${error.message}. Please try again.`, 'error');
    } finally {
      window.clearTimeout(cartTimeoutRef.current);
      if (cartRequestControllerRef.current === controller) {
        cartRequestControllerRef.current = null;
        setCartAction(null);
      }
    }
  };

  const logout = () => {
    clearAuthSession();
    localStorage.removeItem("moleculeCart");
    navigate("/auth/sign-in", { replace: true });
  };

  const iconButtonBase =
    "relative inline-grid h-10 w-10 select-none place-items-center rounded-lg font-sans text-xs font-medium text-blue-gray-500 transition-all hover:bg-blue-gray-500/10 active:bg-blue-gray-500/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:pointer-events-none disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800/80";

  const alertToneClass =
    actionMessageType === "error"
      ? "bg-red-500 text-white"
      : actionMessageType === "warning"
        ? "bg-amber-500 text-black"
        : "bg-green-500 text-white";

  return (
    <nav
      id="top-navbar"
      aria-label="Top bar"
      className="block w-full max-w-full rounded-none border-b border-blue-gray-100 bg-white/95 px-4 py-3 text-blue-gray-900 shadow-md backdrop-blur backdrop-saturate-200 dark:border-slate-800 dark:bg-slate-950/90 dark:text-slate-100"
    >
      {actionMessage && (
        <div className="fixed right-4 top-20 z-[70] w-[min(24rem,calc(100vw-2rem))]" role="status" aria-live="polite">
          <div className={`relative block w-full rounded-lg py-4 pl-4 pr-11 font-sans text-base font-normal shadow-md ${alertToneClass}`}>
            <div>{actionMessage}</div>
            <button
              type="button"
              aria-label="Dismiss notification"
              className="absolute right-3 top-3 grid h-7 w-7 place-items-center rounded-md text-current opacity-85 transition-opacity hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
              onClick={() => setActionMessage("")}
            >
              <XMarkIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      <div id="navbar-content" className="flex min-w-0 items-center justify-between gap-3 px-4">
        {/* Left Side - Mobile Menu Toggle and Breadcrumbs */}
        <div id="navbar-left" className="flex min-w-0 items-center gap-4">
          {/* Mobile Menu Toggle */}
          <button
            id="mobile-menu-toggle"
            type="button"
            className={`${iconButtonBase} grid 2xl:hidden`}
            aria-label={openSidenav ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={openSidenav}
            aria-controls="left-sidebar"
            onClick={() => setOpenSidenav(dispatch, !openSidenav)}
          >
            <Bars3Icon strokeWidth={3} className="h-6 w-6 text-blue-gray-500 dark:text-slate-300" />
          </button>

          {/* Current page label. The old parent crumb exposed the internal route
              layout name ("Dashboard") and raw slugs ("Deep-Similarity"). */}
          <div id="breadcrumbs" className="hidden min-w-0 sm:block">
            <nav aria-label="Breadcrumb" className="min-w-0">
              <ol className="m-0 flex w-full list-none items-center rounded-md bg-transparent p-0">
                <li className="flex min-w-0 items-center font-sans text-sm font-normal leading-normal text-blue-gray-900 antialiased">
                  <span className="block truncate font-sans text-sm font-medium leading-normal text-blue-gray-900 opacity-100 antialiased dark:text-slate-100">
                    {pageLabel}
                  </span>
                </li>
              </ol>
            </nav>
          </div>
        </div>

        {/* Right Side - Actions and User Menu */}
        <div id="navbar-right" className="flex shrink-0 items-center gap-2">
          {/* Command palette trigger: compact icon on mobile, visible pill with shortcut hint on desktop */}
          <button
            id="command-palette-trigger"
            ref={paletteToggleRef}
            title={`Quick search & commands (${shortcutLabel})`}
            aria-keyshortcuts="Control+k Meta+k"
            aria-haspopup="dialog"
            type="button"
            className="relative inline-grid h-10 w-10 select-none place-items-center rounded-lg font-sans text-xs font-medium text-blue-gray-500 transition-all hover:bg-blue-gray-500/10 active:bg-blue-gray-500/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:text-slate-300 dark:hover:bg-slate-800/80 sm:inline-flex sm:h-9 sm:w-auto sm:items-center sm:gap-2 sm:rounded-lg sm:border sm:border-slate-200/90 sm:bg-slate-50/90 sm:px-2.5 sm:text-left sm:text-sm sm:font-normal sm:text-slate-500 sm:hover:border-slate-300 sm:hover:bg-slate-100/90 sm:hover:text-slate-700 dark:sm:border-slate-700/80 dark:sm:bg-slate-900/80 dark:sm:text-slate-300 dark:sm:hover:border-slate-600 dark:sm:hover:bg-slate-800/90 dark:sm:hover:text-slate-100"
            aria-label={paletteOpen ? "Close command palette" : "Open command palette"}
            aria-expanded={paletteOpen}
            aria-controls={paletteOpen ? "command-palette-dialog" : undefined}
            onMouseEnter={loadCommandPalette}
            onFocus={loadCommandPalette}
            onClick={() => {
              if (paletteOpen) closePalette(true);
              else openPalette(paletteToggleRef.current);
            }}
          >
            <MagnifyingGlassIcon className="h-5 w-5 shrink-0 text-blue-gray-500 dark:text-slate-300 sm:h-4 sm:w-4 sm:text-slate-400 dark:sm:text-slate-400" aria-hidden="true" />
            <span className="hidden sm:inline lg:min-w-[7.5rem]">Search…</span>
            <kbd className="hidden rounded border border-slate-200 bg-white px-1.5 py-0.5 font-sans text-[11px] font-medium text-slate-500 shadow-sm sm:inline-block dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400">
              {/* ⌘ is outside Roboto's Latin files. In the page font it would make
                  the browser fetch the 21 KB symbols file just for this hint. */}
              <span style={{ fontFamily: "system-ui, sans-serif" }}>{shortcutLabel}</span>
            </kbd>
          </button>

          {/* Simulation Tokens Display */}
          <div className="hidden items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1 dark:border-blue-500/30 dark:bg-blue-950/50 md:flex">
            <svg aria-hidden="true" className="h-4 w-4 text-blue-600 dark:text-blue-300" fill="currentColor" viewBox="0 0 20 20">
              <path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>
            </svg>
            <span className="block font-sans text-sm font-medium leading-normal text-blue-gray-900 antialiased dark:text-slate-200">
              Remaining Tokens: {user.simulationTokens}
            </span>
          </div>

          <button
            id="theme-toggle-button"
            type="button"
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            className={iconButtonBase}
            onClick={toggleTheme}
          >
            {isDark ? (
              <SunIcon className="h-5 w-5 text-blue-gray-500 dark:text-amber-300" />
            ) : (
              <MoonIcon className="h-5 w-5 text-blue-gray-500" />
            )}
          </button>

          {/* Cart Menu */}
          <NavbarDropdown
            id="cart-menu-list"
            triggerId="cart-menu-button"
            triggerLabel={`Open molecule cart with ${cartItems.length} items`}
            triggerClassName={iconButtonBase}
            panelRole="dialog"
            mobilePinRight
            closeOnSelect={false}
            panelClassName="w-96 max-w-[calc(100vw-2rem)] border-0 bg-white shadow-lg dark:border dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
            trigger={
              <div className="relative">
                <CreditCardIcon className="h-5 w-5 text-blue-gray-500 dark:text-slate-300" />
                {cartItems.length > 0 && (
                  <span className="absolute -top-2 -right-2 flex h-5 w-5 select-none items-center justify-center rounded-md bg-red-500 font-sans text-xs font-bold leading-none text-white">
                    {cartItems.length}
                  </span>
                )}
              </div>
            }
          >
            {({ close }) => (
              <>
                <div className="border-b border-blue-gray-100 p-3 dark:border-slate-800">
                  <h6 className="m-0 block font-sans text-base font-semibold leading-relaxed tracking-normal text-blue-gray-900 antialiased dark:text-slate-50">
                    Molecule Cart ({cartItems.length} {cartItems.length === 1 ? 'item' : 'items'})
                  </h6>
                  <div className="mt-1 flex items-center justify-between">
                    <p className="m-0 block font-sans text-sm font-normal leading-normal text-blue-gray-900 antialiased dark:text-slate-300">
                      Total Amount: {cartItems.reduce((sum, item) => sum + (item.amountMg || item.amount || 0) * (item.quantity || 1), 0)}mg
                    </p>
                    <p className="m-0 block font-sans text-lg font-bold leading-normal text-brand-700 antialiased dark:text-brand-300">
                      Total: {shopMoney(Math.round(cartTotal * 100), shopCurrency())}
                    </p>
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto">
                  {cartItems.length === 0 ? (
                    <div className="p-4 text-center">
                      <p className="m-0 block font-sans text-sm font-normal leading-normal text-blue-gray-900 antialiased dark:text-slate-300">
                        Your cart is empty
                      </p>
                    </div>
                  ) : (
                    cartItems.map((item, index) => (
                      <div key={index} className="flex items-center justify-between border-b border-blue-gray-50 p-3 dark:border-slate-800 dark:text-slate-100">
                        <div className="flex-1">
                          <p className="m-0 block font-sans text-sm font-medium leading-normal text-blue-gray-900 antialiased dark:text-slate-100">
                            {item.name || `Molecule ${index + 1}`}
                          </p>
                          <div className="mt-1 flex items-center gap-2">
                            <span className="block font-sans text-xs font-normal leading-normal text-blue-gray-900 antialiased dark:text-slate-300">
                              {item.amountMg || item.amount} mg × {item.quantity || 1}
                            </span>
                            <span className="block font-sans text-xs font-bold leading-normal text-brand-700 antialiased dark:text-brand-300">
                              {isOwnedCartItem(item) ? shopMoney(shopUnitCents(item) * item.quantity, shopCurrency()) : 'Unavailable legacy item'}
                            </span>
                          </div>
                          {isOwnedCartItem(item) && <label className="mt-2 flex items-center gap-2 text-xs">Packs
                            <select aria-label={`Quantity for ${item.name}`} value={item.quantity} disabled={cartAction !== null} onChange={(event) => updateQuantity(index, Number(event.target.value))} className="rounded border bg-white p-1 text-slate-900 dark:bg-slate-800 dark:text-white">
                              {Array.from({ length: 10 }, (_, idx) => idx + 1).map((quantity) => <option key={quantity} value={quantity}>{quantity}</option>)}
                            </select>
                          </label>}
                          {item.smiles && (
                            <p className="m-0 block max-w-48 truncate font-mono text-xs font-light leading-normal text-gray-700 antialiased dark:text-slate-400">
                              {item.smiles.length > 30 ? `${item.smiles.substring(0, 30)}...` : item.smiles}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove ${item.name || `molecule ${index + 1}`} from cart`}
                          disabled={cartAction !== null}
                          onClick={() => removeFromCart(index)}
                          className="inline-grid h-8 w-8 shrink-0 select-none place-items-center rounded-lg text-red-500 transition-all hover:bg-red-500/10 active:bg-red-500/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 disabled:pointer-events-none disabled:opacity-50"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
                {authUser?.demo ? <p className="p-3 text-sm">Sign in with a personal account to place orders.</p> : <button
                  type="button"
                  className="w-full p-3 text-left text-sm font-semibold text-teal-700 hover:bg-blue-gray-50/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-500 dark:text-teal-300 dark:hover:bg-slate-800"
                  onClick={() => {
                    close();
                    navigate('/dashboard/compound-orders');
                  }}
                >
                  View compound orders
                </button>}
                {!authUser?.demo && cartItems.length > 0 && (
                  <div className="space-y-2 border-t border-blue-gray-100 p-3 dark:border-slate-800">
                    <div className="space-y-1 text-xs">
                      <p className="m-0">Up to 3 distinct compounds per order.</p>
                      <p className="m-0">{shopConfig?.shippingNote || 'Shipping terms will be shown when you review your order.'}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        navigate('/dashboard/review-order');
                      }}
                      disabled={cartAction !== null || shopConfig?.enabled === false || cartItems.some((item) => !isOwnedCartItem(item))}
                      className="block w-full select-none rounded-lg bg-blue-700 px-4 py-2 text-center font-sans text-xs font-bold uppercase text-white shadow-md shadow-blue-500/20 transition-all hover:shadow-lg hover:shadow-blue-500/40 focus:opacity-[0.85] focus:shadow-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 active:opacity-[0.85] active:shadow-none disabled:pointer-events-none disabled:opacity-50 disabled:shadow-none"
                    >
                      Review order
                    </button>
                    <button
                      type="button"
                      onClick={handleSendEnquiry}
                      disabled={cartAction !== null}
                      className="block w-full select-none rounded-lg bg-brand-700 px-4 py-2 text-center font-sans text-xs font-bold uppercase text-white shadow-md shadow-brand-500/20 transition-all hover:shadow-lg hover:shadow-brand-500/40 focus:opacity-[0.85] focus:shadow-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 active:opacity-[0.85] active:shadow-none disabled:pointer-events-none disabled:opacity-50 disabled:shadow-none"
                    >
                      {cartAction === "enquiry" ? "Sending enquiry…" : "Send Enquiry"}
                    </button>
                  </div>
                )}
              </>
            )}
          </NavbarDropdown>

          {/* Notifications Menu */}
          <NavbarDropdown
            id="notifications-menu-list"
            triggerId="notifications-menu-button"
            triggerLabel="Open notifications"
            triggerClassName={iconButtonBase}
            panelRole="menu"
            panelClassName="w-max border-0 bg-white dark:border dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
            trigger={<BellIcon className="h-5 w-5 text-blue-gray-500 dark:text-slate-300" />}
          >
            {({ select }) => (
              <button
                type="button"
                role="menuitem"
                onClick={select()}
                className="block w-full cursor-pointer select-none rounded-md px-3 pt-[9px] pb-2 text-start leading-tight text-inherit outline-none transition-all hover:bg-blue-gray-50 hover:bg-opacity-80 hover:text-blue-gray-900 focus:bg-blue-gray-50 focus:bg-opacity-80 focus:text-blue-gray-900 dark:hover:bg-slate-800 dark:hover:text-slate-100 dark:focus:bg-slate-800 dark:focus:text-slate-100"
              >
                No new notifications
              </button>
            )}
          </NavbarDropdown>

          {/* User Menu */}
          <NavbarDropdown
            id="user-menu-list"
            triggerId="user-menu-button"
            triggerClassName="flex select-none items-center gap-2 rounded-full py-0.5 pr-2 pl-0.5 font-sans text-xs font-bold text-blue-gray-500 transition-all hover:bg-blue-gray-500/10 active:bg-blue-gray-500/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:text-slate-300 dark:hover:bg-slate-800/80 lg:ml-auto"
            triggerLabel={`Open user menu${user.name ? ` for ${user.name}` : ""}`}
            panelRole="menu"
            panelClassName="bg-white p-1 dark:border dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
            trigger={
              <>
                <span
                  aria-hidden="true"
                  className="grid h-9 w-9 shrink-0 place-items-center !rounded-full bg-brand-700 font-sans text-sm font-semibold text-white"
                >
                  {initialsOf(user.name) || <UserIcon className="h-5 w-5" />}
                </span>
                <span className="hidden font-sans text-sm font-medium leading-normal text-blue-gray-900 antialiased dark:text-slate-100 lg:block">
                  {user.name}
                </span>
              </>
            }
          >
            {({ select }) => (
              <>
                <div className="border-b border-blue-gray-100 p-2 dark:border-slate-800">
                  <p className="m-0 block font-sans text-sm font-medium leading-normal text-blue-gray-900 antialiased dark:text-slate-100">
                    {user.name}
                  </p>
                  <p className="m-0 block font-sans text-xs font-normal leading-normal tabular-nums text-blue-gray-900 antialiased dark:text-slate-300">
                    Simulation Tokens: {user.simulationTokens}
                  </p>
                </div>
                {/* The Profile entry is gone with the page it opened. It was Creative Tim
                    filler — fabricated colleagues with stock photos and dead reply buttons,
                    social-network toggles, an invented bio — and nothing on it was this
                    product's. The two facts it did carry that users want, name and token
                    balance, are already in this menu directly above. */}
                <hr className="my-2 border-blue-gray-50 dark:border-slate-800" />
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full cursor-pointer select-none items-center gap-2 rounded-md px-3 pt-[9px] pb-2 text-start leading-tight text-red-500 outline-none transition-all hover:bg-blue-gray-50 hover:bg-opacity-80 focus:bg-blue-gray-50 focus:bg-opacity-80 dark:hover:bg-slate-800 dark:focus:bg-slate-800"
                  onClick={select(logout)}
                >
                  Sign Out
                </button>
              </>
            )}
          </NavbarDropdown>
        </div>
      </div>
      {/* On a phone the buttons fill the first row, so the page name gets its own. */}
      <p id="mobile-page-title" className="m-0 mt-1 truncate px-4 font-sans text-sm font-medium leading-normal text-blue-gray-900 antialiased dark:text-slate-100 sm:hidden">
        {pageLabel}
      </p>
      {paletteLoaded && (
        <Suspense fallback={null}>
          <LazyCommandPalette
            open={paletteOpen}
            onClose={closePalette}
            accountKey={accountKey}
            pathname={pathname}
            isAdmin={isAdmin()}
            isPyxisAdmin={isPyxisAdmin}
            isDark={isDark}
            toggleTheme={toggleTheme}
            openSidenav={openSidenav}
            onToggleSidenav={() => setOpenSidenav(dispatch, !openSidenav)}
            onNotify={showActionMessage}
          />
        </Suspense>
      )}
    </nav>
  );
}

DashboardNavbar.displayName = "/src/widgets/layout/dashboard-navbar.jsx";

export default DashboardNavbar;
