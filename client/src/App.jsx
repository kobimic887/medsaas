import { Fragment, lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { useAuth } from "@/context/auth";
import { RouteFallback } from "@/widgets/layout/route-fallback";
import { withAppBase } from "@/utils/appEnv";
import { hasValidToken } from "@/utils/constants";

// Both layouts split too, not just the pages inside them. Each drags in its own
// navbar, the sidenav and the branding hook, and a signed-out visitor has no use
// for the dashboard shell. Imported directly rather than through "@/layouts", whose
// barrel would re-export both into whichever chunk touched it first.
const Dashboard = lazy(() => {
  const shell = import("@/layouts/dashboard");
  // RequireAuth has already checked the session. Start the Home chunk alongside
  // the shell on direct entry and login, leaving other deep links lightweight.
  const path = window.location.pathname.replace(/\/$/, "");
  if (path === withAppBase("/dashboard/simulation") || path === withAppBase("/dashboard")) {
    // The route's lazy import owns error display inside DashboardErrorBoundary.
    void import("@/pages/dashboard/simulation").catch(() => {});
  }
  return shell;
});
const Auth = lazy(() => {
  const layout = import("@/layouts/auth");
  // Start the active auth screen chunk alongside the auth layout so sign-in and
  // sign-up do not wait for a second serial round-trip before first paint.
  const path = window.location.pathname.replace(/\/$/, "");
  if (path === withAppBase("/auth/sign-in")) {
    void import("@/pages/auth/sign-in").catch(() => {});
  } else if (path === withAppBase("/auth/sign-up")) {
    void import("@/pages/auth/sign-up").catch(() => {});
  }
  return layout;
});
const MainPage = lazy(() => import("@/layouts/mainpage"));

function RequireAuth({ children }) {
  const { isAuthenticated, sessionKey } = useAuth();
  // Validate live auth context + token expiry so cross-tab logout immediately
  // unmounts the dashboard and account/token switches remount it cleanly.
  if (!isAuthenticated || !hasValidToken() || !sessionKey) {
    return <Navigate to="/auth/sign-in" replace />;
  }
  return <Fragment key={sessionKey}>{children}</Fragment>;
}

function GuestOnly({ children }) {
  const { isAuthenticated } = useAuth();
  // Evaluate live auth + token state on every route entry and cross-tab update
  // so Sign Out never redirect-loops back into the dashboard.
  if (isAuthenticated && hasValidToken()) {
    return <Navigate to="/dashboard/simulation" replace />;
  }
  return children;
}

function App() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route
          path="/dashboard/*"
          element={
            <RequireAuth>
              <Dashboard />
            </RequireAuth>
          }
        />
        <Route
          path="/auth/*"
          element={
            <GuestOnly>
              <Auth />
            </GuestOnly>
          }
        />
        <Route path="/main/*" element={<MainPage />} />
        {/* Marketing landing lives in this repo (`/main/*`). Public is pyxis-web on
            84 :5174. An already-authenticated visitor never stops here: /auth/* above
            bounces them on to the dashboard. */}
        <Route path="*" element={<Navigate to="/main/mainHome" replace />} />
      </Routes>
    </Suspense>
  );
}

export default App;
