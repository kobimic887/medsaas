import { useLocation, Link } from "react-router-dom";
import {
  UserCircleIcon,
  Bars3Icon,
  XMarkIcon,
  MoonIcon,
  SunIcon,
} from "@heroicons/react/24/solid";
import { useAuth } from "@/context/auth";
import { getPlatformName } from "@/config/branding";
import { useThemeMode } from "@/context/theme";
// Not Material Tailwind: its 650 KB chunk used to load on every landing visit.
import { NavbarDropdown } from "@/widgets/layout/navbar-dropdown";
import { useEffect, useRef, useState } from "react";

export function MainNavbar() {
  const { pathname } = useLocation();
  const [_layout, page] = pathname.split("/").filter((el) => el !== "");
  const { isLoggedIn, logout, user, isAdmin } = useAuth();
  const { isDark, toggleTheme } = useThemeMode();
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuToggleRef = useRef(null);

  const isLandingPage = page === "mainHome";

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        // The focused link is about to be removed; keep the keyboard in the header.
        menuToggleRef.current?.focus();
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileOpen]);

  const navLinks = [
    { label: "Home", to: "/main/mainHome" },
    { label: "Services", to: "/main/services" },
    { label: "About", to: "/main/about-us" },
    { label: "Insights", to: "/main/insights" },
    { label: "Plans", to: "/main/paidplansdescription" },
    { label: "Contact", to: "/main/contact-us" },
  ];

  const focusRing =
    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500";

  const accountMenuItem =
    `block w-full rounded-md px-3 py-2 text-left text-sm text-blue-gray-700 no-underline hover:bg-blue-gray-50 dark:text-slate-200 dark:hover:bg-slate-800 ${focusRing}`;

  return (
    <nav
      aria-label="Main navigation"
      className={`w-full z-50 transition-all duration-300 ${
        isLandingPage
          ? "fixed top-0 left-0 bg-[#0a0a0f]/80 backdrop-blur-lg border-b border-white/5"
          : "sticky top-0 border-b border-transparent bg-white shadow-md dark:border-slate-800 dark:bg-slate-950/95 dark:shadow-black/20"
      }`}
      style={{ fontFamily: "'Inter', sans-serif" }}
    >
      <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-2">
        {/* Brand */}
        <Link
          to="/main/mainHome"
          className={`flex min-w-0 items-center gap-2 rounded-lg no-underline ${focusRing}`}
        >
          <span
            className="truncate text-xl font-extrabold tracking-tight sm:text-2xl"
            style={{
              fontFamily: "'Outfit', sans-serif",
              // Pyxis citron into the brand's teal. These were the retired product's
              // violet/blue and violet/cyan pairs, which is why the brand mark on the
              // marketing site still rendered purple after the rebrand.
              background: isLandingPage
                ? "linear-gradient(135deg, #b4b239, #4d8b80)"
                : isDark
                  ? "linear-gradient(135deg, #d4d26a, #6fae9f)"
                  : "#072824",
              WebkitBackgroundClip: "text",
              WebkitTextFillColor: "transparent",
              backgroundClip: "text",
            }}
          >
            {getPlatformName()}
          </span>
          <span
            className={`shrink-0 text-xs font-medium px-2 py-0.5 rounded-full ${
              isLandingPage
                ? "bg-brand-500/15 text-brand-300 border border-brand-500/20"
                : "bg-brand-50 text-brand-700 dark:border dark:border-brand-500/30 dark:bg-brand-900/50 dark:text-brand-200"
            }`}
          >
            BETA
          </span>
        </Link>

        {/* Desktop navigation */}
        <div className="hidden xl:flex items-center gap-1">
          {navLinks.map(({ label, to }) => {
            const isActive = pathname === to;
            return (
              <Link
                key={to}
                to={to}
                aria-current={isActive ? "page" : undefined}
                className={`rounded-lg px-3 py-2 text-sm font-medium no-underline transition-colors ${focusRing} ${
                  isLandingPage
                    ? isActive
                      ? "bg-white/10 text-white"
                      : "text-gray-300 hover:bg-white/5 hover:text-white"
                    : isActive
                      ? "bg-brand-50 text-brand-800 dark:bg-brand-900/50 dark:text-brand-200"
                      : "text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                }`}
              >
                {label}
              </Link>
            );
          })}
        </div>

        {/* Right Side */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            className={`grid h-10 w-10 place-items-center rounded-lg transition-colors ${focusRing} ${
              isLandingPage
                ? "text-gray-300 hover:bg-white/5 hover:text-white"
                : "text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
            }`}
            onClick={toggleTheme}
          >
            {isDark ? <SunIcon className="h-5 w-5" aria-hidden="true" /> : <MoonIcon className="h-5 w-5" aria-hidden="true" />}
          </button>
          {isLoggedIn() ? (
            <div className="hidden xl:block">
              <NavbarDropdown
                triggerId="main-account-menu-button"
                panelClassName="!p-1"
                triggerClassName={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${focusRing} ${
                  isLandingPage
                    ? "text-gray-300 hover:text-white hover:bg-white/5"
                    : "text-gray-600 hover:text-gray-900 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                }`}
                trigger={
                  <>
                    <UserCircleIcon className="h-5 w-5" aria-hidden="true" />
                    <span className="max-w-[14rem] truncate">{user?.email || user?.username || "Account"}</span>
                  </>
                }
              >
                {({ select }) => (
                  <>
                    <Link role="menuitem" to="/dashboard/simulation" onClick={select()} className={accountMenuItem}>
                      Dashboard
                    </Link>
                    {isAdmin() && (
                      <Link role="menuitem" to="/dashboard/company-admin" onClick={select()} className={accountMenuItem}>
                        Admin Panel
                      </Link>
                    )}
                    <button type="button" role="menuitem" onClick={select(logout)} className={accountMenuItem}>
                      Sign Out
                    </button>
                  </>
                )}
              </NavbarDropdown>
            </div>
          ) : (
            <>
              <Link
                to="/auth/sign-in"
                className={`hidden xl:inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-semibold no-underline transition-all ${focusRing} ${
                  isLandingPage
                    ? "bg-gradient-to-r from-brand-500 to-brand-700 text-white shadow-lg shadow-brand-500/25 hover:shadow-brand-500/40"
                    : "bg-blue-700 text-white hover:bg-blue-800 dark:bg-brand-500 dark:text-slate-950 dark:hover:bg-brand-400"
                }`}
              >
                Sign In
              </Link>
              <Link
                to="/auth/sign-in"
                aria-label="Sign in"
                title="Sign in"
                className={`grid h-10 w-10 place-items-center rounded-lg no-underline transition-colors xl:hidden ${focusRing} ${
                  isLandingPage
                    ? "text-gray-300 hover:bg-white/5 hover:text-white"
                    : "text-blue-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                }`}
              >
                <UserCircleIcon className="h-5 w-5" aria-hidden="true" />
              </Link>
            </>
          )}

          {/* Mobile Menu Toggle */}
          <button
            ref={menuToggleRef}
            type="button"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            aria-controls="main-mobile-navigation"
            className={`xl:hidden grid h-10 w-10 place-items-center rounded-lg transition-colors ${focusRing} ${
              isLandingPage ? "text-gray-300 hover:bg-white/5 hover:text-white" : "text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800"
            }`}
            onClick={() => setMobileOpen(!mobileOpen)}
          >
            {mobileOpen ? <XMarkIcon className="h-6 w-6" aria-hidden="true" /> : <Bars3Icon className="h-6 w-6" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Mobile Menu */}
      {mobileOpen && (
        <div id="main-mobile-navigation" className={`xl:hidden border-t px-4 py-3 space-y-1 ${
          isLandingPage ? "border-white/5 bg-[#0a0a0f]/95" : "border-gray-200 bg-white dark:border-slate-800 dark:bg-slate-950"
        }`}>
          {navLinks.map(({ label, to }) => {
            const isActive = pathname === to;
            return (
              <Link
                key={to}
                to={to}
                onClick={() => setMobileOpen(false)}
                aria-current={isActive ? "page" : undefined}
                className={`block rounded-lg px-3 py-2 text-sm font-medium no-underline transition-colors ${focusRing} ${
                    isLandingPage
                      ? isActive
                        ? "bg-white/10 text-white"
                        : "text-gray-300 hover:bg-white/5 hover:text-white"
                      : isActive
                        ? "bg-brand-50 text-brand-800 dark:bg-brand-900/50 dark:text-brand-200"
                        : "text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                }`}
              >
                {label}
              </Link>
            );
          })}
          {isLoggedIn() ? (
            <>
              <Link
                to="/dashboard/simulation"
                onClick={() => setMobileOpen(false)}
                className={`block rounded-lg px-3 py-2 text-sm font-semibold no-underline ${focusRing} ${
                  isLandingPage ? "text-brand-300" : "text-brand-700 dark:text-brand-300"
                }`}
              >
                Dashboard
              </Link>
              {isAdmin() && (
                <Link
                  to="/dashboard/company-admin"
                  onClick={() => setMobileOpen(false)}
                  className={`block rounded-lg px-3 py-2 text-sm font-semibold no-underline ${focusRing} ${
                    isLandingPage ? "text-brand-300" : "text-brand-700 dark:text-brand-300"
                  }`}
                >
                  Admin Panel
                </Link>
              )}
              <button
                type="button"
                className={`block w-full rounded-lg px-3 py-2 text-left text-sm font-medium ${focusRing} ${
                  isLandingPage ? "text-gray-300 hover:bg-white/5" : "text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
                onClick={() => {
                  setMobileOpen(false);
                  logout();
                }}
              >
                Sign Out
              </button>
            </>
          ) : (
            <Link
              to="/auth/sign-in"
              onClick={() => setMobileOpen(false)}
              className={`block rounded-lg px-3 py-2 text-sm font-semibold no-underline ${focusRing} ${
                isLandingPage ? "text-brand-300" : "text-blue-700 dark:text-brand-300"
              }`}
            >
              Sign In
            </Link>
          )}
        </div>
      )}
    </nav>
  );
}

MainNavbar.displayName = "/src/widgets/layout/main-navbar.jsx";

export default MainNavbar;
