import React, { Suspense, useState } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { RouteFallback } from "@/widgets/layout/route-fallback";
import { Sidenav } from "@/widgets/layout/sidenav";
import { DashboardNavbar } from "@/widgets/layout/dashboard-navbar";
import { Footer } from "@/widgets/layout/footer";
import routes from "@/routes";
import { useMaterialTailwindController, MaterialTailwindControllerProvider } from "@/context";
import { useAuth } from "@/context/auth";
import { PyxisAdminProvider } from "@/context/pyxisAdmin";
import { useBranding } from "@/hooks/useBranding";
import { useRouteScroll } from "@/hooks/useRouteScroll";
import { SkipLink } from "@/components/SkipLink";
import { StagingBanner } from "@/components/StagingBanner";

class DashboardErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("Dashboard route failed to render:", error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <div className="mt-8 rounded-lg border border-red-100 bg-white p-6 shadow-sm dark:border-red-900/60 dark:bg-slate-900 dark:shadow-black/20">
        <h2 className="text-lg font-semibold text-red-700 dark:text-red-300">
          This dashboard page could not load.
        </h2>
        <p className="mt-2 text-sm text-blue-gray-600 dark:text-slate-300">
          Try reloading the page. If it keeps happening, the error is now logged in the browser console instead of leaving a blank screen.
        </p>
        <button
          type="button"
          className="mt-4 rounded-md bg-brand-700 px-4 py-2 text-sm font-medium text-white"
          onClick={() => window.location.reload()}
        >
          Reload page
        </button>
      </div>
    );
  }
}

function DashboardRouteBoundary({ children, path }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  if (user?.demo && ['/review-order', '/compound-orders'].includes(path)) {
    return <p className="p-6">Sign in with a personal account to review purchases and view orders.</p>;
  }
  return <DashboardErrorBoundary key={pathname}>{children}</DashboardErrorBoundary>;
}

// The sidenav controller lives here rather than in main.jsx, and lazy pages
// that still use Material Tailwind fall back to its built-in default theme
// context without forcing the dashboard shell to bundle @material-tailwind/react.
// DashboardShell consumes the controller, so it has to sit *below* the provider.
export function Dashboard() {
  useRouteScroll();
  return (
    <MaterialTailwindControllerProvider>
      <PyxisAdminProvider>
        <DashboardShell />
      </PyxisAdminProvider>
    </MaterialTailwindControllerProvider>
  );
}

function DashboardShell() {
  const { pathname } = useLocation();
  const homeActive = /\/dashboard\/simulation\/?$/.test(pathname);
  // Keep the visited Home workspace inside the authenticated layout. A logout
  // destroys this instance, while dashboard navigation retains inputs and jobs.
  const [homeVisited, setHomeVisited] = useState(homeActive);
  if (homeActive && !homeVisited) setHomeVisited(true);
  const homeRoute = routes.flatMap(({ layout, pages }) => layout === 'dashboard' ? pages : [])
    .find(({ path }) => path === '/simulation');
  const linkerActive = /\/dashboard\/link-fragments\/?$/.test(pathname);
  const [linkerVisited, setLinkerVisited] = useState(linkerActive);
  if (linkerActive && !linkerVisited) setLinkerVisited(true);
  const linkerRoute = routes.flatMap(({ layout, pages }) => layout === 'dashboard' ? pages : [])
    .find(({ path }) => path === '/link-fragments');
  const [controller] = useMaterialTailwindController();
  const { openSidenav } = controller;
  // The sidebar header names the product, not the tenant. This used to render
  // useBranding()'s brandName, which is the company name when one is set — so the
  // owner of "kobi inc" saw "kobi inc" in the top-left while the demo account,
  // which carries no company name, correctly saw "Pyxis Discovery". One product,
  // one name, same for everyone. The per-company logo and palette still apply;
  // it is only the wordmark that stops varying.
  const { platformName, logo } = useBranding();

  // overflow-x-clip, not -hidden: hidden turns this box into a scroll container,
  // and the sticky header below then scrolls away with the page.
  return (
    <div id="dashboard-layout" className="flex min-h-screen overflow-x-clip bg-blue-gray-50/50 text-blue-gray-900 dark:bg-slate-950 dark:text-slate-100">
      <SkipLink />
      {/* Left Sidebar Navigation */}
      <div id="sidebar-container" className="relative">
        <Sidenav
          routes={routes}
          brandImg={logo?.dataUrl || null}
          brandName={platformName}
        />
      </div>

      {/* Main Content Area */}
      <div 
        id="main-content-wrapper" 
        className={`min-w-0 flex-1 flex flex-col transition-all duration-300 ${
          openSidenav ? '2xl:ml-72' : '2xl:ml-0'
        }`}
      >
        {/* Top Navigation Header. The staging-only banner renders inside the
            sticky header so it stays visible on every dashboard page without
            overlapping the navbar (it renders nothing on the prod build). */}
        <header id="top-header" className="sticky top-0 z-30">
          <StagingBanner />
          <DashboardNavbar />
        </header>

        {/* Main Content */}
        <main id="main-content" className="min-w-0 flex-1 p-4">
          {(homeVisited || homeActive) && (
            <div hidden={!homeActive} inert={homeActive ? undefined : ''}>
              <DashboardErrorBoundary>
                <Suspense fallback={<RouteFallback />}>
                  {React.cloneElement(homeRoute.element, { active: homeActive })}
                </Suspense>
              </DashboardErrorBoundary>
            </div>
          )}
          {(linkerVisited || linkerActive) && (
            <div hidden={!linkerActive} inert={linkerActive ? undefined : ''}>
              <DashboardErrorBoundary>
                <Suspense fallback={<RouteFallback />}>
                  {React.cloneElement(linkerRoute.element, { active: linkerActive })}
                </Suspense>
              </DashboardErrorBoundary>
            </div>
          )}
          <Routes>
            <Route index element={<Navigate to="simulation" replace />} />
            <Route path="simulation" element={null} />
            <Route path="link-fragments" element={null} />
            {routes.flatMap(({ layout, pages }) =>
              layout === "dashboard"
                ? pages.filter(({ path }) => path !== '/simulation' && path !== '/link-fragments').map(({ path, element }) => (
                    <Route
                      key={path}
                      path={path.replace(/^\/+/, "")}
                      // Pages are lazy (routes.jsx), so a Suspense boundary is mandatory.
                      // Per route, and inside the error boundary: the skeleton is scoped to
                      // the page being opened rather than blanking the whole content area,
                      // and a chunk that fails to download — stale hash after a deploy, a
                      // dropped connection — still lands in the reload prompt rather than
                      // on a white screen.
                      element={
                        <DashboardRouteBoundary path={path}>
                          <Suspense fallback={<RouteFallback />}>{element}</Suspense>
                        </DashboardRouteBoundary>
                      }
                    />
                  ))
                : []
            )}
            <Route path="*" element={<Navigate to="/dashboard/simulation" replace />} />
          </Routes>
        </main>

        {/* Footer */}
        <div id="dashboard-footer" className="p-4 text-blue-gray-600 dark:text-slate-400">
          <Footer />
        </div>
      </div>
    </div>
  );
}

Dashboard.displayName = "/src/layout/dashboard.jsx";

export default Dashboard;
