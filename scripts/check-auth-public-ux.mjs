import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_RETURN_PATH, returnPathFromSearch, safeReturnPath, signInPathFor } from "../client/src/utils/returnPath.js";

// Public/auth UX for the live product: 84 pyxis-web :5174 (nginx :443 →
// 127.0.0.1:5174 since 2026-08-23). Vite :5173 is rollback only — do not
// retarget these checks at that tree.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");

const signIn = read("client/src/pages/auth/sign-in.jsx");
const signUp = read("client/src/pages/auth/sign-up.jsx");
const authShell = read("client/src/components/AuthShell.jsx");
const authLayout = read("client/src/layouts/auth.jsx");
const app = read("client/src/App.jsx");
const dashboardLayout = read("client/src/layouts/dashboard.jsx");
const mainLayout = read("client/src/layouts/mainpage.jsx");
const clientIndex = read("client/index.html");
const branding = read("client/src/config/branding.js");
const mainHome = read("client/src/pages/main/mainhome.jsx");
const aboutUs = read("client/src/pages/main/about-us.jsx");
const services = read("client/src/pages/main/services.jsx");
const servicesImages = read("client/src/data/servicesImages.js");
const insights = read("client/src/pages/main/insights.jsx");
const contactUs = read("client/src/pages/main/contact-us.jsx");
const tailwindCss = read("client/src/tailwind.css");
const navbar = read("client/src/widgets/layout/main-navbar.jsx");
const blog = read("client/src/pages/main/blog.jsx");
const blogContext = read("client/src/context/blog.jsx");
const authContext = read("client/src/context/auth.jsx");
const viewerStorage = read("client/src/utils/viewerStorage.js");
const resultsPage = read("client/src/pages/dashboard/molstar3d.jsx");
const signupServer = read("server/index.js");

const HOME = "/dashboard/simulation";
// Everything here must fall back to Home, whether typed raw or percent-encoded.
const hostileNext = [
  "//evil.example", "//evil.example/dashboard/simulation", "///evil.example", "https://evil.example/dashboard/controlpanel",
  "https:/dashboard/controlpanel", "javascript:alert(1)", "\\\\evil.example", "/\\evil.example", "/dashboard\\..\\auth",
  "/dashboard/\\evil.example", "/dashboard//evil.example", "/dashboard/../auth/sign-in", "/dashboard/./controlpanel/../../main",
  "/dashboard/%2e%2e/auth/sign-in", "/dashboard/%2f%2fevil.example", "/dashboard/%5cevil", "/%2fevil.example", "/dashboard%2fcontrolpanel",
  "/auth/sign-in", "/auth/sign-in?next=/dashboard/controlpanel", "/main/mainHome", "/", "", "/dashboard", "/dashboard/", "dashboard/controlpanel",
  " /dashboard/controlpanel", "/dashboard/controlpanel ", "/dashboard/control\tpanel", "/dashboard/controlpanel\n", "/dashboard/controlpanel?a=\\b", "/dashboard/controlpanel?a=\r\nb",
  "/staging/dashboard/controlpanel", "/dashboardx/controlpanel", "/dashboard/user@evil.example", `/dashboard/controlpanel?q=${"a".repeat(2100)}`,
];
const deepLinks = [
  "/dashboard/controlpanel", "/dashboard/link-fragments?job=abc-123", "/dashboard/molstar3d?pdb=7WH5&simulation=k%2F1",
  "/dashboard/compound-orders?order_id=o1&session_id=cs_test_1", "/dashboard/literature?q=a%20b%2Bc&u=https%3A%2F%2Fx.test",
];
const signInDemo = signIn.split("const handleDemoSession = async () => {")[1].split("\n  };")[0];
const requireAuth = app.split("function RequireAuth(")[1].split("\n}\n")[0];
const guestOnly = app.split("function GuestOnly(")[1].split("\n}\n")[0];

const checks = [
  ["public document title is the platform-name placeholder, not the Vite Macrocycles tab",
    clientIndex.includes("<title>%VITE_PLATFORM_NAME%</title>")
    && !clientIndex.includes("Pyxis-Discovery")
    && !clientIndex.includes("Macrocycles")],
  ["client brand fallback is Pyxis Discovery", branding.includes("|| 'Pyxis Discovery'")],
  ["public pages do not advertise dress rehearsal",
    !clientIndex.includes("dress rehearsal")
    && !mainHome.includes("dress rehearsal")
    && !authShell.includes("dress rehearsal")
    && !signIn.includes("dress rehearsal")],
  ["auth screens share one lightweight shell", signIn.includes('from "@/components/AuthShell"') && signUp.includes('from "@/components/AuthShell"')],
  ["auth layout exposes a skip link to main content", authLayout.includes("SkipLink") && authLayout.includes('id="main-content"')],
  ["marketing layout exposes a skip link to main content", mainLayout.includes("SkipLink") && mainLayout.includes('id="main-content"')],
  ["the auth brand links back to the public home", authShell.includes('to="/main/mainHome"')],
  ["sign-up no longer pulls in Material Tailwind", !signUp.includes("@material-tailwind/react")],
  ["sign-in requests abort on route exit", signIn.includes("requestControllerRef.current?.abort()")],
  ["sign-up requests abort on route exit", signUp.includes("requestControllerRef.current?.abort()")],
  ["sign-in tolerates non-JSON API failures", signIn.includes("res.json().catch(() => ({}))")],
  ["sign-up tolerates non-JSON API failures", signUp.includes("response.json().catch(() => ({}))")],
  ["sign-in fields expose autofill semantics", signIn.includes('autoComplete="username"') && signIn.includes('autoComplete="current-password"')],
  ["sign-up fields expose autofill semantics", ["email", "username", "new-password", "organization"].every((value) => signUp.includes(`autoComplete="${value}"`))],
  ["auth forms expose their busy state", signIn.includes("aria-busy={loading}") && signUp.includes("aria-busy={loading}")],
  ["auth password fields provide accessible show/hide toggles and distinct demo/sign-in loading states",
    signIn.includes('aria-pressed={shown}')
    && signIn.includes('activeAction === "demo"')
    && signIn.includes('activeAction === "signin"')
    && signUp.includes('aria-pressed={showPassword}')
    && signUp.includes('PASSWORD_CHECKS')
    && authShell.includes('cb-auth-back')],
  ["public navigation exposes maintained sections", ["Services", "About", "Insights", "Plans", "Contact"].every((label) => navbar.includes(`label: "${label}"`))],
  ["public navigation avoids nested button inside link and dismisses mobile menu on Escape and route change",
    navbar.includes('aria-label="Main navigation"')
    && !navbar.includes("<IconButton")
    && ![...navbar.matchAll(/<Link\b[^>]*>([\s\S]*?)<\/Link>/g)].some(([, inner]) => /<button\b/.test(inner))
    && navbar.includes('event.key === "Escape"')
    && navbar.includes("setMobileOpen(false);\n  }, [pathname])")],
  ["mobile navigation identifies its expanded state", navbar.includes("aria-expanded={mobileOpen}") && navbar.includes('aria-controls="main-mobile-navigation"')],
  ["signed-in mobile users can reach Home", navbar.includes('to="/dashboard/simulation"') && navbar.includes("Sign Out")],
  ["Home is the default return page", DEFAULT_RETURN_PATH === HOME && returnPathFromSearch("") === HOME && returnPathFromSearch("?next=") === HOME && safeReturnPath(null) === HOME && safeReturnPath(["/dashboard/controlpanel"]) === HOME],
  ...hostileNext.map((value) => [`return path rejects ${JSON.stringify(value).slice(0, 60)}`,
    safeReturnPath(value) === HOME
    && returnPathFromSearch(`?next=${encodeURIComponent(value)}`) === HOME
    && returnPathFromSearch(`?next=${encodeURIComponent(encodeURIComponent(value))}`) === HOME]),
  ["dashboard deep links survive the sign-in round trip with their query", deepLinks.every((link) => {
    const url = new URL(link, "https://app.test");
    const signInUrl = new URL(signInPathFor(url), "https://app.test");
    return signInUrl.pathname === "/auth/sign-in" && returnPathFromSearch(signInUrl.search) === link;
  })],
  ["Home, public and auth pages produce a plain sign-in link", ["/dashboard/simulation", "/dashboard", "/auth/sign-in", "/main/services", "/unknown"].every((pathname) => signInPathFor({ pathname }) === "/auth/sign-in") && signInPathFor() === "/auth/sign-in"],
  ["return paths drop fragments, and Stripe sessions everywhere but the order page",
    safeReturnPath("/dashboard/controlpanel?focus=sets#x") === "/dashboard/controlpanel?focus=sets"
    && safeReturnPath("/dashboard/paid-plans?success=1&session_id=cs_1") === "/dashboard/paid-plans?success=1"
    && safeReturnPath("/dashboard/molstar3d?session_id=cs_1") === "/dashboard/molstar3d"],
  ["password sign-in returns to the saved page and demo sign-in always opens Home",
    signIn.includes('navigate(safeReturnPath(searchParams.get("next")));')
    && signInDemo.includes('navigate("/dashboard/simulation")') && !signInDemo.includes("safeReturnPath")
    && guestOnly.includes("user?.demo ? DEFAULT_RETURN_PATH : returnPathFromSearch(search)")
    && !signIn.includes('/dashboard/controlpanel')],
  ["a new account lands on Home", signUp.includes('navigate("/dashboard/simulation")')],
  ["only a missing or expired session records the page; a signed-out one does not",
    requireAuth.includes("const signedOut = !isAuthenticated && wasSignedInRef.current;")
    && requireAuth.includes('to={signedOut ? "/auth/sign-in" : signInPathFor(location)}')
    && !read("client/src/widgets/layout/dashboard-navbar.jsx").includes("signInPathFor")],
  // A relative target on the "*" route resolves below the unknown address and redirects forever.
  ["dashboard default and unknown routes land on Home", dashboardLayout.includes('<Route index element={<Navigate to="simulation" replace />} />')
    && dashboardLayout.includes('<Route path="*" element={<Navigate to="/dashboard/simulation" replace />} />')],
  ["Tab from the username reaches the password before Forgot password?",
    signIn.indexOf('id="signin-password"') > 0 && signIn.indexOf('id="signin-password"') < signIn.lastIndexOf("Forgot password?")
    && signIn.indexOf('id="signin-username"') < signIn.indexOf('id="signin-password"')],
  ["unknown public and auth addresses open a real page instead of a blank one",
    authLayout.includes('<Route path="*" element={<Navigate to="/auth/sign-in" replace />} />')
    && mainLayout.includes('<Route path="*" element={<Navigate to="/main/mainHome" replace />} />')],
  ["sign-up address text is readable on the dark card", /\.cb-auth-details \{[^}]*color: #bccfcb;/.test(tailwindCss)],
  ["legacy blog bookmarks route to maintained Insights", blog.includes('<Navigate to="/main/insights" replace />')],
  ["blog context no longer fabricates published posts", !blogContext.includes("samplePosts") && !blogContext.includes("Welcome to Our Blog")],
  ["public pages do not eagerly initialize RDKit", !clientIndex.includes("window.loadRDKit().then")],
  ["marketing home contains no invented usage totals", !mainHome.includes("Labs Onboarded") && !mainHome.includes("Simulations Run") && !mainHome.includes("1M+")],
  ["marketing home omits unverified template claims", ["1B enumerated", "Revenue analytics", "growing network", "Score: 9.2", "ΔG: −8.4"].every((claim) => !mainHome.includes(claim))],
  ["marketing home honors reduced motion and renders hero immediately without scroll reveal lag",
    mainHome.includes("prefers-reduced-motion: reduce")
    && tailwindCss.includes("@media (prefers-reduced-motion: reduce)")
    && !mainHome.includes("Register Your Lab")],
  ["public marketing assets are base-aware with intrinsic dimensions and dark-mode styling",
    aboutUs.includes('withAppBase("/img/pyxis-hero.jpg")')
    && aboutUs.includes('loading="lazy"')
    && aboutUs.includes("width={2560}")
    && servicesImages.includes("withAppBase(")
    && services.includes("aspect-[16/10]")
    && services.includes("/main/contact-us?subject=")
    && insights.includes("dark:bg-slate-900")
    && contactUs.includes('API_CONFIG.buildApiUrl("/send-email")')
    && contactUs.includes('searchParams.get("subject")')
    && !contactUs.includes("-950/")],
  ["public signup creates isolated member accounts, never company owners", signupServer.includes("buildIsolatedCustomerRecords") && !signupServer.includes("const userRole = existingCompanyUsers === 0 ? 'owner' : 'member';")],
  ["owners are recognized as dashboard admins", authContext.includes('role === "owner" || role === "admin"')],
  ["demo sessions cannot open company-admin chrome", authContext.includes('if (user?.demo) return false;')],
  ["demo JWTs cannot call company-admin APIs", signupServer.includes("Demo sessions cannot manage company settings")],
  ["sign-in requests have a hard timeout", signIn.includes("AUTH_FETCH_TIMEOUT_MS") && signIn.includes("Request timed out. Please try again.")],
  ["sign-up requests have a hard timeout", signUp.includes("AUTH_FETCH_TIMEOUT_MS") && signUp.includes("Request timed out. Please try again.")],
  ["viewer storage includes every result key", viewerStorage.includes("'molstar_simulation_pairs'") && viewerStorage.includes("'diffdock_ligand_input'") && viewerStorage.includes("'molstar_display_pdb_id'")],
  ["account changes and logout clear stale session-scoped storage and remount private UI",
    authContext.includes("if (accountChanged) {\n      clearSessionClientStorage();")
    && authContext.includes("clearAuthStorage();")
    && authContext.includes("clearTabPrivateStorage();")
    && app.includes("<Fragment key={sessionKey}>{children}</Fragment>")],
  ["simulation results require a PDB, not an SDF bundle", resultsPage.includes("if (simulationKey && !pdbUrl && !displayPdbId)") && resultsPage.includes("clearViewerStorage()")],
  ["PDB share links clear old authenticated result keys", resultsPage.includes("if (!simulationParam)") && resultsPage.includes("localStorage.removeItem('molstar_simulation_key')")],
  ["empty results explain how to start", resultsPage.includes('No docking results yet. Run a simulation to see poses here.')],
];

const failures = checks.filter(([, passed]) => !passed).map(([label]) => label);
if (failures.length) {
  console.error("Auth/public UX regression check failed:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`✓ Auth/public UX check passed (${checks.length} invariants)`);
