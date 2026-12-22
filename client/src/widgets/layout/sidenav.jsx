import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Link, NavLink } from "react-router-dom";
import { XMarkIcon } from "@heroicons/react/24/outline";
import { useMaterialTailwindController, setOpenSidenav, SIDENAV_DOCK_MIN_WIDTH } from "@/context";
import { useAuth } from "@/context/auth";
import { usePyxisAdmin } from "@/context/pyxisAdmin";

export function Sidenav({ brandImg, brandName, routes }) {
  const [controller, dispatch] = useMaterialTailwindController();
  const { isAdmin } = useAuth();
  const { isPyxisAdmin } = usePyxisAdmin();
  const [brandImageFailed, setBrandImageFailed] = useState(false);
  const { sidenavType, openSidenav, sidenavDocked } = controller;
  const drawerOpen = openSidenav && !sidenavDocked;
  const asideRef = useRef(null);
  const closeButtonRef = useRef(null);
  const sidenavTypes = {
    dark: "bg-gradient-to-br from-slate-900 to-slate-950",
    white: "bg-white dark:bg-slate-900/95",
    transparent: "bg-transparent dark:bg-slate-900/60",
  };

  useEffect(() => {
    setBrandImageFailed(false);
  }, [brandImg]);

  const closeDrawer = () => {
    if (window.innerWidth < SIDENAV_DOCK_MIN_WIDTH) setOpenSidenav(dispatch, false);
  };

  // As a drawer the sidebar takes focus when it opens, closes on Escape, and
  // hands focus back to the menu button unless something else already has it.
  useEffect(() => {
    if (!drawerOpen) return undefined;
    const aside = asideRef.current;
    const frame = window.requestAnimationFrame(() => closeButtonRef.current?.focus({ preventScroll: true }));
    const handleKeyDown = (event) => {
      if (event.defaultPrevented) return;
      if (event.key === "Tab") {
        // The page behind the open drawer is covered; keep Tab inside the drawer.
        const stops = [...aside.querySelectorAll("a[href], button")];
        const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
        if (document.activeElement === edge || !aside.contains(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
        }
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpenSidenav(dispatch, false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", handleKeyDown);
      const focused = document.activeElement;
      if (!focused || focused === document.body || aside?.contains(focused)) {
        document.getElementById("mobile-menu-toggle")?.focus({ preventScroll: true });
      }
    };
  }, [drawerOpen, dispatch]);

  const showBrandImage = Boolean(brandImg) && !brandImageFailed;

  const isDarkSidenav = sidenavType === "dark";

  return (
    <>
      {/* Mobile Overlay */}
      {openSidenav && (
        <button
          type="button"
          aria-label="Close navigation menu"
          id="mobile-overlay"
          className="fixed inset-0 z-40 bg-black bg-opacity-50 2xl:hidden"
          onClick={() => setOpenSidenav(dispatch, false)}
        />
      )}
      <aside
        id="left-sidebar"
        ref={asideRef}
        // Off screen is not hidden: without inert, Tab walks through the closed drawer.
        inert={!sidenavDocked && !openSidenav ? "" : undefined}
        className={`${sidenavTypes[sidenavType]} ${
          openSidenav ? "translate-x-0" : "-translate-x-80"
        } fixed inset-0 z-50 my-4 ml-4 flex h-[calc(100vh-32px)] w-72 flex-col overflow-hidden rounded-xl border border-blue-gray-100 transition-transform duration-300 dark:border-slate-800 2xl:translate-x-0`}
      >
        {/* Sidebar Header */}
        <div id="sidebar-header" className="relative z-50 shrink-0">
          {/* Home inside the app. "/" is the marketing site, and going there
              unmounts the dashboard with its searches and results. */}
          <Link to="/dashboard/simulation" aria-label={`${brandName} home`} onClick={closeDrawer} className="flex min-h-[104px] flex-col items-center justify-center gap-2 px-8 py-5 text-center no-underline">
            {showBrandImage && (
              <img
                src={brandImg}
                alt={`${brandName} logo`}
                className="h-12 w-auto max-w-[160px] object-contain"
                onError={() => setBrandImageFailed(true)}
              />
            )}
            <h6
              className={`m-0 block font-sans text-base font-semibold leading-relaxed tracking-normal antialiased ${
                isDarkSidenav ? "text-white" : "text-blue-gray-900"
              } dark:text-slate-100`}
            >
              {brandName}
            </h6>
          </Link>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="Close navigation menu"
            id="sidebar-close-button"
            className={`absolute right-0 top-0 grid h-8 w-8 place-items-center rounded-lg rounded-br-none rounded-tl-none font-sans text-xs font-medium transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 ${
              isDarkSidenav
                ? "text-white hover:bg-white/10 active:bg-white/30"
                : "text-blue-gray-500 hover:bg-blue-gray-500/10 active:bg-blue-gray-500/30"
            } dark:text-slate-200 2xl:hidden`}
            onClick={() => setOpenSidenav(dispatch, false)}
          >
            <XMarkIcon strokeWidth={2.5} className="h-5 w-5" />
          </button>
        </div>
        
        {/* Sidebar Navigation Menu */}
        <nav id="sidebar-menu" aria-label="Dashboard navigation" className="min-h-0 flex-1 overflow-y-auto m-4 pr-1">
          {routes.map(({ layout, title, pages }, key) => {
            const visiblePages = pages.filter(
              (page) =>
                !page.hideFromMenu &&
                (!page.adminOnly || isAdmin()) &&
                (!page.pyxisAdminOnly || isPyxisAdmin)
            );
            if (!visiblePages.length && !title) return null;
            return (
              <ul key={key} className="m-0 mb-4 flex list-none flex-col gap-1 p-0">
                {title && (
                  <li className="mx-3.5 mt-4 mb-2">
                    <p
                      className={`m-0 block font-sans text-sm font-black uppercase leading-normal opacity-75 antialiased ${
                        isDarkSidenav ? "text-white" : "text-blue-gray-900"
                      } dark:text-slate-400`}
                    >
                      {title}
                    </p>
                  </li>
                )}
                {visiblePages.map(({ icon, name, path }) => (
                  <li key={name}>
                    <NavLink
                      id={`sidebar-link-${name.replace(/\s+/g, '-').toLowerCase()}`}
                      to={`/${layout}${path}`}
                      className={({ isActive }) =>
                        `flex w-full select-none items-center gap-4 rounded-lg px-4 py-3 text-left font-sans text-xs font-bold capitalize no-underline transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800/80 ${
                          isActive
                            ? "!bg-brand-500 !text-white"
                            : isDarkSidenav
                              ? "text-white hover:bg-white/10 active:bg-white/30 dark:text-slate-300"
                              : "text-blue-gray-500 hover:bg-blue-gray-500/10 active:bg-blue-gray-500/30 dark:text-slate-300"
                        }`
                      }
                      onClick={closeDrawer}
                    >
                      {icon}
                      <span className="block font-sans text-base font-medium leading-relaxed capitalize text-inherit antialiased">
                        {name}
                      </span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            );
          })}
        </nav>
      </aside>
    </>
  );
}

Sidenav.defaultProps = {
  brandImg: null,
  brandName: "Pyxis Discovery",
};

Sidenav.propTypes = {
  brandImg: PropTypes.string,
  brandName: PropTypes.string,
  routes: PropTypes.arrayOf(PropTypes.object).isRequired,
};

Sidenav.displayName = "/src/widgets/layout/sidnave.jsx";

export default Sidenav;
