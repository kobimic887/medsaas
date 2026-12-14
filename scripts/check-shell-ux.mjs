import { simulationHistoryRows } from '../client/src/utils/simulationHistory.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => readFileSync(path.join(root, relativePath), 'utf8');
const navbar = read('client/src/widgets/layout/dashboard-navbar.jsx');
const dashboard = read('client/src/layouts/dashboard.jsx');
const dashboardhome = read('client/src/pages/dashboard/dashboardhome.jsx');
const controlpanel = read('client/src/pages/dashboard/controlpanel.jsx');
const literature = read('client/src/pages/dashboard/literature.jsx');
const contact = read('client/src/pages/main/contact-us.jsx');
const currency = read('client/src/utils/algo/algo.jsx');
const generation = read('client/src/pages/dashboard/generate-molecules.jsx');
const companyAdmin = read('client/src/pages/dashboard/company-admin.jsx');
const notifications = read('client/src/pages/dashboard/notifications.jsx');
const routes = read('client/src/routes.jsx');
const folding = read('client/src/pages/dashboard/protein-folding.jsx');
const gromacs = read('client/src/pages/dashboard/gromacs-md.jsx');
const glioblastoma = read('client/src/pages/dashboard/glioblastoma-predict.jsx');

const checks = [
  ['dashboard exposes a skip link to main content', dashboard.includes('SkipLink') && dashboard.includes('id="main-content"')],
  ['navbar token balance uses tabular numerals', navbar.includes('tabular-nums') && navbar.includes('Simulation Tokens:')],
  ['navbar validation requests are cancellable', navbar.includes('validateTokenAndLoadUser(controller.signal)') && navbar.includes('controller.abort()')],
  ['navbar validation fetch receives its signal', navbar.includes('method: "POST",\n        signal,')],
  ['navbar validation has a hard timeout', navbar.includes('NAVBAR_VALIDATE_TIMEOUT_MS') && navbar.includes('window.setTimeout(() => controller.abort(), NAVBAR_VALIDATE_TIMEOUT_MS)')],
  ['home activity fetch has a hard timeout', dashboardhome.includes('DASHBOARD_FETCH_TIMEOUT_MS') && dashboardhome.includes('controller.abort()')],
  ['History loads logs independently of the activity feed', controlpanel.includes("buildApiUrl('/simulation-logs')") && !controlpanel.includes("'/activity'") && !controlpanel.includes('activityData')],
  ['History timeout leaves loading and allows retry', /setLogsError\("Request timed out"\);\s*setLogsLoading\(false\);\s*}, CONTROL_PANEL_FETCH_TIMEOUT_MS/.test(controlpanel) && controlpanel.includes('Retry')],
  ['Home opens Simulation and prior activity is labeled History', /name: "home",\s*path: "\/simulation"/.test(routes) && /name: "history",\s*path: "\/controlpanel"/.test(routes) && navbar.includes('simulation: "Home"') && navbar.includes('controlpanel: "History"')],
  ['Scaffolding Hop retains the linker route and mobile destination', /name: "Scaffolding Hop",\s*path: "\/link-fragments"/.test(routes) && navbar.includes('"link-fragments": "Scaffolding Hop"') && navbar.includes('{ label: "Scaffolding Hop", path: "/dashboard/link-fragments" }')],
  ['home page does not show compute-admin URLs', !controlpanel.includes('Compute services') && !controlpanel.includes('fetchComputeEndpoints')],
  ['notifications activity fetch has a hard timeout', notifications.includes('NOTIFICATIONS_FETCH_TIMEOUT_MS') && notifications.includes('controller.abort()')],
  ['cart enquiry and review-page checkout have a hard timeout', navbar.includes('CART_FETCH_TIMEOUT_MS') && navbar.includes('Enquiry timed out') && read('client/src/pages/dashboard/review-order.jsx').includes('window.setTimeout(() => controller.abort(), 15000)') && read('client/src/pages/dashboard/review-order.jsx').includes('The request timed out')],
  ['dashboard home uses company wording, not workspace', dashboardhome.includes('company members') && dashboardhome.includes('in this company') && !dashboardhome.includes('workspace members')],
  ['protein folding stays readable in dark mode', folding.includes('dark:bg-slate-900') && folding.includes('dark:text-slate-100')],
  ['gromacs page stays readable in dark mode', gromacs.includes('dark:bg-slate-900') && gromacs.includes('dark:text-slate-100')],
  ['glioblastoma page stays readable in dark mode', glioblastoma.includes('dark:bg-slate-900') && glioblastoma.includes('dark:text-slate-100')],
  ['gromacs and glioblastoma requests abort on route exit', gromacs.includes('requestControllerRef.current?.abort()') && glioblastoma.includes('requestControllerRef.current?.abort()')],
  ['literature ghost chips stay readable in dark mode', literature.includes('variant="ghost"') && literature.includes('cb-activity-chip')],
  ['navbar initializes from the stored account', navbar.includes('useState(getStoredNavbarUser)')],
  ['page finder keyboard activation avoids editing and restores focus', navbar.includes('aria-keyshortcuts="Control+k Meta+k"') && navbar.includes("event.target.closest?.('input, textarea, select, [contenteditable]") && navbar.includes('previousFocus.current?.focus') && navbar.includes('onKeyDown={onFinderKey}')],
  ['mobile page finder has real destinations', navbar.includes('PAGE_DESTINATIONS') && navbar.includes('Find a dashboard page')],
  ['cart actions use non-blocking status UI', navbar.includes('showActionMessage') && !navbar.includes('alert(')],
  ['cart actions cannot be double-submitted', navbar.includes('disabled={cartAction !== null}')],
  ['cart actions abort on shell exit', navbar.includes('cartRequestControllerRef.current?.abort()') && navbar.includes('signal: controller.signal')],
  ['contact form describes the sender address honestly', contact.includes('Your email') && !contact.includes('Send to Email')],
  ['contact requests abort on route exit', contact.includes('requestControllerRef.current?.abort()') && contact.includes('signal: controller.signal')],
  ['contact form stays readable in dark mode', contact.includes('dark:text-slate-50') && contact.includes('dark:bg-slate-900') && contact.includes('dark:text-slate-100')],
  ['contact requests have a hard timeout', contact.includes('CONTACT_FETCH_TIMEOUT_MS') && contact.includes('controller.abort()')],
  ['external currency lookups have a hard timeout', currency.includes('AbortSignal.timeout(EXTERNAL_LOOKUP_TIMEOUT_MS)')],
  ['external currency lookups are shared per page session', currency.includes('exchangeRatePromise') && currency.includes('userCountryPromise')],
  ['external lookup payloads are validated', currency.includes('Number.isFinite(rate)') && currency.includes('/^[A-Z]{2}$/')],
  ['generated-molecule previews share one bounded fallback', generation.includes('showStructurePreviewFallback') && !generation.includes('maxRetries')],
  ['generated-molecule previews preserve the submitted SMILES', !generation.includes('simplifiedSmiles')],
  ['generated-molecule requests abort on route exit', generation.includes('requestControllerRef.current?.abort()') && generation.includes('signal: controller.signal')],
  ['company member removal uses inline confirmation', /Confirm removal of .*member\.username/.test(companyAdmin) && !companyAdmin.includes('window.confirm(')],
  ['company feedback uses one replaceable timer', companyAdmin.includes('messageTimerRef.current = window.setTimeout')],
  ['company feedback timer clears on route exit', companyAdmin.includes('window.clearTimeout(messageTimerRef.current)')],
  ['company admin fetches abort on route exit', companyAdmin.includes('refreshAll(controller.signal)') && companyAdmin.includes('return () => controller.abort()')],
];

const runs = Array.from({ length: 500 }, (_, id) => ({ id: String(id), status: 'completed' }));
runs[499] = { simulationKey: 'long-run-identifier-499', pdbId: 'TEST', SMILES: 'N%23C', status: 'failed' };
const initial = simulationHistoryRows(runs, ' ');
checks.push(['History renders a bounded batch and retains all rows for export', initial.visibleLogs.length === 25 && initial.matches.length === 500]);
checks.push(['History expands without losing the final record', simulationHistoryRows(runs, '', 500).visibleLogs.at(-1) === runs[499]]);
checks.push(['History filters beyond the first batch and displayed prefixes', ['identifier-499', 'test', ' FAILED ', 'N#C'].every((q) => simulationHistoryRows(runs, q).visibleLogs[0] === runs[499])]);
checks.push(['History preserves SMILES case and omits missing placeholders', ['n#c', 'N/A'].every((q) => !simulationHistoryRows(runs, q).matches.length)]);

// Exercise the visited latch across routes without loading a page or retaining
// any account state outside the authenticated DashboardShell instance.
const shellPrelude = dashboard.split('function DashboardShell() {')[1].split('\n  return (')[0];
const evaluateShell = new Function('useLocation', 'useState', 'routes', 'useMaterialTailwindController', 'useBranding', `${shellPrelude}\nreturn { homeActive, retained: homeVisited || homeActive };`);
const accountSession = {};
const visit = (pathname, session = accountSession) => evaluateShell(
  () => ({ pathname }),
  initial => {
    if (!Object.hasOwn(session, 'visited')) session.visited = initial;
    return [session.visited, value => { session.visited = value; }];
  },
  [{ layout: 'dashboard', pages: [{ path: '/simulation', element: {} }] }],
  () => [{ openSidenav: false }], () => ({ platformName: 'Pyxis', logo: null }),
);
checks.push(['Home does not load before its first visit', !visit('/dashboard/controlpanel').retained]);
checks.push(['first Home visit creates the active retained workspace', visit('/dashboard/simulation').retained]);
const away = visit('/dashboard/link-fragments');
checks.push(['leaving Home preserves its visited instance and deactivates it', away.retained && !away.homeActive]);
checks.push(['returning activates the retained Home workspace', visit('/dashboard/simulation/').homeActive]);
checks.push(['a new authenticated layout starts with no previous Home instance', !visit('/dashboard/controlpanel', {}).retained]);
checks.push(['Home uses a stable boundary outside the pathname-keyed routes', dashboard.includes('<div hidden={!homeActive} inert={homeActive ? undefined : \'\'}>') && dashboard.includes('React.cloneElement(homeRoute.element, { active: homeActive })') && dashboard.includes('pages.filter(({ path }) => path !== \'/simulation\' && path !== \'/link-fragments\')')]);
checks.push(['Scaffolding Hop keeps a single visited workspace across dashboard navigation', dashboard.includes('React.cloneElement(linkerRoute.element, { active: linkerActive })') && dashboard.includes('<div hidden={!linkerActive} inert={linkerActive ? undefined : \'\'}>') && dashboard.includes('<Route path="link-fragments" element={null} />')]);

// The sidebar controller and the 2xl: dock classes must switch at one width;
// withMT's 1320px 2xl left 1320–1535px screens with the sidebar over Home.
const dockWidth = Number(read('client/src/context/index.jsx').match(/SIDENAV_DOCK_MIN_WIDTH = (\d+)/)?.[1]);
const tailwind2xl = Number(read('client/tailwind.config.cjs').match(/screens: \{ "2xl": "(\d+)px" \}/)?.[1]);
checks.push(['sidebar dock width equals the Tailwind 2xl screen', dockWidth > 0 && dockWidth === tailwind2xl]);
checks.push(['sidenav closes on navigation using the shared dock width', read('client/src/widgets/layout/sidenav.jsx').includes('window.innerWidth < SIDENAV_DOCK_MIN_WIDTH')]);

const failures = checks.filter(([, passed]) => !passed).map(([label]) => label);
if (failures.length) {
  console.error('Dashboard shell UX regression check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`✓ Dashboard shell UX check passed (${checks.length} invariants)`);
