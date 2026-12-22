import { simulationHistoryRows } from '../client/src/utils/simulationHistory.js';
import {
  PAGE_DESTINATIONS,
  RECENT_PAGES_STORAGE_KEY,
  buildCommandGroups,
  buildContextActions,
  buildWorkspaceCommandItems,
  canCommitPrivateFetch,
  clearCommandPaletteStorage,
  createPrivateWorkLoader,
  formatPrivateFailureMessage,
  getVisiblePageDestinations,
  readRecentPagePaths,
  recordRecentPagePath,
  scoreCommandItem,
  shouldHandleCommandPaletteShortcut,
} from '../client/src/utils/commandPalette.js';
import {
  accountIdentityOf,
  classifyValidateTokenResponse,
  createTokenValidator,
  isAuthStorageEvent,
  isRoleSensitivePath,
  isSameAccount,
  isUserMatchingToken,
  readStoredAuthSession,
  sessionKeyFor,
} from '../client/src/utils/authSession.js';
import {
  OFFLINE_MESSAGE,
  appPathname,
  createAuthFetch,
  extractRequestAuth,
  isSameOrigin,
} from '../client/src/utils/authInterceptor.js';
import { installStorageNamespace, matchStorageEventKey } from '../client/src/utils/storageNamespace.js';
import { RESULT_BASELINE_STORAGE_KEY } from '../client/src/utils/resultViewStorage.js';
import { createCreditRefresher } from '../client/src/utils/creditRefresh.js';
import { CREDITS_CHANGED_EVENT, notifyCreditsChanged } from '../client/src/utils/sessionQueues.js';
import { documentTitleFor, pageTitleFor } from '../client/src/utils/pageTitles.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { initialsOf } from '../client/src/utils/initials.js';
import { routeScrollTarget } from '../client/src/utils/settleScroll.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => readFileSync(path.join(root, relativePath), 'utf8');
const navbar = read('client/src/widgets/layout/dashboard-navbar.jsx');
const commandPalette = read('client/src/widgets/layout/command-palette.jsx');
const authSession = read('client/src/utils/authSession.js');
const authContext = read('client/src/context/auth.jsx');
const appSrc = read('client/src/App.jsx');
const mainpage = read('client/src/layouts/mainpage.jsx');
const workspacePanel = read('client/src/components/workspace/WorkspacePanel.jsx');
const constants = read('client/src/utils/constants.js');
const viewerStorage = read('client/src/utils/viewerStorage.js');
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
  ['navbar validation requests are cancellable', navbar.includes('validateTokenAndLoadUser(controller.signal, pathname)') && navbar.includes('controller.abort()')],
  ['navbar validation fetch receives its signal and has a hard timeout',
    authSession.includes("method: 'POST'") && authSession.includes('signal: controller.signal')
    && authSession.includes('VALIDATE_TOKEN_TIMEOUT_MS') && authSession.includes('controller.abort()')],
  ['navbar validation handles 200 valid:false cleanup without transient sign-out',
    navbar.includes('validateSessionToken({')
    && navbar.includes('isRoleSensitivePath(currentPath)')
    && navbar.includes('outcome.status === "invalid"')
    && navbar.includes('authHandlersRef.current.clearAuthSession()')
    && navbar.includes('authHandlersRef.current.syncUser(outcome.user, token)')],
  ['home activity fetch has a hard timeout', dashboardhome.includes('DASHBOARD_FETCH_TIMEOUT_MS') && dashboardhome.includes('controller.abort()')],
  ['History loads logs independently of the activity feed', controlpanel.includes("buildApiUrl('/simulation-logs')") && !controlpanel.includes("'/activity'") && !controlpanel.includes('activityData')],
  ['History timeout leaves loading and allows retry', /setLogsError\("Request timed out"\);\s*setLogsLoading\(false\);[\s\S]*?CONTROL_PANEL_FETCH_TIMEOUT_MS/.test(controlpanel) && controlpanel.includes('Retry')],
  ['Home opens Simulation and prior activity is labeled History', /name: "home",\s*path: "\/simulation"/.test(routes) && /name: "history",\s*path: "\/controlpanel"/.test(routes) && pageTitleFor('/dashboard/simulation') === 'Home' && pageTitleFor('/dashboard/controlpanel') === 'History'],
  ['Scaffolding Hop retains the linker route and command palette destination', /name: "Scaffolding Hop",\s*path: "\/link-fragments"/.test(routes) && pageTitleFor('/dashboard/link-fragments') === 'Scaffolding Hop' && PAGE_DESTINATIONS.some((d) => d.label === 'Scaffolding Hop' && d.path === '/dashboard/link-fragments')],
  ['home page does not show compute-admin URLs', !controlpanel.includes('Compute services') && !controlpanel.includes('fetchComputeEndpoints')],
  ['notifications activity fetch has a hard timeout', notifications.includes('NOTIFICATIONS_FETCH_TIMEOUT_MS') && notifications.includes('controller.abort()')],
  ['cart enquiry and review-page checkout have a hard timeout', navbar.includes('CART_FETCH_TIMEOUT_MS') && navbar.includes('Enquiry timed out') && read('client/src/pages/dashboard/review-order.jsx').includes('window.setTimeout(() => controller.abort(), 15000)') && read('client/src/pages/dashboard/review-order.jsx').includes('The request timed out')],
  ['dashboard home uses company wording, not workspace', dashboardhome.includes('company members') && dashboardhome.includes('in this company') && !dashboardhome.includes('workspace members')],
  ['protein folding stays readable in dark mode', folding.includes('dark:bg-slate-900') && folding.includes('dark:text-slate-100')],
  ['gromacs page stays readable in dark mode', gromacs.includes('dark:bg-slate-900') && gromacs.includes('dark:text-slate-100')],
  ['glioblastoma page stays readable in dark mode', glioblastoma.includes('dark:bg-slate-900') && glioblastoma.includes('dark:text-slate-100')],
  ['gromacs and glioblastoma requests abort on route exit', gromacs.includes('requestControllerRef.current?.abort()') && glioblastoma.includes('requestControllerRef.current?.abort()')],
  ['literature ghost chips stay readable in dark mode', /const CHIP =\s*"[^"]*bg-gray-900\/10[^"]* cb-activity-chip"/.test(literature) && (literature.match(/className=\{CHIP\}/g) || []).length === 2],
  ['navbar derives display from live AuthContext with stored fallback', navbar.includes('getStoredNavbarUser(authUser)')],
  ['cross-tab auth listens to storage events, guards mount re-render, and remounts Dashboard on session switch',
    authContext.includes('window.addEventListener("storage", handleStorage)')
    && authContext.includes('isAuthStorageEvent(event, { isStaging: IS_STAGING_BUILD })')
    && authContext.includes('if (!sessionsMatch(sessionRef.current, initial))')
    && authContext.includes('if (!isUserMatchingToken(mergedUser, liveToken)) return false;')
    && appSrc.includes('<Fragment key={sessionKey}>{children}</Fragment>')],
  ['marketing layout imports MainNavbar and Footer directly instead of the layout barrel',
    mainpage.includes('from "@/widgets/layout/main-navbar"')
    && mainpage.includes('from "@/widgets/layout/footer"')
    && !mainpage.includes('from "@/widgets/layout"')],
  ['SearchHistory restore/event helpers split out so CommandPalette and WorkspacePanel avoid eager component import',
    commandPalette.includes("from '@/utils/searchHistory'")
    && !commandPalette.includes("from '@/components/SearchHistory'")
    && workspacePanel.includes("from '@/utils/searchHistory'")
    && !workspacePanel.includes("from '@/components/SearchHistory'")
    && controlpanel.includes('from "@/utils/searchHistory"')],
  ['command palette trigger, lazy modal, ARIA roles, focus trap and restore stay wired',
    navbar.includes('aria-keyshortcuts="Control+k Meta+k"')
    && navbar.includes('lazy(loadCommandPalette)')
    && navbar.includes('shouldHandleCommandPaletteShortcut')
    && navbar.includes('previousFocus.current')
    && navbar.includes('setOpenSidenav(dispatch, false)')
    && commandPalette.includes('createPortal(')
    && commandPalette.includes('role="dialog"')
    && commandPalette.includes('aria-modal="true"')
    && commandPalette.includes('role="combobox"')
    && commandPalette.includes('role="listbox"')
    && commandPalette.includes('role="option"')
    && commandPalette.includes('scrollIntoView')
    && commandPalette.includes("event.key === 'Tab'")
    && commandPalette.includes('event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229')],
  ['command palette uses refill-only restore, summary endpoints, partial failure retry, and auth cleanup clears recents (not viewer expiry)',
    commandPalette.includes('queueSavedSearchRestore')
    && !commandPalette.includes('queueSetReopen')
    && commandPalette.includes('summary: true')
    && commandPalette.includes('getSet(')
    && commandPalette.includes('createPrivateWorkLoader')
    && commandPalette.includes('retryFailedOnly: true')
    && commandPalette.includes('canCommitPrivateFetch')
    && commandPalette.includes('Authorization: `Bearer ${token}`')
    && !viewerStorage.includes('clearCommandPaletteStorage')
    && !viewerStorage.includes('clearResultViewStorage')
    && constants.includes('clearCommandPaletteStorage()')
    && constants.includes('clearResultViewStorage()')],
  ['navbar avatar shows the signed-in user\'s own initials, not a shared stock photo',
    navbar.includes('{initialsOf(user.name) || <UserIcon') && !/<img\b/.test(navbar) && !navbar.includes('avatar-72')
    && [['maria.jansen', 'MJ'], ['alice@lab.com', 'A'], ['Jan de Vries', 'JV'], ['élodie_o', 'ÉO'], ['', ''], [null, ''], ['...', '']].every(([name, want]) => initialsOf(name) === want)],
  ['navbar shortcut glyph uses the system font instead of the Roboto symbols file',
    navbar.includes('<span style={{ fontFamily: "system-ui, sans-serif" }}>{shortcutLabel}</span>')],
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
  ['generated-molecule previews use local drawings', generation.includes('<CompoundStructure smiles={smilesStr}') && !/pubchem|cactus/i.test(generation)],
  ['generated-molecule previews preserve the submitted SMILES', !generation.includes('simplifiedSmiles')],
  ['generated-molecule requests abort on route exit', generation.includes('requestControllerRef.current?.abort()') && generation.includes('signal: controller.signal')],
  ['company member removal uses inline confirmation', /Confirm removal of .*member\.username/.test(companyAdmin) && !companyAdmin.includes('window.confirm(')],
  ['company feedback uses one replaceable timer', companyAdmin.includes('messageTimerRef.current = window.setTimeout')],
  ['company feedback timer clears on route exit', companyAdmin.includes('window.clearTimeout(messageTimerRef.current)')],
  ['company admin fetches abort on route exit', companyAdmin.includes('refreshAll(controller.signal)') && companyAdmin.includes('return () => controller.abort()')],
];

// --- Browser tab titles and the top-bar page name ---------------------------
const layoutRoutes = (layout) => {
  const block = routes.slice(routes.indexOf('export const routes')).split(/\n {4}layout: "/).find((part) => part.startsWith(`${layout}"`)) || '';
  return [...block.matchAll(/\bname: "([^"]+)",\s*path: "([^"]+)"/g)].map(([, name, pagePath]) => ({ name, path: `/${layout}${pagePath}` }));
};
const dashboardRoutes = layoutRoutes('dashboard');
checks.push(['every dashboard route has a title equal to its sidebar name',
  dashboardRoutes.length === 19
  && dashboardRoutes.every(({ name, path: route }) => pageTitleFor(route).toLowerCase() === name.toLowerCase())]);
checks.push(['every public and auth route except the landing page has a title',
  layoutRoutes('main').length === 7 && layoutRoutes('auth').length === 2
  && [...layoutRoutes('main'), ...layoutRoutes('auth')].every(({ path: route }) => Boolean(pageTitleFor(route)) === (route !== '/main/mainHome'))]);
checks.push(['tab titles name the page and platform, ignore case and trailing slashes, and never echo unknown paths',
  documentTitleFor('/dashboard/paid-plans', 'Pyxis') === 'Plans & Credits · Pyxis'
  && documentTitleFor('/dashboard/PAID-plans/', 'Pyxis') === 'Plans & Credits · Pyxis'
  && documentTitleFor('/dashboard', 'Pyxis') === 'Home · Pyxis'
  && documentTitleFor('/main/mainHome', 'Pyxis') === 'Pyxis'
  && documentTitleFor('/dashboard/secret-molecule', 'Pyxis') === 'Pyxis']);
checks.push(['all three layouts set the tab title and the page name shows at every width',
  [navbar, mainpage, read('client/src/layouts/auth.jsx')].every((source) => source.includes('useDocumentTitle(pathname)'))
  && navbar.includes('id="breadcrumbs" className="hidden min-w-0 sm:block"')
  && /id="mobile-page-title" className="[^"]*truncate[^"]*sm:hidden"/.test(navbar)]);

const runs = Array.from({ length: 500 }, (_, id) => ({ id: String(id), status: 'completed' }));
runs[499] = { simulationKey: 'long-run-identifier-499', pdbId: 'TEST', SMILES: 'N%23C', status: 'failed' };
const initial = simulationHistoryRows(runs, ' ');
checks.push(['History renders a bounded batch and retains all rows for export', initial.visibleLogs.length === 25 && initial.matches.length === 500]);
checks.push(['History expands without losing the final record', simulationHistoryRows(runs, '', 500).visibleLogs.at(-1) === runs[499]]);
checks.push(['History filters beyond the first batch and displayed prefixes', ['identifier-499', 'test', ' FAILED ', 'N#C'].every((q) => simulationHistoryRows(runs, q).visibleLogs[0] === runs[499])]);
checks.push(['History preserves SMILES case and omits missing placeholders', ['n#c', 'N/A'].every((q) => !simulationHistoryRows(runs, q).matches.length)]);

// Exercise the actual History request loop with a controlled clock and no network.
{
  const source = controlpanel.slice(controlpanel.indexOf('  const fetchAdmetData ='), controlpanel.indexOf('  // Handle navigation to molstar3d'));
  const timers = new Map();
  const requests = [];
  let token = 'owner';
  let answer = { processing: { status: 'queued' } };
  let rows = [{ id: 'run' }, { id: 'untouched' }];
  const noop = () => {};
  const context = {
    window: {
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
    },
    getAuthToken: () => token, admetControllerRef: {}, admetRefreshTimerRef: {},
    API_CONFIG: { buildApiUrl: (url) => url }, CONTROL_PANEL_FETCH_TIMEOUT_MS: 5000,
    fetch: async (url) => { requests.push(url); return { ok: true, json: async () => answer }; },
    setShowAdmetPopup: noop, setCurrentSimulationId: noop, setCompoundIndex: noop,
    setAdmetLoading: noop, setAdmetData: noop, setUserSimulationLogs: (fn) => { rows = fn(rows); },
  };
  const load = new Function(...Object.keys(context), source + '\nreturn fetchAdmetData;')(...Object.values(context));
  const tick = async () => {
    const poll = [...timers.keys()].find((fn) => timers.get(fn) === 10000);
    timers.delete(poll);
    poll();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  await load('run');
  answer = { processing: { status: 'running' } };
  await tick();
  answer = { admet: { logP: 0 } };
  await tick();
  checks.push(['History polls read-only, updates one row and stops on completion',
    requests.length === 3 && !requests[0].includes('?') && requests.slice(1).every((url) => url.endsWith('?readOnly=1'))
      && rows[0].admet.logP === 0 && !rows[1].admet && timers.size === 0]);
  answer = { processing: { status: 'error' } };
  await load('run');
  checks.push(['Failed ADMET jobs do not loop', timers.size === 0]);
  answer = { processing: { status: 'queued' } };
  await load('run');
  token = 'another-owner';
  await tick();
  checks.push(['Account switch cancels the queued History refresh', requests.length === 5 && timers.size === 0]);
}

checks.push(['ADMET results open in a named native modal that returns focus to its button',
  /<dialog\s+ref=\{ref\}\s+aria-labelledby="history-admet-heading"\s+onClose=\{onClose\}/.test(controlpanel)
    && controlpanel.includes('ref.current.showModal();') && controlpanel.includes('returnFocusTo.current?.focus(')
    && controlpanel.includes('admetTriggerRef.current = e.currentTarget;') && !controlpanel.includes('fixed inset-0')]);

{
  const searches = read('client/src/components/SearchHistory.jsx');
  const linker = read('client/src/components/LinkFragmentHistory.jsx');
  checks.push(['History "Refresh all" reloads all four sections',
    controlpanel.includes('window.dispatchEvent(new Event(HISTORY_REFRESH_EVENT))') && controlpanel.includes('Refresh all')
      && [searches, linker, workspacePanel].every((source) => /addEventListener\(HISTORY_REFRESH_EVENT, (refresh|load)\)/.test(source)
        && /removeEventListener\(HISTORY_REFRESH_EVENT, (refresh|load)\)/.test(source))]);
  checks.push(['Refreshing never closes a project form that is being edited',
    workspacePanel.includes('if (editingProject) return undefined;') && workspacePanel.includes("status === 'loading' || editingProject")]);
  checks.push(['Linker history errors offer Retry and a refresh keeps the list',
    /Could not load linker searches: \{error\} <button[^>]*onClick=\{refresh\}>Retry</.test(linker) && linker.includes('jobs.length > 0 || (!loading && !error)')]);
  checks.push(['History keeps its filter on Back, in memory and for one session only',
    controlpanel.includes('leftHistoryView.sessionKey === sessionKey') && controlpanel.includes('navigationType === "POP"')
      && !/setItem\(/.test(controlpanel) && !controlpanel.includes('setSearchParams')]);
  checks.push(['History loading, empty and error messages sit outside the wide table', !controlpanel.includes('colSpan')]);
}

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

checks.push(['the top bar stays on screen: no scroll container between it and the page',
  /id="dashboard-layout" className="[^"]*\boverflow-x-clip\b/.test(dashboard) && !/className="[^"]*overflow-(x-)?hidden/.test(dashboard)
    && dashboard.includes('<header id="top-header" className="sticky top-0')]);
checks.push(['a new page opens at its top and Back returns to the old position',
  routeScrollTarget({ samePage: false, navigationType: 'PUSH', saved: 900 }) === 0
    && routeScrollTarget({ samePage: false, navigationType: 'REPLACE' }) === 0
    && routeScrollTarget({ samePage: false, navigationType: 'POP', saved: 900 }) === 900
    && routeScrollTarget({ samePage: false, navigationType: 'POP' }) === 0
    && dashboard.includes('useRouteScroll();') && mainpage.includes('useRouteScroll();')]);
checks.push(['filters, focus links and #sections never jump the page to the top',
  routeScrollTarget({ samePage: true, navigationType: 'PUSH', saved: 5 }) === null
    && routeScrollTarget({ samePage: false, navigationType: 'PUSH', hash: '#linker-history' }) === null]);

// The sidebar controller and the 2xl: dock classes must switch at one width;
// withMT's 1320px 2xl left 1320–1535px screens with the sidebar over Home.
const dockWidth = Number(read('client/src/context/index.jsx').match(/SIDENAV_DOCK_MIN_WIDTH = (\d+)/)?.[1]);
const tailwind2xl = Number(read('client/tailwind.config.cjs').match(/screens: \{ "2xl": "(\d+)px" \}/)?.[1]);
checks.push(['sidebar dock width equals the Tailwind 2xl screen', dockWidth > 0 && dockWidth === tailwind2xl]);
checks.push(['sidenav closes on navigation using the shared dock width', read('client/src/widgets/layout/sidenav.jsx').includes('window.innerWidth < SIDENAV_DOCK_MIN_WIDTH')]);

const sidenav = read('client/src/widgets/layout/sidenav.jsx');
const shellController = read('client/src/context/index.jsx');
checks.push(['sidebar logo opens Home inside the dashboard, never the marketing site',
  /<Link to="\/dashboard\/simulation" aria-label=\{`\$\{brandName\} home`\} onClick=\{closeDrawer\}/.test(sidenav) && !sidenav.includes('to="/"')]);
// Evaluate the real inert expression for every sidebar state.
const inertFor = new Function('sidenavDocked', 'openSidenav', `return ${sidenav.match(/inert=\{(.+?)\}\n/)[1]};`);
checks.push(['only a closed, undocked sidebar leaves the tab order',
  inertFor(false, false) === '' && inertFor(false, true) === undefined
  && inertFor(true, true) === undefined && inertFor(true, false) === undefined]);
// Default brand 500/600 and Material blue 500/600 are below 4.5:1 with white, either way round.
const faintClasses = ['widgets/layout/dashboard-navbar', 'widgets/layout/main-navbar', 'layouts/dashboard', 'components/workspace/WorkspacePanel',
  'components/SearchHistory', 'components/LinkFragmentHistory', 'pages/dashboard/controlpanel', 'pages/main/about-us', 'pages/main/contact-us',
  'pages/main/insights', 'pages/main/paidplansdescription', 'pages/main/services'].flatMap((name) =>
  [...read(`client/src/${name}.jsx`).matchAll(/"[^"\n]*"|'[^'\n]*'/g)].map(([text]) => ` ${text.slice(1, -1)} `)
    .filter((text) => (/\stext-white\s/.test(text) && /\sbg-(?:brand|blue)-[56]00\s/.test(text)) || (/\stext-brand-[56]00\s/.test(text) && !/\sh-\d/.test(text)))
    .map((text) => `${name}:${text}`));
if (faintClasses.length) console.error('faint text:', faintClasses);
checks.push(['History, top bar and public buttons and links use readable colour steps', faintClasses.length === 0
  && /html\.dark \.text-white\.dark\\:text-slate-950 \{\s*color: #03120f !important;/.test(read('client/src/tailwind.css'))]);
checks.push(['Escape cancels a delete prompt and closes the public menu without losing focus',
  /Confirm deleting \$\{name\}`\} onKeyDown=\{\(event\) => \{ if \(event\.key === 'Escape' && !busy\) onCancel\(\)/.test(workspacePanel)
  && /menuToggleRef\.current\?\.focus\(\);\s*setMobileOpen\(false\);/.test(read('client/src/widgets/layout/main-navbar.jsx'))]);
checks.push(['Tab stays inside the open sidebar drawer',
  sidenav.includes('if (event.key === "Tab") {') && sidenav.includes('!aside.contains(document.activeElement)')]);
checks.push(['sidebar drawer takes focus, closes on Escape and returns focus to the menu button',
  sidenav.includes('closeButtonRef.current?.focus(') && sidenav.includes('event.key !== "Escape"')
  && sidenav.includes('getElementById("mobile-menu-toggle")?.focus(') && navbar.includes('id="mobile-menu-toggle"')]);
const shellReducer = new Function(`${shellController.slice(shellController.indexOf('export function reducer'), shellController.indexOf('// Must equal')).replace('export ', '')} return reducer;`)();
const undocked = shellReducer({ openSidenav: true, sidenavDocked: true, sidenavType: 'white' }, { type: 'SIDENAV_DOCKED', value: false });
checks.push(['only crossing the dock width changes the drawer, not every resize',
  undocked.openSidenav === false && undocked.sidenavDocked === false && undocked.sidenavType === 'white'
  && shellController.includes("query.addEventListener('change', handleChange)")
  && !shellController.includes("addEventListener('resize'")]);

// --- Spotlight Command Palette executable regressions -----------------------
const memberPages = getVisiblePageDestinations({ isAdmin: false });
const adminPages = getVisiblePageDestinations({ isAdmin: true });
const requiredPagePaths = [
  '/dashboard/simulation', '/dashboard/controlpanel', '/dashboard/link-fragments',
  '/dashboard/molstar3d', '/dashboard/moleculeviewer', '/dashboard/generate-molecules',
  '/dashboard/protein-folding', '/dashboard/deep-similarity', '/dashboard/literature',
  '/dashboard/compound-orders', '/dashboard/paid-plans',
];
const forbiddenPagePaths = [
  '/dashboard/dashboardHome', '/dashboard/notifications', '/dashboard/sar-explorer',
  '/dashboard/gromacs-md', '/dashboard/glioblastoma-predict', '/dashboard/review-order',
];
checks.push(['command palette preserves all 11 visible destinations and hides menu-hidden routes',
  requiredPagePaths.every((p) => memberPages.some((d) => d.path === p))
  && forbiddenPagePaths.every((p) => !adminPages.some((d) => d.path === p))]);
checks.push(['command palette gates Admin Panel strictly by isAdmin',
  !memberPages.some((d) => d.path === '/dashboard/company-admin')
  && adminPages.some((d) => d.path === '/dashboard/company-admin')]);

const desktopHomeActions = buildContextActions({
  isDark: true, pathname: '/dashboard/simulation', canToggleSidenav: false, canFilterHistorySimulations: false, canCopyLink: true,
});
const mobileHistoryActions = buildContextActions({
  isDark: false, pathname: '/dashboard/controlpanel', canToggleSidenav: true, openSidenav: false, canFilterHistorySimulations: true, canCopyLink: false,
});
checks.push(['command palette hides unavailable actions and excludes destructive/purchasing actions',
  !desktopHomeActions.some((a) => a.actionId === 'toggle-sidenav' || a.actionId === 'filter-history-simulations')
  && desktopHomeActions.some((a) => a.actionId === 'toggle-theme' && a.label.includes('Light'))
  && mobileHistoryActions.some((a) => a.actionId === 'toggle-sidenav')
  && mobileHistoryActions.some((a) => a.actionId === 'filter-history-simulations')
  && !mobileHistoryActions.some((a) => a.actionId === 'copy-link')
  && [...desktopHomeActions, ...mobileHistoryActions].every((a) => !/delete|sign out|logout|checkout|buy|purchase|cart|review order/i.test(`${a.label} ${a.actionId}`))]);

const privateItems = buildWorkspaceCommandItems({
  projects: [
    { id: 'proj-egfr', name: 'EGFR Degraders', note: 'Kinase PROTAC series', links: [{ label: 'Summary', url: '/dashboard/simulation' }], updatedAt: '2026-12-18T10:00:00Z' },
  ],
  sets: [
    {
      id: 'set-lead',
      name: 'Macrocycle Lead Series',
      note: 'Top hits for follow-up',
      projectId: 'proj-egfr',
      rows: [{ id: '1', collection: 'real' }, { id: '2', collection: 'real' }],
      query: { source: 'real', mode: 'similarity', queries: ['C1CCCCCC1'], settings: { threshold: 0.7 }, rowLabels: [['RPX-101', 'RPX-102']] },
      updatedAt: '2026-12-19T09:00:00Z',
    },
    {
      id: 'set-legacy',
      name: 'Legacy Archive Set',
      note: 'Non-runnable legacy snapshot',
      projectId: null,
      rows: [],
      query: { source: 'asinex', mode: 'similarity', queries: ['CCO'] },
      updatedAt: '2026-12-10T09:00:00Z',
    },
  ],
  searches: [
    { searchId: 'srch-1', source: 'stock', mode: 'substructure', queries: ['c1ccccc1N'], settings: {}, lastRunAt: '2026-12-19T12:00:00Z' },
  ],
});
checks.push(['command palette marks runnable sets as Load in Home and non-runnable sets as History focus',
  privateItems.setItems.find((s) => s.id === 'set:set-lead')?.data.runnable === true
  && privateItems.setItems.find((s) => s.id === 'set:set-lead')?.hint === 'Load in Home'
  && privateItems.setItems.find((s) => s.id === 'set:set-legacy')?.data.runnable === false
  && privateItems.setItems.find((s) => s.id === 'set:set-legacy')?.hint === 'View in History']);

const topMatch = (query, opts = {}) => {
  const groups = buildCommandGroups({
    query,
    pages: opts.pages || memberPages,
    actions: opts.actions || desktopHomeActions,
    workspaceItems: opts.workspaceItems || privateItems,
    recentPaths: opts.recentPaths || ['/dashboard/protein-folding', '/dashboard/controlpanel'],
    currentPath: opts.currentPath || '/dashboard/simulation',
  });
  return groups[0]?.items[0] || null;
};

checks.push(['command palette ranks exact, alias, acronym, typo and multi-token queries accurately',
  topMatch('home')?.path === '/dashboard/simulation'
  && topMatch('molmim')?.path === '/dashboard/generate-molecules'
  && topMatch('openfold')?.path === '/dashboard/protein-folding'
  && topMatch('rdkit')?.path === '/dashboard/moleculeviewer'
  && topMatch('pf')?.path === '/dashboard/protein-folding'
  && topMatch('sh')?.path === '/dashboard/link-fragments'
  && topMatch('histroy')?.path === '/dashboard/controlpanel'
  && topMatch('fodling')?.path === '/dashboard/protein-folding'
  && topMatch('scafolding')?.path === '/dashboard/link-fragments'
  && topMatch('light theme')?.actionId === 'toggle-theme'
  && topMatch('egfr degraders')?.id === 'project:proj-egfr'
  && topMatch('macrocycle lead')?.id === 'set:set-lead'
  && topMatch('RPX-101')?.id === 'set:set-lead'
  && topMatch('c1ccccc1N')?.id === 'search:srch-1'
  && topMatch('zzzzqqqq999') === null]);

// Empty state: Recent (excluding current), Quick Actions, Saved Work, Pages, with unique IDs.
const emptyGroups = buildCommandGroups({
  query: '',
  pages: memberPages,
  actions: desktopHomeActions,
  workspaceItems: privateItems,
  recentPaths: ['/dashboard/simulation', '/dashboard/protein-folding', '/dashboard/company-admin', '/dashboard/controlpanel'],
  currentPath: '/dashboard/simulation',
});
const emptyFlatIds = emptyGroups.flatMap((g) => g.items.map((item) => item.id));
checks.push(['command palette empty state shows filtered Recent, Quick Actions, Saved Work and unique Pages',
  emptyGroups[0]?.id === 'recent'
  && emptyGroups[0].items.map((i) => i.path).join(',') === '/dashboard/protein-folding,/dashboard/controlpanel'
  && emptyGroups.some((g) => g.id === 'actions')
  && emptyGroups.some((g) => g.id === 'saved')
  && emptyGroups.some((g) => g.id === 'pages')
  && new Set(emptyFlatIds).size === emptyFlatIds.length]);

// Privacy-safe persistent recents + staging Storage.prototype isolation.
class PaletteStorage {
  #map = new Map();
  getItem(k) { return this.#map.has(k) ? this.#map.get(k) : null; }
  setItem(k, v) { this.#map.set(k, String(v)); }
  removeItem(k) { this.#map.delete(k); }
}
const memStore = new PaletteStorage();
recordRecentPagePath('/dashboard/protein-folding', memStore);
recordRecentPagePath('/dashboard/controlpanel?focus=project&id=secret-proj', memStore);
recordRecentPagePath('/dashboard/nonexistent-private-route', memStore);
memStore.setItem(RECENT_PAGES_STORAGE_KEY, JSON.stringify([
  '/dashboard/protein-folding',
  '/dashboard/controlpanel?id=private',
  'EGFR Degraders',
  'C1CCCCCC1',
  '/dashboard/link-fragments',
]));
const sanitizedRecents = readRecentPagePaths(memStore);
checks.push(['persistent recents reject private data, query strings and unknown paths',
  JSON.stringify(sanitizedRecents) === JSON.stringify(['/dashboard/protein-folding', '/dashboard/link-fragments'])]);
clearCommandPaletteStorage(memStore);
checks.push(['clearCommandPaletteStorage removes persisted recents', readRecentPagePaths(memStore).length === 0]);

// Verify staging Storage.prototype namespacing isolates recents from root.
const rootStorage = Object.freeze(new PaletteStorage());
rootStorage.setItem(RECENT_PAGES_STORAGE_KEY, JSON.stringify(['/dashboard/literature']));
installStorageNamespace(PaletteStorage);
checks.push(['staging storage namespace isolates command palette recents from root',
  readRecentPagePaths(rootStorage).length === 0
  && recordRecentPagePath('/dashboard/protein-folding', rootStorage)[0] === '/dashboard/protein-folding'
  && readRecentPagePaths(rootStorage)[0] === '/dashboard/protein-folding']);

// Stale-result guard on account switch, logout, token rotation, or abort.
checks.push(['stale private fetch guard rejects account switch, logout, token mismatch, old seq and abort',
  canCommitPrivateFetch({ requestSeq: 2, currentSeq: 2, requestAccountKey: 'u1::c1::live', currentAccountKey: 'u1::c1::live', requestToken: 't1', currentToken: 't1' }) === true
  && canCommitPrivateFetch({ requestSeq: 1, currentSeq: 2, requestAccountKey: 'u1::c1::live', currentAccountKey: 'u1::c1::live', requestToken: 't1', currentToken: 't1' }) === false
  && canCommitPrivateFetch({ requestSeq: 2, currentSeq: 2, requestAccountKey: 'u1::c1::live', currentAccountKey: 'u2::c2::live', requestToken: 't1', currentToken: 't1' }) === false
  && canCommitPrivateFetch({ requestSeq: 2, currentSeq: 2, requestAccountKey: 'u1::c1::live', currentAccountKey: '', requestToken: 't1', currentToken: null }) === false
  && canCommitPrivateFetch({ requestSeq: 2, currentSeq: 2, requestAccountKey: 'u1::c1::live', currentAccountKey: 'u1::c1::live', requestToken: 't1', currentToken: 't2' }) === false
  && canCommitPrivateFetch({ requestSeq: 2, currentSeq: 2, requestAccountKey: 'u1::c1::live', currentAccountKey: 'u1::c1::live', requestToken: 't1', currentToken: 't1', aborted: true }) === false]);

// Keyboard, IME, editable-target, and dialog safeguards.
const fakeTarget = (matchedSelector = null, isContentEditable = false) => ({
  isContentEditable,
  closest: (sel) => (matchedSelector && sel.includes(matchedSelector) ? { selector: matchedSelector } : null),
});
checks.push(['shortcut safeguard enforces editable, dialog, IME and modifier rules',
  shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, target: fakeTarget() }) === 'open'
  && shouldHandleCommandPaletteShortcut({ key: 'K', ctrlKey: true, target: fakeTarget() }) === 'open'
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, target: fakeTarget() }, { isOpen: true }) === 'close'
  && shouldHandleCommandPaletteShortcut({ key: 'Escape', target: fakeTarget() }, { isOpen: true }) === 'close'
  && shouldHandleCommandPaletteShortcut({ key: 'Escape', target: fakeTarget() }, { isOpen: false }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, isComposing: true, target: fakeTarget() }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, keyCode: 229, target: fakeTarget() }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, shiftKey: true, target: fakeTarget() }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, altKey: true, target: fakeTarget() }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, repeat: true, target: fakeTarget() }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, defaultPrevented: true, target: fakeTarget() }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, target: fakeTarget('input') }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, target: fakeTarget('textarea') }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, target: fakeTarget(null, true) }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, target: fakeTarget('dialog') }) === null
  && shouldHandleCommandPaletteShortcut({ key: 'k', metaKey: true, target: fakeTarget() }, { hasOtherModal: true }) === null]);
checks.push(['exact match outranks typo match for identical item',
  scoreCommandItem(memberPages.find((p) => p.path === '/dashboard/controlpanel'), 'history')
  > scoreCommandItem(memberPages.find((p) => p.path === '/dashboard/controlpanel'), 'histroy')]);

// --- Summary workspace items in Spotlight -----------------------------------
const summaryWorkspace = buildWorkspaceCommandItems({
  projects: [
    { id: 'proj-sum', name: 'Summary Kinase Project', note: 'No links field on summary', updatedAt: '2026-12-19T10:00:00Z' },
  ],
  sets: [
    {
      id: 'set-sum-run',
      name: 'Summary Runnable Set',
      note: 'Summary set with query',
      projectId: 'proj-sum',
      rowCount: 14,
      hasQuery: true,
      rowLabels: ['RPX-777', 'BAS 888'],
      updatedAt: '2026-12-19T11:00:00Z',
    },
    {
      id: 'set-sum-norun',
      name: 'Summary Static Set',
      note: 'No query stored',
      projectId: null,
      rowCount: 3,
      hasQuery: false,
      rowLabels: ['BAS 999'],
      updatedAt: '2026-12-18T11:00:00Z',
    },
  ],
  searches: [],
});
checks.push(['command palette handles ?summary=1 sets & projects and indexes flat rowLabels',
  summaryWorkspace.setItems.find((s) => s.id === 'set:set-sum-run')?.data.runnable === true
  && summaryWorkspace.setItems.find((s) => s.id === 'set:set-sum-run')?.data.needsDetail === true
  && summaryWorkspace.setItems.find((s) => s.id === 'set:set-sum-run')?.subtitle.includes('14 compounds')
  && summaryWorkspace.setItems.find((s) => s.id === 'set:set-sum-norun')?.data.runnable === false
  && summaryWorkspace.setItems.find((s) => s.id === 'set:set-sum-norun')?.hint === 'View in History'
  && summaryWorkspace.projectItems.find((p) => p.id === 'project:proj-sum')?.subtitle.includes('1 saved set')
  && topMatch('RPX-777', { workspaceItems: summaryWorkspace })?.id === 'set:set-sum-run'
  && topMatch('Summary Kinase', { workspaceItems: summaryWorkspace })?.id === 'project:proj-sum']);

// --- Cross-tab auth session & staging storage-event isolation ---------------
const makeJwt = (payload) => {
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`;
};
const futureExp = Math.floor(Date.now() / 1000) + 3600;
const pastExp = Math.floor(Date.now() / 1000) - 60;
const tokenAlice1 = makeJwt({ username: 'alice', companyId: 'comp-a', role: 'admin', exp: futureExp, jti: '1' });
const tokenAlice2 = makeJwt({ username: 'alice', companyId: 'comp-a', role: 'admin', exp: futureExp + 10, jti: '2' });
const tokenBob = makeJwt({ username: 'bob', companyId: 'comp-b', role: 'member', exp: futureExp, jti: '3' });
const tokenExpired = makeJwt({ username: 'alice', companyId: 'comp-a', role: 'admin', exp: pastExp });

const mockLocal = new PaletteStorage();
const mockSession = new PaletteStorage();
checks.push(['storage event matcher enforces production vs staging namespace isolation',
  isAuthStorageEvent({ key: 'access_token', storageArea: mockLocal }, { isStaging: false, targetStorage: mockLocal }) === true
  && isAuthStorageEvent({ key: 'pxstg__access_token', storageArea: mockLocal }, { isStaging: false, targetStorage: mockLocal }) === false
  && isAuthStorageEvent({ key: 'pxstg__access_token', storageArea: mockLocal }, { isStaging: true, targetStorage: mockLocal }) === true
  && isAuthStorageEvent({ key: 'access_token', storageArea: mockLocal }, { isStaging: true, targetStorage: mockLocal }) === false
  && isAuthStorageEvent({ key: null, storageArea: mockLocal }, { isStaging: true, targetStorage: mockLocal }) === true
  && isAuthStorageEvent({ key: 'access_token', storageArea: mockSession }, { isStaging: false, targetStorage: mockLocal }) === false
  && matchStorageEventKey('pxstg__moleculeCart', ['moleculeCart'], { isStaging: true }) === true
  && matchStorageEventKey('moleculeCart', ['moleculeCart'], { isStaging: true }) === false]);

// Torn cross-tab write detection (user_info = Bob while access_token is still Alice's JWT).
const authStore = new PaletteStorage();
authStore.setItem('user_info', JSON.stringify({ username: 'alice', companyId: 'comp-a', role: 'admin', simulationTokens: 50 }));
authStore.setItem('access_token', tokenAlice1);
const aliceSession1 = readStoredAuthSession(authStore);
authStore.setItem('user_info', JSON.stringify({ username: 'alice', companyId: 'comp-a', role: 'admin', simulationTokens: 48 }));
const aliceSessionUpdated = readStoredAuthSession(authStore);
authStore.setItem('access_token', tokenAlice2);
const aliceSessionRotated = readStoredAuthSession(authStore);
authStore.setItem('user_info', JSON.stringify({ username: 'bob', companyId: 'comp-b', role: 'member' }));
const tornSwitch = readStoredAuthSession(authStore);
authStore.setItem('access_token', tokenBob);
const bobSession = readStoredAuthSession(authStore);
authStore.setItem('access_token', tokenExpired);
const expiredSession = readStoredAuthSession(authStore);
checks.push(['readStoredAuthSession detects torn switches, rotates sessionKey on new token, and preserves sessionKey on token-count refresh',
  aliceSession1.authenticated === true
  && aliceSessionUpdated.authenticated === true
  && aliceSession1.sessionKey === aliceSessionUpdated.sessionKey
  && aliceSessionRotated.authenticated === true
  && aliceSessionRotated.sessionKey !== aliceSession1.sessionKey
  && tornSwitch.authenticated === false && tornSwitch.torn === true
  && bobSession.authenticated === true && bobSession.sessionKey !== aliceSessionRotated.sessionKey
  && expiredSession.authenticated === false && expiredSession.hasStaleKeys === true]);

// --- Real server auth payloads: stable accountIdentityOf on metadata enrichment & torn demo detection ---
const realSigninJwt = makeJwt({
  username: 'alice',
  email: 'alice@lab.com',
  userId: '65f000000000000000000001',
  companyId: 'comp-a',
  companyName: 'Pyxis Labs',
  role: 'member',
  exp: futureExp,
});
const realSigninUser = {
  username: 'alice',
  email: 'alice@lab.com',
  companyId: 'comp-a',
  companyName: 'Pyxis Labs',
  role: 'member',
  simulationTokens: 20,
  verified: true,
  mustChangePassword: false,
};
const realValidateUser = {
  _id: '65f000000000000000000001',
  username: 'alice',
  email: 'alice@lab.com',
  companyId: 'comp-a',
  companyName: 'Pyxis Labs',
  role: 'member',
  simulationTokens: 19,
  verified: true,
  active: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const realSignupJwt = makeJwt({
  username: 'newowner',
  email: 'owner@lab.com',
  userId: '65f000000000000000000002',
  companyId: 'comp-new',
  companyName: 'New Co',
  role: 'owner',
  exp: futureExp,
});
const realSignupUser = {
  username: 'newowner',
  email: 'owner@lab.com',
  companyId: 'comp-new',
  companyName: 'New Co',
  role: 'owner',
  simulationTokens: 10,
  verified: true,
  mustChangePassword: false,
};
const realSignupValidateUser = {
  ...realSignupUser,
  _id: '65f000000000000000000002',
  active: true,
};
const realDemoJwt = makeJwt({
  username: 'alice',
  email: 'alice@lab.com',
  userId: '65f000000000000000000001',
  companyId: 'comp-a',
  companyName: 'Pyxis Labs',
  role: 'owner',
  demo: true,
  exp: futureExp,
});
const realDemoUser = {
  username: 'alice',
  email: 'alice@lab.com',
  companyId: 'comp-a',
  companyName: 'Pyxis Labs',
  role: 'owner',
  simulationTokens: 50,
  verified: true,
  mustChangePassword: false,
  demo: true,
};
const realDemoValidateMerged = {
  _id: '65f000000000000000000001',
  ...realDemoUser,
  active: true,
};
const stagingDemoJwt = makeJwt({
  username: 'pyxis-staging-tester',
  email: 'staging-tester@pyxis-discovery.test',
  companyId: null,
  companyName: null,
  role: 'member',
  demo: true,
  simulationTokens: 20,
  verified: true,
  exp: futureExp,
});
const stagingDemoUser = {
  username: 'pyxis-staging-tester',
  email: 'staging-tester@pyxis-discovery.test',
  companyId: null,
  companyName: null,
  role: 'member',
  simulationTokens: 20,
  verified: true,
  mustChangePassword: false,
  demo: true,
};
const realSigninJwt2 = makeJwt({
  username: 'alice',
  email: 'alice@lab.com',
  userId: '65f000000000000000000001',
  companyId: 'comp-a',
  companyName: 'Pyxis Labs',
  role: 'member',
  exp: futureExp + 30,
});

checks.push(['accountIdentityOf and sessionKeyFor stay stable across signin/signup/demo -> validate-token _id enrichment while isolating real account/token changes',
  accountIdentityOf(realSigninUser) === accountIdentityOf(realValidateUser)
  && sessionKeyFor(realSigninUser, realSigninJwt) === sessionKeyFor(realValidateUser, realSigninJwt)
  && isSameAccount(realSigninUser, realValidateUser) === true
  && sessionKeyFor(realSignupUser, realSignupJwt) === sessionKeyFor(realSignupValidateUser, realSignupJwt)
  && sessionKeyFor(realDemoUser, realDemoJwt) === sessionKeyFor(realDemoValidateMerged, realDemoJwt)
  && sessionKeyFor(stagingDemoUser, stagingDemoJwt) === sessionKeyFor({ ...stagingDemoUser, _id: 'demo-id' }, stagingDemoJwt)
  // Genuine changes remain strictly isolated:
  && sessionKeyFor(realSigninUser, realSigninJwt) !== sessionKeyFor(realSigninUser, realSigninJwt2)
  && accountIdentityOf(realSigninUser) !== accountIdentityOf(realDemoUser)
  && accountIdentityOf(realSigninUser) !== accountIdentityOf({ ...realSigninUser, companyId: 'comp-b' })
  && accountIdentityOf(realSigninUser) !== accountIdentityOf({ ...realSigninUser, username: 'bob' })]);

const tornDemoStore = new PaletteStorage();
tornDemoStore.setItem('user_info', JSON.stringify(realDemoUser));
tornDemoStore.setItem('access_token', realSigninJwt);
const tornDemoOverLive = readStoredAuthSession(tornDemoStore);

tornDemoStore.setItem('user_info', JSON.stringify(realSigninUser));
tornDemoStore.setItem('access_token', realDemoJwt);
const tornLiveOverDemo = readStoredAuthSession(tornDemoStore);

tornDemoStore.setItem('user_info', JSON.stringify({ ...realSigninUser, companyId: null }));
tornDemoStore.setItem('access_token', realSigninJwt);
const tornCompanyNull = readStoredAuthSession(tornDemoStore);

checks.push(['isUserMatchingToken catches torn demo:true vs omitted-demo and companyId null vs non-null writes',
  isUserMatchingToken(realSigninUser, realSigninJwt) === true
  && isUserMatchingToken(realSignupUser, realSignupJwt) === true
  && isUserMatchingToken(realDemoUser, realDemoJwt) === true
  && isUserMatchingToken(stagingDemoUser, stagingDemoJwt) === true
  && isUserMatchingToken(realDemoUser, realSigninJwt) === false
  && isUserMatchingToken(realSigninUser, realDemoJwt) === false
  && isUserMatchingToken({ ...realSigninUser, companyId: null }, realSigninJwt) === false
  && tornDemoOverLive.authenticated === false && tornDemoOverLive.torn === true
  && tornLiveOverDemo.authenticated === false && tornLiveOverDemo.torn === true
  && tornCompanyNull.authenticated === false && tornCompanyNull.torn === true]);

// --- authInterceptor delayed same-origin 401 & Request+init override tests --
const sampleRequestWithOld = new Request('https://pyxis.example/api/activity', {
  headers: { Authorization: `Bearer ${tokenAlice1}` },
});
checks.push(['authInterceptor extractRequestAuth handles Request, Headers, tuples, and init.headers overrides',
  extractRequestAuth('/api/a', { headers: { Authorization: `Bearer ${tokenAlice1}` } }).token === tokenAlice1
  && extractRequestAuth('/api/a', { headers: new Headers({ authorization: `bearer ${tokenAlice1}` }) }).token === tokenAlice1
  && extractRequestAuth('/api/a', { headers: [['Authorization', `Bearer ${tokenAlice1}`]] }).token === tokenAlice1
  && extractRequestAuth(sampleRequestWithOld).token === tokenAlice1
  && extractRequestAuth(sampleRequestWithOld, { method: 'POST' }).token === tokenAlice1
  && extractRequestAuth(sampleRequestWithOld, { headers: { Authorization: `Bearer ${tokenBob}` } }).token === tokenBob
  && extractRequestAuth(sampleRequestWithOld, { headers: {} }).kind === 'none'
  && extractRequestAuth(sampleRequestWithOld, { headers: new Headers({ 'X-Test': '1' }) }).kind === 'none'
  && extractRequestAuth('/api/basic', { headers: { Authorization: 'Basic dXNlcjpwYXNz' } }).kind === 'other'
  && extractRequestAuth('/api/bare').kind === 'none'
  && isSameOrigin('/api/a', { href: 'https://pyxis.example/dashboard/simulation', origin: 'https://pyxis.example' }) === true
  && isSameOrigin('//evil.example/api/a', { href: 'https://pyxis.example/dashboard/simulation', origin: 'https://pyxis.example' }) === false
  && isSameOrigin('https://api.stripe.com/v1/charges', { href: 'https://pyxis.example/dashboard/simulation', origin: 'https://pyxis.example' }) === false
  && appPathname('/staging/auth/sign-in', '/staging') === '/auth/sign-in']);

async function runInterceptorScenario(fn, basePath = '') {
  const store = new PaletteStorage();
  const loc = { href: 'https://pyxis.example/dashboard/simulation', pathname: '/dashboard/simulation', origin: 'https://pyxis.example' };
  let clears = 0;
  const redirects = [];
  let responder = async () => ({ status: 401 });
  const authFetch = createAuthFetch({
    originalFetch: (input, init) => responder(input, init),
    getLocation: () => loc,
    getStorage: () => store,
    basePath,
    onClearAuth: () => {
      clears += 1;
      store.removeItem('user_info');
      store.removeItem('access_token');
      store.removeItem('auth_token');
    },
    onRedirect: (p) => { redirects.push(p); },
  });
  return fn({ store, loc, authFetch, setResponder: (r) => { responder = r; }, getState: () => ({ clears, redirects }) });
}

// 1. Delayed same-origin 401 for Alice's old token after cross-tab switch to Bob must NOT clear Bob.
const delayedSwitchSafe = await runInterceptorScenario(async ({ store, authFetch, setResponder, getState }) => {
  store.setItem('user_info', JSON.stringify(realSigninUser));
  store.setItem('access_token', realSigninJwt);
  store.setItem('auth_token', realSigninJwt);
  let resolveOld;
  setResponder(() => new Promise((resolve) => { resolveOld = () => resolve({ status: 401 }); }));
  const inflight = authFetch('/api/activity', { headers: { Authorization: `Bearer ${realSigninJwt}` } });
  // Another tab switches to Bob while Alice's request is in flight.
  store.setItem('user_info', JSON.stringify({ username: 'bob', companyId: 'comp-b', role: 'member' }));
  store.setItem('access_token', tokenBob);
  store.setItem('auth_token', tokenBob);
  resolveOld();
  await inflight;
  return getState().clears === 0 && getState().redirects.length === 0 && store.getItem('access_token') === tokenBob;
});

// 2. Delayed 401 during mid-login torn write (user_info = Bob written, access_token still Alice) must NOT clear Bob.
const delayedTornUserSafe = await runInterceptorScenario(async ({ store, authFetch, setResponder, getState }) => {
  store.setItem('user_info', JSON.stringify(realSigninUser));
  store.setItem('access_token', realSigninJwt);
  store.setItem('auth_token', realSigninJwt);
  let resolveOld;
  setResponder(() => new Promise((resolve) => { resolveOld = () => resolve({ status: 401 }); }));
  const inflight = authFetch('/api/activity', { headers: { Authorization: `Bearer ${realSigninJwt}` } });
  // Mid-login step 1: user_info updated to Bob before access_token is written.
  store.setItem('user_info', JSON.stringify({ username: 'bob', companyId: 'comp-b', role: 'member' }));
  resolveOld();
  await inflight;
  return getState().clears === 0 && getState().redirects.length === 0 && store.getItem('user_info')?.includes('bob');
});

// 3. Delayed 401 during mid-login torn write switching live -> demo for the SAME user must NOT clear.
const delayedTornDemoSafe = await runInterceptorScenario(async ({ store, authFetch, setResponder, getState }) => {
  store.setItem('user_info', JSON.stringify(realSigninUser));
  store.setItem('access_token', realSigninJwt);
  store.setItem('auth_token', realSigninJwt);
  let resolveOld;
  setResponder(() => new Promise((resolve) => { resolveOld = () => resolve({ status: 401 }); }));
  const inflight = authFetch('/api/activity', { headers: { Authorization: `Bearer ${realSigninJwt}` } });
  store.setItem('user_info', JSON.stringify(realDemoUser));
  resolveOld();
  await inflight;
  return getState().clears === 0 && getState().redirects.length === 0 && store.getItem('user_info')?.includes('"demo":true');
});

// 4. Delayed 401 during post-logout mid-login (user_info = Bob written, access_token null) must NOT clear Bob.
const delayedPostLogoutTornSafe = await runInterceptorScenario(async ({ store, authFetch, setResponder, getState }) => {
  store.setItem('user_info', JSON.stringify(realSigninUser));
  store.setItem('access_token', realSigninJwt);
  let resolveOld;
  setResponder(() => new Promise((resolve) => { resolveOld = () => resolve({ status: 401 }); }));
  const inflight = authFetch('/api/activity', { headers: { Authorization: `Bearer ${realSigninJwt}` } });
  store.removeItem('access_token');
  store.setItem('user_info', JSON.stringify({ username: 'bob', companyId: 'comp-b', role: 'member' }));
  resolveOld();
  await inflight;
  return getState().clears === 0 && store.getItem('user_info')?.includes('bob');
});

// 4b. A dropped connection reads as plain English; aborts and other hosts keep their own error.
const connectionErrorText = await runInterceptorScenario(async ({ authFetch, setResponder, getState }) => {
  const fail = (error, url) => {
    setResponder(async () => { throw error; });
    return authFetch(url).catch((caught) => caught);
  };
  const dropped = new TypeError('Failed to fetch');
  const abort = new DOMException('stopped', 'AbortError');
  const own = await fail(dropped, '/api/activity');
  return own.message === OFFLINE_MESSAGE && own instanceof TypeError && own.cause === dropped
    && await fail(abort, '/api/activity') === abort
    && await fail(dropped, 'https://other.example/x') === dropped
    && getState().clears === 0;
});

// 5. Request + init.headers override: stale Request header overridden by active token DOES log out;
//    active Request header overridden by stale token does NOT log out.
const requestInitOverrideBehavior = await runInterceptorScenario(async ({ store, authFetch, getState }) => {
  store.setItem('user_info', JSON.stringify({ username: 'bob', companyId: 'comp-b', role: 'member' }));
  store.setItem('access_token', tokenBob);
  store.setItem('auth_token', tokenBob);
  // Active token in Request overridden by stale Alice token in init.headers -> ignore 401.
  const reqActive = new Request('https://pyxis.example/api/logs', { headers: { Authorization: `Bearer ${tokenBob}` } });
  await authFetch(reqActive, { headers: { Authorization: `Bearer ${tokenAlice1}` } });
  const ignoredStaleInit = getState().clears === 0 && store.getItem('access_token') === tokenBob;
  // Stale Alice token in Request overridden by active Bob token in init.headers -> log out Bob.
  const reqStale = new Request('https://pyxis.example/api/logs', { headers: { Authorization: `Bearer ${tokenAlice1}` } });
  await authFetch(reqStale, { headers: { Authorization: `Bearer ${tokenBob}` } });
  return ignoredStaleInit && getState().clears === 1 && getState().redirects.length === 1 && store.getItem('access_token') === null;
});

// 6. Active-session concurrent 401s still log out exactly once; bare/other-auth 401 logs out when session unchanged,
//    and cross-origin or /auth/* 401 never logs out.
const preservesCurrent401Semantics = await runInterceptorScenario(async ({ store, loc, authFetch, getState }) => {
  store.setItem('user_info', JSON.stringify(realSigninUser));
  store.setItem('access_token', realSigninJwt);
  store.setItem('auth_token', realSigninJwt);
  // Cross-origin ignored:
  await authFetch('https://api.stripe.com/v1/charges', { headers: { Authorization: `Bearer ${realSigninJwt}` } });
  // /auth/sign-in ignored:
  loc.pathname = '/auth/sign-in';
  await authFetch('/api/signin', { headers: { Authorization: `Bearer ${realSigninJwt}` } });
  const skippedAuthAndCross = getState().clears === 0 && store.getItem('access_token') === realSigninJwt;
  // Concurrent active-session 401s trigger single clear + redirect:
  loc.pathname = '/dashboard/simulation';
  await Promise.all([
    authFetch('/api/activity', { headers: { Authorization: `Bearer ${realSigninJwt}` } }),
    authFetch('/api/simulation-logs', { headers: { Authorization: `Bearer ${realSigninJwt}` } }),
  ]);
  return skippedAuthAndCross && getState().clears === 1 && getState().redirects.length === 1 && store.getItem('access_token') === null;
});

const bareAndOtherAuthPreserved = await runInterceptorScenario(async ({ store, authFetch, setResponder, getState }) => {
  store.setItem('user_info', JSON.stringify(realSigninUser));
  store.setItem('access_token', realSigninJwt);
  store.setItem('auth_token', realSigninJwt);
  // Bare fetch while session switches mid-flight must NOT clear Bob:
  let resolveBare;
  setResponder(() => new Promise((resolve) => { resolveBare = () => resolve({ status: 401 }); }));
  const bareSwitching = authFetch('/api/bare');
  store.setItem('user_info', JSON.stringify({ username: 'bob', companyId: 'comp-b', role: 'member' }));
  store.setItem('access_token', tokenBob);
  store.setItem('auth_token', tokenBob);
  resolveBare();
  await bareSwitching;
  const skippedOnSwitch = getState().clears === 0 && store.getItem('access_token') === tokenBob;
  // Non-Bearer auth (or bare fetch via Request + init.headers:{}) when session unchanged DOES log out:
  setResponder(async () => ({ status: 401 }));
  const reqCleared = new Request('https://pyxis.example/api/bare', { headers: { Authorization: `Bearer ${tokenAlice1}` } });
  await authFetch(reqCleared, { headers: {} });
  return skippedOnSwitch && getState().clears === 1 && store.getItem('access_token') === null;
});

checks.push(['authInterceptor guards delayed 401 across switches & torn writes, honors Request+init overrides, and preserves 401 logout semantics',
  delayedSwitchSafe
  && delayedTornUserSafe
  && delayedTornDemoSafe
  && delayedPostLogoutTornSafe
  && requestInitOverrideBehavior
  && preservesCurrent401Semantics
  && bareAndOtherAuthPreserved]);

checks.push(['a dropped connection reads as plain English, and aborts or other hosts are untouched', connectionErrorText]);

checks.push(['Glioblastoma shows its own error for a gateway page, not JSON parser text',
  glioblastoma.includes('response.json().catch(() => null)') && glioblastoma.includes('!response.ok || !data')]);

// An expired session goes to sign-in carrying the page it was on.
const redirectFrom = (pathname, search, basePath) => runInterceptorScenario(async ({ store, loc, authFetch, getState }) => {
  Object.assign(loc, { pathname, search });
  store.setItem('user_info', JSON.stringify(realSigninUser));
  store.setItem('access_token', realSigninJwt);
  await authFetch('/api/activity', { headers: { Authorization: `Bearer ${realSigninJwt}` } });
  return getState().redirects.join();
}, basePath);
checks.push(['a 401 sends the user to sign-in with a return path, inside /staging/ too',
  await redirectFrom('/dashboard/link-fragments', '?job=j1', '') === '/auth/sign-in?next=%2Fdashboard%2Flink-fragments%3Fjob%3Dj1'
  && await redirectFrom('/staging/dashboard/link-fragments', '?job=j1', '/staging') === '/staging/auth/sign-in?next=%2Fdashboard%2Flink-fragments%3Fjob%3Dj1'
  && await redirectFrom('/staging/dashboard/simulation', '', '/staging') === '/staging/auth/sign-in'
  && await redirectFrom('/main/insights', '', '') === '/auth/sign-in']);

// --- /api/validate-token classification, dedupe & role-sensitive bypass -----
checks.push(['validate-token classifier separates 200 valid:false / 401 from transient 5xx/429/malformed',
  classifyValidateTokenResponse({ status: 200, ok: true, body: { valid: false, error: 'disabled' } }).status === 'invalid'
  && classifyValidateTokenResponse({ status: 401, ok: false, body: { error: 'expired' } }).status === 'invalid'
  && classifyValidateTokenResponse({ status: 200, ok: true, body: { valid: true, user: { role: 'member' } } }).status === 'valid'
  && classifyValidateTokenResponse({ status: 503, ok: false, body: null }).status === 'transient-error'
  && classifyValidateTokenResponse({ status: 500, ok: false, body: { error: 'db' } }).status === 'transient-error'
  && classifyValidateTokenResponse({ status: 429, ok: false, body: null }).status === 'transient-error'
  && classifyValidateTokenResponse({ status: 200, ok: true, body: null }).status === 'transient-error'
  && isRoleSensitivePath('/dashboard/company-admin') === true
  && isRoleSensitivePath('/staging/dashboard/company-admin/') === true
  && isRoleSensitivePath('/dashboard/paid-plans') === true
  && isRoleSensitivePath('/dashboard/simulation') === false]);

let fakeClock = 1_000_000;
let validateCalls = 0;
let nextValidateBehavior = () => Promise.resolve({
  status: 200,
  ok: true,
  json: async () => ({ valid: true, user: { username: 'alice', role: 'admin', simulationTokens: 20 } }),
});
const validator = createTokenValidator({
  url: '/api/validate-token',
  ttlMs: 30_000,
  timeoutMs: 80,
  now: () => fakeClock,
  fetchImpl: (_url, opts) => {
    validateCalls += 1;
    return nextValidateBehavior(opts);
  },
});

// Concurrent dedupe: 2 simultaneous validations for same token -> 1 fetch.
let releaseInFlight;
nextValidateBehavior = () => new Promise((resolve) => {
  releaseInFlight = () => resolve({
    status: 200,
    ok: true,
    json: async () => ({ valid: true, user: { username: 'alice', role: 'admin', simulationTokens: 20 } }),
  });
});
const p1 = validator.validate({ token: tokenAlice1 });
const p2 = validator.validate({ token: tokenAlice1 });
releaseInFlight();
const [r1, r2] = await Promise.all([p1, p2]);
const dedupedConcurrent = validateCalls === 1 && r1.status === 'valid' && r2.status === 'valid';

// TTL cache hit within 30s on non-role-sensitive route -> 0 new fetches.
fakeClock += 5_000;
const rCached = await validator.validate({ token: tokenAlice1, force: false });
const ttlCacheHit = validateCalls === 1 && rCached.status === 'valid' && rCached.cached === true;

// Role-sensitive route (`force: true`) bypasses TTL and sees immediate demotion.
nextValidateBehavior = async () => ({
  status: 200,
  ok: true,
  json: async () => ({ valid: true, user: { username: 'alice', role: 'member', simulationTokens: 20 } }),
});
const rForced = await validator.validate({ token: tokenAlice1, force: true });
const forcedSeesDemotion = validateCalls === 2 && rForced.status === 'valid' && rForced.user.role === 'member';

// Token rotation never reuses previous token's cached result.
const rOtherToken = await validator.validate({ token: tokenAlice2, force: false });
const rotatedRefetches = validateCalls === 3 && rOtherToken.status === 'valid' && !rOtherToken.cached;

// Transient offline / 503 never clears or negative-caches.
validator.reset();
validateCalls = 0;
nextValidateBehavior = async () => { throw new TypeError('Failed to fetch'); };
const rOffline = await validator.validate({ token: tokenAlice1 });
nextValidateBehavior = async () => ({ status: 503, ok: false, json: async () => ({ error: 'Mongo down' }) });
const r503 = await validator.validate({ token: tokenAlice1 });
// Timeout returns transient-error and aborts underlying request cleanly.
nextValidateBehavior = (opts) => new Promise((_resolve, reject) => {
  opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
});
const rTimeout = await validator.validate({ token: tokenAlice1 });
// 200 valid:false returns invalid immediately.
nextValidateBehavior = async () => ({ status: 200, ok: true, json: async () => ({ valid: false, error: 'Account disabled' }) });
const rInvalid200 = await validator.validate({ token: tokenAlice1 });

checks.push(['token validator dedupes safely, enforces force on admin routes, isolates tokens, and distinguishes transient vs 200 valid:false',
  dedupedConcurrent
  && ttlCacheHit
  && forcedSeesDemotion
  && rotatedRefetches
  && rOffline.status === 'transient-error'
  && r503.status === 'transient-error'
  && rTimeout.status === 'transient-error' && rTimeout.reason === 'timeout'
  && rInvalid200.status === 'invalid'
  && validateCalls === 4]);

// --- Credit balance refresh after metered requests --------------------------
{
  const timers = new Map();
  let nextTimer = 0;
  const signals = [];
  const refresher = createCreditRefresher({
    refresh: (signal) => signals.push(signal),
    setTimer: (fn) => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimer: (id) => timers.delete(id),
  });
  const flush = () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } };
  refresher.schedule(); refresher.schedule(); refresher.schedule();
  const oneTimer = timers.size === 1 && signals.length === 0;
  flush();
  refresher.schedule();
  flush();
  const newestWins = signals.length === 2 && signals[0].aborted && !signals[1].aborted;
  refresher.schedule();
  refresher.dispose();
  flush();
  checks.push(['credit refresh coalesces a burst, supersedes the older read and stops on unmount',
    oneTimer && newestWins && signals.length === 2 && signals[1].aborted && timers.size === 0]);

  // Run the navbar's real validation callback against the real token validator.
  const source = navbar.slice(navbar.indexOf('useCallback(async (signal, currentPath') + 'useCallback('.length, navbar.indexOf('  }, [navigate]);\n\n  useEffect(() => {\n    closePalette(false)')) + '}';
  let live = realSigninJwt;
  let session = { user: realSigninUser, key: sessionKeyFor(realSigninUser, realSigninJwt) };
  let signOuts = 0;
  let requests = 0;
  let respond;
  const balance = (simulationTokens) => ({ status: 200, ok: true, json: async () => ({ valid: true, user: { ...realValidateUser, simulationTokens } }) });
  const tokens = createTokenValidator({ timeoutMs: 1000, fetchImpl: (_url, options) => { requests += 1; return respond(options); } });
  const context = {
    getAuthToken: () => live,
    authHandlersRef: { current: {
      clearAuthSession: () => { signOuts += 1; },
      syncUser: (user, token) => { session = { user, key: sessionKeyFor(user, token) }; },
    } },
    navigate: () => {}, resetTokenValidationCache: tokens.reset, validateSessionToken: tokens.validate,
    isRoleSensitivePath, API_CONFIG: { buildApiUrl: (url) => url },
  };
  const validate = new Function(...Object.keys(context), `return (${source});`)(...Object.values(context));
  const read = (options) => validate(new AbortController().signal, '/dashboard/protein-folding', options);
  const before = session.key;

  respond = async () => balance(20);
  await read();
  await read();
  const cachedRoutes = requests === 1;
  respond = async () => balance(19);
  await read({ fresh: true });
  checks.push(['a credit refresh bypasses the 30 s cache, updates the balance and keeps sessionKey',
    cachedRoutes && requests === 2 && session.user.simulationTokens === 19 && session.key === before]);

  // The route check started before the charge; its older balance must not win.
  tokens.reset();
  respond = (options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
  });
  const stale = read();
  respond = async () => balance(18);
  await read({ fresh: true });
  await stale;
  checks.push(['a credit refresh never reuses a validation that began before the charge', session.user.simulationTokens === 18]);

  const failures = [async () => ({ status: 503, ok: false, json: async () => null }), async () => ({ status: 429, ok: false, json: async () => null }), async () => { throw new TypeError('offline'); }];
  for (respond of failures) await read({ fresh: true });
  live = null;
  await read({ fresh: true });
  checks.push(['a failed credit refresh changes nothing and signs nobody out',
    signOuts === 0 && session.user.simulationTokens === 18 && session.key === before]);
  live = realSigninJwt;
  respond = async () => ({ status: 200, ok: true, json: async () => ({ valid: false }) });
  await read({ fresh: true });
  checks.push(['a credit refresh still honours a session the server rejects', signOuts === 1]);

  let events = 0;
  globalThis.window = { dispatchEvent: (event) => { if (event.type === CREDITS_CHANGED_EVENT) events += 1; } };
  try { notifyCreditsChanged(); } finally { delete globalThis.window; }
  const homePage = readFileSync(path.join(root, 'client/src/pages/dashboard/simulation.jsx'), 'utf8');
  const settles = (page, count) => (page.match(/finally \{[^}]*notifyCreditsChanged\(\);/g) || []).length === count;
  checks.push(['docking, DiffDock, folding and generation announce credit changes when they settle',
    events === 1 && settles(homePage, 2) && settles(folding, 1) && settles(generation, 1)
    && navbar.includes('window.addEventListener(CREDITS_CHANGED_EVENT, refresher.schedule)')
    && navbar.includes('window.removeEventListener(CREDITS_CHANGED_EVENT, refresher.schedule)')
    && navbar.includes('refresher.dispose()')]);
}

// --- Spotlight independent per-source timeouts, partial failure & retry -----
let liveToken = tokenAlice1;
let loaderClock = 5_000_000;
const loaderSnapshots = [];
const privateLoader = createPrivateWorkLoader({
  ttlMs: 15_000,
  now: () => loaderClock,
  getCurrentToken: () => liveToken,
  onChange: (snap) => loaderSnapshots.push(snap),
});
const callsBySource = { projects: 0, sets: 0, searches: 0 };
let failSearches = true;
const makeLoaders = () => ({
  projects: async () => {
    callsBySource.projects += 1;
    return [{ id: 'p1', name: 'Project Alpha', note: '' }];
  },
  sets: async () => {
    callsBySource.sets += 1;
    return [{ id: 's1', name: 'Set Alpha', note: '', projectId: 'p1', rowCount: 5, hasQuery: true, rowLabels: ['RPX-1'] }];
  },
  searches: async () => {
    callsBySource.searches += 1;
    if (failSearches) throw Object.assign(new Error('Recent searches timed out.'), { code: 'TIMEOUT' });
    return [{ searchId: 'sr1', source: 'stock', mode: 'similarity', queries: ['CCO'], lastRunAt: '2026-12-19T00:00:00Z' }];
  },
});

const snapPartial = await privateLoader.load({ accountKey: 'alice-key', token: tokenAlice1, loaders: makeLoaders() });
const retainedOnPartial =
  snapPartial.data.projects.length === 1
  && snapPartial.data.sets.length === 1
  && snapPartial.data.searches.length === 0
  && snapPartial.isLoading === false
  && JSON.stringify(snapPartial.failedSources) === JSON.stringify(['searches'])
  && formatPrivateFailureMessage(snapPartial.failedSources) === 'Couldn’t load recent searches.';

// Reopening 2s later does NOT negative-cache searches, and skips fresh projects & sets.
loaderClock += 2_000;
failSearches = false;
const snapRecovered = await privateLoader.load({ accountKey: 'alice-key', token: tokenAlice1, loaders: makeLoaders() });
const noNegativeCacheRetry =
  callsBySource.projects === 1
  && callsBySource.sets === 1
  && callsBySource.searches === 2
  && snapRecovered.data.projects.length === 1
  && snapRecovered.data.sets.length === 1
  && snapRecovered.data.searches.length === 1
  && snapRecovered.failedSources.length === 0;

// Cross-tab token rotation while a fetch is in flight discards the stale response.
let resolveLateBob;
const latePromise = privateLoader.load({
  accountKey: 'alice-key-2',
  token: tokenAlice2,
  loaders: {
    projects: () => new Promise((resolve) => { resolveLateBob = () => resolve([{ id: 'stale', name: 'Stale' }]); }),
    sets: async () => [],
    searches: async () => [],
  },
});
liveToken = tokenBob;
privateLoader.reset('bob-key', tokenBob);
resolveLateBob();
await latePromise;
const droppedStaleAfterTokenSwitch = privateLoader.getSnapshot().data.projects.length === 0;

checks.push(['Spotlight private loader isolates timeouts, retains successes, avoids negative caching, and drops stale token responses',
  retainedOnPartial && noNegativeCacheRetry && droppedStaleAfterTokenSwitch]);

// --- Scoring parity & prepared-field performance sanity ---------------------
const diacriticItems = buildWorkspaceCommandItems({
  projects: [{ id: 'p-cafe', name: 'EGFR Café Series', note: 'Degraders', updatedAt: '2026-12-19T00:00:00Z' }],
  sets: [],
  searches: [],
});
checks.push(['prepared scoring preserves diacritic folding and stays fast over large workspaces', (() => {
  if (topMatch('egfr cafe', { workspaceItems: diacriticItems })?.id !== 'project:p-cafe') return false;
  const bigSets = Array.from({ length: 500 }, (_, i) => ({
    id: `s-${i}`,
    name: `Macrocycle Hit Set ${i}`,
    note: `Top compounds ${i}`,
    projectId: null,
    rowCount: 10,
    hasQuery: true,
    rowLabels: [`RPX-${1000 + i}`, `BAS ${2000 + i}`],
    updatedAt: '2026-12-19T00:00:00Z',
  }));
  const bigWorkspace = buildWorkspaceCommandItems({ projects: [], sets: bigSets, searches: [] });
  const t0 = performance.now();
  const sampleQueries = ['histroy', 'macrocycle hit 42', 'RPX-1499', 'pf', 'zzzzqqqq999'];
  for (const q of sampleQueries) {
    buildCommandGroups({ query: q, pages: adminPages, actions: desktopHomeActions, workspaceItems: bigWorkspace, recentPaths: [], currentPath: '/dashboard/simulation' });
  }
  const perKeyMs = (performance.now() - t0) / sampleQueries.length;
  return perKeyMs < 25 && topMatch('RPX-1499', { workspaceItems: bigWorkspace })?.id === 'set:s-499';
})()]);

// Ensure unused import warning stays clean and pinned baseline key is referenced in auth cleanup check.
checks.push(['result baseline key constant remains exported for auth cleanup checks', Boolean(RESULT_BASELINE_STORAGE_KEY)]);

const failures = checks.filter(([, passed]) => !passed).map(([label]) => label);
if (failures.length) {
  console.error('Dashboard shell UX regression check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`✓ Dashboard shell UX check passed (${checks.length} invariants)`);
