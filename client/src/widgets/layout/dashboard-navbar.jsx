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
} from "@heroicons/react/24/solid";
import {
  useMaterialTailwindController,
  setOpenSidenav,
} from "@/context";
import { useThemeMode } from "@/context/theme";
import { useState, useEffect, useRef } from "react";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { withAppBase, IS_STAGING_BUILD } from "@/utils/appEnv";
import { readShopCart, writeShopCart, shopCartTotal, shopCurrency, shopMoney, shopUnitCents, isOwnedCartItem } from "@/utils/compoundShop";
import { NavbarDropdown } from "@/widgets/layout/navbar-dropdown";

const NAVBAR_VALIDATE_TIMEOUT_MS = 15_000;
const CART_FETCH_TIMEOUT_MS = 15_000;

const PAGE_DESTINATIONS = [
  { label: "Home", path: "/dashboard/simulation" },
  { label: "History", path: "/dashboard/controlpanel" },
  { label: "Scaffolding Hop", path: "/dashboard/link-fragments" },
  { label: "Simulation Results", path: "/dashboard/molstar3d" },
  { label: "Molecule Viewer", path: "/dashboard/moleculeviewer" },
  { label: "Generate Molecules", path: "/dashboard/generate-molecules" },
  { label: "Protein Folding", path: "/dashboard/protein-folding" },
  { label: "Deep Similarity", path: "/dashboard/deep-similarity" },
  { label: "Literature", path: "/dashboard/literature" },
  { label: "Compound orders", path: "/dashboard/compound-orders" },
  { label: "Plans & Credits", path: "/dashboard/paid-plans" },
];

const getStoredNavbarUser = () => {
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
  const { pathname } = useLocation();
  const routeSegments = pathname.split("/").filter(Boolean);
  const page = routeSegments.length === 0 || (routeSegments.length === 1 && routeSegments[0] === "dashboard")
    ? "simulation"
    : routeSegments[routeSegments.length - 1];
  const pageLabels = {
    dashboardHome: "Dashboard",
    controlpanel: "History",
    "link-fragments": "Scaffolding Hop",
    companyadmin: "Company Admin",
    "company-admin": "Company Admin",
    simulation: "Home",
    moleculeviewer: "Molecule Viewer",
    molstar3d: "Molstar 3D",
    literature: "Literature",
    "sar-explorer": "SAR Explorer",
    "generate-molecules": "Generate Molecules",
    "protein-folding": "Protein Folding",
    "gromacs-md": "GROMACS MD",
    "glioblastoma-predict": "Glioblastoma Prediction",
    "deep-similarity": "Deep Similarity",
    notifications: "Notifications",
    paidplans: "Plans & Credits",
  };
  const pageLabel = pageLabels[page] || page
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
  const [finderOpen, setFinderOpen] = useState(false);
  const [pageQuery, setPageQuery] = useState("");

  // User info state
  const [user, setUser] = useState(getStoredNavbarUser);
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

  const matchingPages = PAGE_DESTINATIONS.filter(({ label }) =>
    label.toLowerCase().includes(pageQuery.trim().toLowerCase()),
  );

  const finderRef = useRef(null);
  const finderToggle = useRef(null);
  const previousFocus = useRef(null);

  const closeFinder = (restore = false) => {
    setFinderOpen(false);
    setPageQuery("");
    if (restore) previousFocus.current?.focus({ preventScroll: true });
    previousFocus.current = null;
  };

  useEffect(() => {
    const shortcut = (event) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;
      if (event.key === "Escape" && finderOpen) {
        event.preventDefault();
        closeFinder(true);
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      // Preserve native editing commands and shortcuts in other dialogs.
      if (!finderOpen && event.target.closest?.('input, textarea, select, [contenteditable], [role="dialog"], dialog')) return;
      event.preventDefault();
      if (finderOpen) closeFinder(true);
      else {
        previousFocus.current = document.activeElement;
        setFinderOpen(true);
      }
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [finderOpen]);

  useEffect(() => {
    if (!finderOpen) return;
    const panel = finderRef.current;
    panel.querySelector("input").focus({ preventScroll: true });
    const outside = (event) => {
      if (!panel.contains(event.target) && !finderToggle.current?.contains(event.target)) closeFinder();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [finderOpen]);

  const onFinderKey = (event) => {
    if (event.nativeEvent.isComposing) return;
    const controls = [...finderRef.current.querySelectorAll("input, button")];
    if (event.key === "Enter" && event.target === controls[0]) {
      event.preventDefault();
      controls[1]?.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const offset = event.key === "ArrowDown" ? 1 : -1;
      controls[(controls.indexOf(event.target) + offset + controls.length) % controls.length].focus();
    }
  };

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
      if (e.key === (IS_STAGING_BUILD ? 'pxstg__moleculeCart' : 'moleculeCart')) {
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
    closeFinder();
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), NAVBAR_VALIDATE_TIMEOUT_MS);
    validateTokenAndLoadUser(controller.signal);
    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [pathname]);

  const validateTokenAndLoadUser = async (signal) => {
    const token = getAuthToken();
    const apiUrl = API_CONFIG.buildApiUrl("/validate-token");
    
    if (!token) {
      navigate("/auth/sign-in", { replace: true });
      return;
    }
    
    try {
      const response = await fetch(apiUrl, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      if (!response.ok) throw new Error("Invalid token");
      const data = await response.json();

      if (!data?.valid) {
        navigate("/auth/sign-in", { replace: true });
        return;
      }

      if (data.user) localStorage.setItem("user_info", JSON.stringify(data.user));
      setUser(data.user && typeof data.user.simulationTokens !== "undefined"
        ? {
            name: data.user.username || data.user.email || "User",
            simulationTokens: data.user.simulationTokens,
          }
        : getStoredNavbarUser());
    } catch (err) {
      if (err.name === "AbortError") return;
      console.error("Token validation failed:", err);
      navigate("/auth/sign-in", { replace: true });
    }
  };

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
    const controller = new AbortController();
    fetch(API_CONFIG.buildApiUrl('/compound-shop/config'), { signal: controller.signal, headers: { Authorization: `Bearer ${getAuthToken()}` } })
      .then(async (response) => { if (response.ok) setShopConfig(await response.json()); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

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

      const cartData = {
        items: cartItems,
        total: cartTotal,
        user: { ...user, email: userEmail },
        timestamp: new Date().toISOString()
      };

      // Format cart items for email body
      const cartItemsText = cartData.items.map((item, index) => `
${index + 1}. SMILES: ${item.smiles || 'N/A'}
   Pack: ${item.amountMg || item.amount || 'N/A'}mg × ${item.quantity || 1}
   Price: ${isOwnedCartItem(item) ? shopMoney(shopUnitCents(item) * item.quantity, shopCurrency()) : 'Unavailable legacy item'}
   ${item.name ? `Name: ${item.name}` : ''}
      `).join('\n');

      const emailMessage = `
SHOPPING CART ENQUIRY

Customer Information:
- Name: ${userName}
- Email: ${userEmail}
- Simulation Tokens: ${cartData.user.simulationTokens || 0}

Cart Details:
${cartItemsText}

TOTAL AMOUNT: ${cartData.items.reduce((sum, item) => sum + (item.amountMg || item.amount || 0) * (item.quantity || 1), 0)}mg
TOTAL PRICE: $${cartData.total.toFixed(2)}

Timestamp: ${new Date(cartData.timestamp).toLocaleString()}

Please contact the customer at ${userEmail} to process this order.
      `;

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
    localStorage.removeItem("access_token");
    localStorage.removeItem("auth_token");
    localStorage.removeItem("user_info");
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
          <div id="breadcrumbs" className="hidden min-w-0 lg:block">
            <nav aria-label="Breadcrumb" className="w-max">
              <ol className="m-0 flex w-full list-none flex-wrap items-center rounded-md bg-transparent p-0">
                <li className="flex items-center font-sans text-sm font-normal leading-normal text-blue-gray-900 antialiased">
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
          {/* Page finder */}
          <button
            id="mobile-search-toggle"
            ref={finderToggle}
            title="Find a page (Ctrl or ⌘ + K)"
            aria-keyshortcuts="Control+k Meta+k"
            type="button"
            className={iconButtonBase}
            aria-label={finderOpen ? "Close page finder" : "Open page finder"}
            aria-expanded={finderOpen}
            aria-controls={finderOpen ? "page-finder-panel" : undefined}
            onClick={() => {
              if (finderOpen) closeFinder();
              else {
                previousFocus.current = finderToggle.current;
                setFinderOpen(true);
              }
            }}
          >
            {finderOpen ? (
              <XMarkIcon className="h-5 w-5 text-blue-gray-500 dark:text-slate-300" />
            ) : (
              <MagnifyingGlassIcon className="h-5 w-5 text-blue-gray-500 dark:text-slate-300" />
            )}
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
                    <p className="m-0 block font-sans text-lg font-bold leading-normal text-brand-500 antialiased">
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
                            <span className="block font-sans text-xs font-bold leading-normal text-brand-500 antialiased">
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
                <button
                  type="button"
                  className="w-full p-3 text-left text-sm font-semibold text-teal-700 hover:bg-blue-gray-50/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-500 dark:text-teal-300 dark:hover:bg-slate-800"
                  onClick={() => {
                    close();
                    navigate('/dashboard/compound-orders');
                  }}
                >
                  View compound orders
                </button>
                {cartItems.length > 0 && (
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
                      className="block w-full select-none rounded-lg bg-blue-500 px-4 py-2 text-center font-sans text-xs font-bold uppercase text-white shadow-md shadow-blue-500/20 transition-all hover:shadow-lg hover:shadow-blue-500/40 focus:opacity-[0.85] focus:shadow-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 active:opacity-[0.85] active:shadow-none disabled:pointer-events-none disabled:opacity-50 disabled:shadow-none"
                    >
                      Review order
                    </button>
                    <button
                      type="button"
                      onClick={handleSendEnquiry}
                      disabled={cartAction !== null}
                      className="block w-full select-none rounded-lg bg-brand-500 px-4 py-2 text-center font-sans text-xs font-bold uppercase text-white shadow-md shadow-brand-500/20 transition-all hover:shadow-lg hover:shadow-brand-500/40 focus:opacity-[0.85] focus:shadow-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 active:opacity-[0.85] active:shadow-none disabled:pointer-events-none disabled:opacity-50 disabled:shadow-none"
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
                <img
                  alt="User Avatar"
                  src={withAppBase("/img/team-1.jpeg")}
                  className="relative inline-block h-9 w-9 !rounded-full border border-gray-900 object-cover object-center p-0.5"
                />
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
      {finderOpen && (
        <section id="page-finder-panel" ref={finderRef} aria-label="Page finder" className="absolute right-3 top-full z-50 mt-1 w-[min(24rem,calc(100vw-1.5rem))] rounded-xl border border-blue-gray-100 bg-white p-3 shadow-lg dark:border-slate-800 dark:bg-slate-900">
          <label htmlFor="dashboard-page-finder" className="sr-only">Find a dashboard page</label>
          <div className="flex items-center gap-2 rounded-lg border border-blue-gray-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-900">
            <MagnifyingGlassIcon className="h-5 w-5 shrink-0 text-blue-gray-400" aria-hidden="true" />
            <input
              id="dashboard-page-finder"
              onKeyDown={onFinderKey}
              type="search"
              value={pageQuery}
              onChange={(event) => setPageQuery(event.target.value)}
              placeholder="Find a dashboard page"
              className="min-w-0 flex-1 bg-transparent py-2.5 text-sm text-blue-gray-900 outline-none placeholder:text-blue-gray-400 dark:text-slate-100"
            />
          </div>
          <nav className="mt-2 grid max-h-[min(14rem,40dvh)] gap-1 overflow-y-auto" aria-label="Matching dashboard pages">
            {matchingPages.length > 0 ? matchingPages.map((destination) => (
              <button
                key={destination.path}
                onKeyDown={onFinderKey}
                type="button"
                className="rounded-md px-3 py-2 text-left text-sm text-blue-gray-800 hover:bg-blue-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-slate-200 dark:hover:bg-slate-800"
                onClick={() => {
                  navigate(destination.path);
                  closeFinder();
                }}
              >
                {destination.label}
              </button>
            )) : (
              <p className="px-3 py-2 text-sm text-blue-gray-500 dark:text-slate-400">No matching pages.</p>
            )}
          </nav>
        </section>
      )}
    </nav>
  );
}

DashboardNavbar.displayName = "/src/widgets/layout/dashboard-navbar.jsx";

export default DashboardNavbar;
