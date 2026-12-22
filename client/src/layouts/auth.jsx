import { lazy, Suspense } from "react";
import { Navigate, Routes, Route, useLocation } from "react-router-dom";
import { RouteFallback } from "@/widgets/layout/route-fallback";
import { SkipLink } from "@/components/SkipLink";
import { StagingBanner } from "@/components/StagingBanner";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";

// Load auth screens directly rather than importing "@/routes", which pulls all
// dashboard route descriptors and Heroicons into the signed-out entry path.
const SignIn = lazy(() => import("@/pages/auth/sign-in"));
const SignUp = lazy(() => import("@/pages/auth/sign-up"));

export function Auth() {
  const { pathname } = useLocation();
  useDocumentTitle(pathname);
  return (
    <div className="relative min-h-screen w-full">
      <StagingBanner />
      <SkipLink />
      {/* Sign-in is lazy; Suspense is mandatory once it is. */}
      <main id="main-content">
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/sign-in" element={<SignIn />} />
            <Route path="/sign-up" element={<SignUp />} />
            {/* A mistyped or old link; an unmatched path renders an empty page. */}
            <Route path="*" element={<Navigate to="/auth/sign-in" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}

Auth.displayName = "/src/layout/Auth.jsx";

export default Auth;
