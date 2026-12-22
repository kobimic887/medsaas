// One name per page, shared by the browser tab and the dashboard top bar.
// Dashboard names match the sidebar menu in routes.jsx; check-shell-ux compares
// them. Kept free of routes.jsx so the signed-out layouts stay small, and of
// record names, because browser history outlives a sign-out.
const PAGE_TITLES = {
  dashboard: {
    simulation: "Home",
    controlpanel: "History",
    "link-fragments": "Scaffolding Hop",
    molstar3d: "Simulation Results",
    dashboardHome: "Dashboard",
    "company-admin": "Admin Panel",
    "pyxis-admin": "Pyxis Admin",
    notifications: "Notifications",
    moleculeviewer: "RdKit Visualiser",
    "generate-molecules": "MOLMIM Generate Molecules",
    "protein-folding": "Protein Folding",
    "deep-similarity": "Deep Similarity",
    "gromacs-md": "GROMACS MD",
    "glioblastoma-predict": "Glioblastoma Predict",
    literature: "Literature",
    "sar-explorer": "SAR Explorer",
    "review-order": "Review Order",
    "compound-orders": "Compound Orders",
    "paid-plans": "Plans & Credits",
  },
  // The landing page uses the platform name alone.
  main: {
    services: "Services",
    "about-us": "About",
    insights: "Insights",
    blog: "Insights",
    paidplansdescription: "Plans",
    "contact-us": "Contact",
  },
  auth: {
    "sign-in": "Sign In",
    "sign-up": "Sign Up",
  },
};

// The router matches paths case-insensitively, so the lookup does too.
const TITLES_BY_PATH = new Map(
  Object.entries(PAGE_TITLES).flatMap(([layout, pages]) =>
    Object.entries(pages).map(([slug, title]) => [`/${layout}/${slug}`.toLowerCase(), title]))
);

/** Page name for an app path, or "" for the landing page and unknown paths. */
export function pageTitleFor(pathname) {
  const path = String(pathname || "").replace(/\/+$/, "").toLowerCase();
  return TITLES_BY_PATH.get(path === "/dashboard" ? "/dashboard/simulation" : path) || "";
}

export function documentTitleFor(pathname, platformName) {
  const title = pageTitleFor(pathname);
  return title ? `${title} · ${platformName}` : platformName;
}
