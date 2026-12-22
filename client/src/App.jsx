import { Fragment, lazy, Suspense, useRef } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/context/auth";
import { RouteFallback } from "@/widgets/layout/route-fallback";
import { withAppBase } from "@/utils/appEnv";
import { hasValidToken } from "@/utils/constants";
import { DEFAULT_RETURN_PATH, returnPathFromSearch, signInPathFor } from "@/utils/returnPath";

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
  const location = useLocation();
  const wasSignedInRef = useRef(false);
  if (isAuthenticated) wasSignedInRef.current = true;
  // Validate live auth context + token expiry so cross-tab logout immediately
  // unmounts the dashboard and account/token switches remount it cleanly.
  if (!isAuthenticated || !hasValidToken() || !sessionKey) {
    // Remember the page for a visitor without a session (bookmark, shared link)
    // and for a token that expired in place. A session that ended here, by Sign
    // Out in this or another tab or by server rejection, must not hand its last
    // page to whoever signs in next. This render, not the navbar's navigate(),
    // decides: the router applies navigate() in a later transition.
    const signedOut = !isAuthenticated && wasSignedInRef.current;
    return <Navigate to={signedOut ? "/auth/sign-in" : signInPathFor(location)} replace />;
  }
  return <Fragment key={sessionKey}>{children}</Fragment>;
}

function GuestOnly({ children }) {
  const { isAuthenticated, user } = useAuth();
  const { search } = useLocation();
  // Evaluate live auth + token state on every route entry and cross-tab update
  // so Sign Out never redirect-loops back into the dashboard.
  if (isAuthenticated && hasValidToken()) {
    // login() renders this before sign-in's own navigate() runs, so both read the
    // same `next`. The shared demo always starts at Home.
    return <Navigate to={user?.demo ? DEFAULT_RETURN_PATH : returnPathFromSearch(search)} replace />;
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
