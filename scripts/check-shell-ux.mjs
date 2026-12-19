import { simulationHistoryRows } from '../client/src/utils/simulationHistory.js';
import {
  PAGE_DESTINATIONS,
  RECENT_PAGES_STORAGE_KEY,
  buildCommandGroups,
  buildContextActions,
  buildWorkspaceCommandItems,
  canCommitPrivateFetch,
  clearCommandPaletteStorage,
  getVisiblePageDestinations,
  readRecentPagePaths,
  recordRecentPagePath,
  scoreCommandItem,
  shouldHandleCommandPaletteShortcut,
} from '../client/src/utils/commandPalette.js';
import { installStorageNamespace } from '../client/src/utils/storageNamespace.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => readFileSync(path.join(root, relativePath), 'utf8');
const navbar = read('client/src/widgets/layout/dashboard-navbar.jsx');
const commandPalette = read('client/src/widgets/layout/command-palette.jsx');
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
  ['navbar validation requests are cancellable', navbar.includes('validateTokenAndLoadUser(controller.signal)') && navbar.includes('controller.abort()')],
  ['navbar validation fetch receives its signal', navbar.includes('method: "POST",\n        signal,')],
  ['navbar validation has a hard timeout', navbar.includes('NAVBAR_VALIDATE_TIMEOUT_MS') && navbar.includes('window.setTimeout(() => controller.abort(), NAVBAR_VALIDATE_TIMEOUT_MS)')],
  ['home activity fetch has a hard timeout', dashboardhome.includes('DASHBOARD_FETCH_TIMEOUT_MS') && dashboardhome.includes('controller.abort()')],
  ['History loads logs independently of the activity feed', controlpanel.includes("buildApiUrl('/simulation-logs')") && !controlpanel.includes("'/activity'") && !controlpanel.includes('activityData')],
  ['History timeout leaves loading and allows retry', /setLogsError\("Request timed out"\);\s*setLogsLoading\(false\);\s*}, CONTROL_PANEL_FETCH_TIMEOUT_MS/.test(controlpanel) && controlpanel.includes('Retry')],
  ['Home opens Simulation and prior activity is labeled History', /name: "home",\s*path: "\/simulation"/.test(routes) && /name: "history",\s*path: "\/controlpanel"/.test(routes) && navbar.includes('simulation: "Home"') && navbar.includes('controlpanel: "History"')],
  ['Scaffolding Hop retains the linker route and command palette destination', /name: "Scaffolding Hop",\s*path: "\/link-fragments"/.test(routes) && navbar.includes('"link-fragments": "Scaffolding Hop"') && PAGE_DESTINATIONS.some((d) => d.label === 'Scaffolding Hop' && d.path === '/dashboard/link-fragments')],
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
  ['command palette uses refill-only restore (never autorun/charge) and clears recents on auth reset',
    commandPalette.includes('queueSavedSearchRestore')
    && !commandPalette.includes('queueSetReopen')
    && commandPalette.includes('canCommitPrivateFetch')
    && commandPalette.includes('Authorization: `Bearer ${token}`')
    && viewerStorage.includes('clearCommandPaletteStorage()')],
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

const failures = checks.filter(([, passed]) => !passed).map(([label]) => label);
if (failures.length) {
  console.error('Dashboard shell UX regression check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`✓ Dashboard shell UX check passed (${checks.length} invariants)`);
