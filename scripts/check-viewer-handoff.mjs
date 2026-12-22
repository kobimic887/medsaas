import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parent = readFileSync(path.join(root, 'client/src/pages/dashboard/molstar3d.jsx'), 'utf8');
const simulation = readFileSync(path.join(root, 'client/src/pages/dashboard/simulation.jsx'), 'utf8');
const storage = readFileSync(path.join(root, 'client/src/utils/viewerStorage.js'), 'utf8');
const frame = readFileSync(path.join(root, 'client/public/molstar/index.html'), 'utf8');
const server = readFileSync(path.join(root, 'server/index.js'), 'utf8');
const viewerDir = path.join(root, 'client/public/molstar');
const viewerFiles = [...frame.matchAll(/(?:src|href)="([^"]+)"\s+integrity="([^"]+)"/g)]
  .map(([, url, integrity]) => ({ url, integrity }));

// This fixture models root storage. Bun also exposes the server's .env
// BASE_URL as import.meta.env.BASE_URL, which would select staging keys.
process.env.BASE_URL = '/';
const memory = new Map();
const sessionMemory = new Map();
globalThis.localStorage = {
  get length() { return memory.size; },
  key: (i) => Array.from(memory.keys())[i],
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => { memory.set(key, String(value)); },
  removeItem: (key) => { memory.delete(key); },
  clear: () => { memory.clear(); },
};
globalThis.sessionStorage = {
  getItem: (key) => (sessionMemory.has(key) ? sessionMemory.get(key) : null),
  setItem: (key, value) => { sessionMemory.set(key, String(value)); },
  removeItem: (key) => { sessionMemory.delete(key); },
  clear: () => { sessionMemory.clear(); },
};

const {
  VIEWER_RESULT_TTL_MS,
  markViewerHandoff,
  clearViewerStorage,
  clearViewerHandoffFlag,
  normalizePdbId,
  peekViewerLoadIntent,
  rcsbPdbDownloadUrl,
  readDisplayPdbId,
  stampViewerResultSaved,
  purgeExpiredViewerStorage,
} = await import(pathToFileURL(path.join(root, 'client/src/utils/viewerStorage.js')).href);
const { RECENT_PAGES_STORAGE_KEY } = await import(pathToFileURL(path.join(root, 'client/src/utils/commandPaletteStorage.js')).href);
const { RESULT_BASELINE_STORAGE_KEY } = await import(pathToFileURL(path.join(root, 'client/src/utils/resultViewStorage.js')).href);
const { clearAuthStorage } = await import(pathToFileURL(path.join(root, 'client/src/utils/constants.js')).href);

const now = 1_700_000_000_000;
memory.clear();
sessionMemory.clear();
localStorage.setItem('molstar_simulation_key', 'sim-abc');
localStorage.setItem('molstar_pdb_url', 'https://example.test/pdb');
localStorage.setItem(RECENT_PAGES_STORAGE_KEY, JSON.stringify(['/dashboard/protein-folding']));
sessionStorage.setItem(RESULT_BASELINE_STORAGE_KEY, JSON.stringify({ label: 'Baseline A' }));
stampViewerResultSaved(now);
clearViewerHandoffFlag();
const restoresWithinTtl = peekViewerLoadIntent('', now + VIEWER_RESULT_TTL_MS - 1_000) === true;
const expiresAfterTtl = peekViewerLoadIntent('', now + VIEWER_RESULT_TTL_MS + 1) === false
  && localStorage.getItem('molstar_simulation_key') === null;
const expiryPreservesRecentsAndBaselines =
  localStorage.getItem(RECENT_PAGES_STORAGE_KEY) === JSON.stringify(['/dashboard/protein-folding'])
  && sessionStorage.getItem(RESULT_BASELINE_STORAGE_KEY) === JSON.stringify({ label: 'Baseline A' });

clearViewerStorage();
const clearViewerPreservesRecentsAndBaselines =
  localStorage.getItem(RECENT_PAGES_STORAGE_KEY) === JSON.stringify(['/dashboard/protein-folding'])
  && sessionStorage.getItem(RESULT_BASELINE_STORAGE_KEY) === JSON.stringify({ label: 'Baseline A' });

localStorage.setItem('user_info', JSON.stringify({ username: 'alice' }));
localStorage.setItem('access_token', 'tok');
localStorage.setItem('molstar_simulation_key', 'sim-abc');
const checkoutKeys = ['moleculeCart', 'compoundCheckoutAttempt', 'compoundOrderCart:one', 'compoundOrderCart:two'];
for (const key of checkoutKeys) localStorage.setItem(key, 'private');
localStorage.setItem('pxstg__compoundOrderCart:one', 'staging');
clearAuthStorage();
const authLifecycleClearsAll =
  checkoutKeys.every((key) => localStorage.getItem(key) === null)
  && localStorage.getItem('pxstg__compoundOrderCart:one') === 'staging'
  &&
  localStorage.getItem('molstar_simulation_key') === null
  && localStorage.getItem(RECENT_PAGES_STORAGE_KEY) === null
  && sessionStorage.getItem(RESULT_BASELINE_STORAGE_KEY) === null
  && localStorage.getItem('user_info') === null
  && localStorage.getItem('access_token') === null;

memory.clear();
localStorage.setItem('molstar_simulation_key', 'legacy');
localStorage.setItem('molstar_pdb_url', 'https://example.test/pdb');
const legacyWithoutStampClears = purgeExpiredViewerStorage(now) === true
  && localStorage.getItem('molstar_simulation_key') === null;

memory.clear();
markViewerHandoff();
const handoffStamps = Boolean(localStorage.getItem('molstar_result_saved_at'));

const checks = [
  ['parent requests explicit viewer readiness', parent.includes("type: 'requestViewerReady'")],
  ['iframe announces explicit viewer readiness', frame.includes("type: 'viewerReady'")],
  ['parent sends one ordered result command', parent.includes("type: 'loadDockingResult'")],
  ['iframe handles the ordered result command', frame.includes("type === 'loadDockingResult'")],
  ['receptor loads before poses',
    frame.indexOf("loadStructureText(proteinText, 'pdb'") < frame.indexOf("loadStructureText(sdfText, 'sdf'")],
  ['simulation handoff names the PDB',
    parent.includes("'molstar_pdb_name'")
      && frame.includes('proteinName')
      && simulation.includes('PDB ${pdbLabel || String(simResult.submittedPdbId).trim().toUpperCase()} · Simulation result')
      && parent.includes('PDB ${pdbLabel} · Simulation result')
      && !parent.includes('Simulation result · ${simulationParam}')],
  ['DiffDock handoff names protein and ligand',
    parent.includes("ligandName: ligandLabel")
      && parent.includes("PDB ${diffdockPdbId.toUpperCase()}")
      && frame.includes('ligandName = ')
      && simulation.includes("molstar_pdb_name', `PDB ${pdbLabel} · DiffDock`")],
  ['Manual PDB loads set a Molstar label',
    frame.includes("{ label: pdbLabel }")
      && frame.includes('dockingLoadGeneration')
      && frame.includes('loadStructureFromData')
      && frame.includes('dataLabel: label')],
  ['a download or file Molstar could not read is never reported as loaded',
    await (async () => {
      const source = frame.slice(frame.indexOf('async function requireNewStructure'), frame.indexOf('// RCSB entry: prefer'));
      const structure = (ref) => ({ cell: { transform: { ref } } });
      const structures = [structure('old')];
      const viewer = { plugin: { managers: { structure: { hierarchy: { current: { structures } } } } } };
      const requireNew = new Function('viewer', `${source}; return requireNewStructure;`)(viewer);
      const swallowed = await requireNew(async () => {}).then(() => false, () => true);
      const loaded = await requireNew(async () => { structures.push(structure('new')); }).then(() => true, () => false);
      // A clear that finishes during the load removes the old one; the count stays the same.
      const replaced = await requireNew(async () => { structures.splice(0, 2, structure('later')); }).then(() => true, () => false);
      return swallowed && loaded && replaced;
    })()
      && (frame.match(/requireNewStructure\(\(\) =>/g) || []).length === 9],
  ['simulation handoff stores the legacy reduced SDF URL',
    simulation.includes('const sdfUrl = API_CONFIG.buildApiUrl(`/sanitizedminimalsdf/')
      && simulation.includes("simResult.simulationKey}")
      && simulation.includes("localStorage.setItem('molstar_sdf_url', sdfUrl)")],
  ['simulation result downloads send Authorization instead of a bare href',
    simulation.includes('downloadAuthedSimulationFile')
      && simulation.includes('Authorization: `Bearer ${token}`')
      && simulation.includes("API_CONFIG.buildApiUrl(endpoint)")
      && !simulation.includes('href={API_CONFIG.buildApiUrl(`/sanitizedpdb/')
      && !simulation.includes('href={API_CONFIG.buildApiUrl(`/sanitizedminimalsdf/')],
  ['result page loads SMILES rows through the authenticated parent',
    parent.includes('if (sdfUrl)')
      && parent.includes('loadSdfData(sdfUrl, resultRequestController.signal, resultRequestEpoch)')
      && parent.includes('const response = await authedFetch(url, { signal })')],
  ['clicked SMILES fetches its specific pose with authentication',
    parent.includes('const sdfSpecUrl = API_CONFIG.buildApiUrl(`/sanitizedspecificsdf/')
      && parent.includes('encodeURIComponent(smiles)}`);')
      && parent.includes('const response = await authedFetch(sdfSpecUrl)')],
  ['SDF downloads set private Cache-Control',
    ['/api/sanitizedsdf/:simulationKey', '/api/sanitizedminimalsdf/:simulationKey', '/api/sanitizedspecificsdf/:simulationKey/:smiles']
      .every((route) => {
        const start = server.indexOf(`app.get('${route}'`);
        if (start < 0) return false;
        const nextRoute = server.indexOf('\napp.get(', start + 1);
        const handler = server.slice(start, nextRoute > 0 ? nextRoute : undefined);
        return handler.includes("res.setHeader('Cache-Control', 'private, max-age=300')")
          && handler.includes('authenticateToken')
          && handler.includes('requireActiveUser');
      })],
  ['automatic viewer load remains receptor-only until a SMILES is selected',
    parent.includes("proteinName: localStorage.getItem('molstar_pdb_name')")
      && !parent.includes('sdfText: resultText')],
  ['legacy unimplemented clear command is absent', !parent.includes('clearSdfStructure')],
  ['parent no longer reaches into iframe with eval', !parent.includes('.contentWindow.eval(')],
  ['viewer loads its script and stylesheet from its own versioned folder', viewerFiles.length === 2
    && viewerFiles.every(({ url }) => /^\d+\.\d+\.\d+\/molstar\.(?:js|css)$/.test(url))
    && !/(?:src|href)="(?:https?:)?\//.test(frame)],
  ['served viewer files match the integrity values and keep their license', viewerFiles.every(({ url, integrity }) =>
    `sha384-${createHash('sha384').update(readFileSync(path.join(viewerDir, url))).digest('base64')}` === integrity
      && existsSync(path.join(viewerDir, path.dirname(url), 'LICENSE')))],
  ['docking prefetches exactly the files the viewer page loads, and only while a request runs',
    viewerFiles.every(({ url }) => simulation.includes(`'/molstar/${url}'`))
      && (simulation.match(/'\/molstar\/\d[^']*'/g) || []).length === viewerFiles.length
      && (simulation.match(/prefetchViewer\(\)/g) || []).length === 1
      && simulation.includes('if (dockingInFlight) prefetchViewer();')
      && simulation.includes('const dockingInFlight = simLoading || diffDockLoading;')],
  ['desktop Safari disables broken impostor shaders without changing touch devices',
    frame.includes('installDesktopSafariMeshFallback();')
      && frame.includes('tryUseImpostor: false')
      && frame.includes("userAgent.includes('Macintosh')")
      && frame.includes('navigator.maxTouchPoints === 0')],
  ['mobile result cards remain available', parent.includes('space-y-3 md:hidden')],
  ['desktop result table remains available', parent.includes('hidden overflow-x-auto md:block')],
  ['wish list displays current and legacy catalog IDs', parent.includes("item.catalogId || item.moleculeId || item.id || 'N/A'")],
  ['result page emits no production debug logs', !parent.includes('console.log(')],
  ['crafted checkout query cannot clear the local cart', !parent.includes('checkoutStatus') && !parent.includes("localStorage.removeItem('moleculeCart')")],
  ['obsolete checkout query identifiers are scrubbed without mutating state', parent.includes("urlParams.delete('checkout')") && parent.includes("urlParams.delete('session_id')")],
  ['transient messages share one lifecycle-safe timer',
    (parent.match(/window\.setTimeout\(/g) || []).length === 1
      && parent.includes('window.clearTimeout(messageTimerRef.current)')],
  ['viewer result TTL is five minutes',
    storage.includes('VIEWER_RESULT_TTL_MS = 5 * 60 * 1000')
      && storage.includes("VIEWER_RESULT_SAVED_AT_KEY = 'molstar_result_saved_at'")
      && storage.includes('purgeExpiredViewerStorage')
      && storage.includes('hasRestorableViewerBundle')],
  ['bare Simulation Results restores within TTL only',
    storage.includes('peekViewerLoadIntent')
      && storage.includes("params.get('diffdock')")
      && storage.includes('VIEWER_HANDOFF_FLAG')
      && parent.includes('peekViewerLoadIntent()')
      && parent.includes('if (!shouldAutoLoadRef.current)')
      && !parent.includes('hasRequestedSimulation')
      && restoresWithinTtl
      && expiresAfterTtl
      && legacyWithoutStampClears
      && handoffStamps],
  ['markViewerHandoff stamps result freshness',
    storage.includes('stampViewerResultSaved()')
      && simulation.includes('markViewerHandoff()')],
  ['deep-link simulation writes refresh the TTL stamp',
    parent.includes('stampViewerResultSaved()')],
  ['intentional clears still wipe viewer storage without touching recents or pinned baselines',
    parent.includes('clearViewerStorage()')
      && simulation.includes('clearViewerStorage()')
      && expiryPreservesRecentsAndBaselines
      && clearViewerPreservesRecentsAndBaselines
      && authLifecycleClearsAll
      && (() => {
        memory.clear();
        stampViewerResultSaved(now);
        localStorage.setItem('molstar_simulation_key', 'x');
        clearViewerStorage();
        return localStorage.getItem('molstar_simulation_key') === null
          && localStorage.getItem('molstar_result_saved_at') === null;
      })()],
  ['simulation handoff marks intent and navigates with query',
    simulation.includes('markViewerHandoff()')
      && simulation.includes('simulation: simResult.simulationKey')
      && simulation.includes("navigate(`/dashboard/molstar3d?${handoffParams.toString()}`)")
      && simulation.includes("navigate('/dashboard/molstar3d?diffdock=1')")],
  ['RCSB PDB ids normalize and reject junk',
    normalizePdbId('44hp') === '44HP'
      && normalizePdbId('1cx7') === '1CX7'
      && normalizePdbId('not-a-pdb') === ''
      && rcsbPdbDownloadUrl('1cx7') === 'https://files.rcsb.org/download/1CX7.pdb'],
  ['display PDB id prefers the current URL over a leftover stored id',
    (() => {
      memory.clear();
      localStorage.setItem('molstar_display_pdb_id', '1CX7');
      return readDisplayPdbId('?pdb=44hp&simulation=abc') === '44HP'
        && readDisplayPdbId('') === '1CX7';
    })()],
  ['simulation results display the RCSB entry, not the stripped receptor',
    parent.includes('proteinPdbId: displayPdbId')
      && parent.includes('readDisplayPdbId')
      && frame.includes('function loadRcsbPdbEntry')
      && frame.includes('viewer.loadPdb')
      && simulation.includes('rcsbPdbDownloadUrl')
      && simulation.includes("molstar_display_pdb_id")
      && storage.includes("'molstar_display_pdb_id'")
      && parent.includes('rcsbPdbDownloadUrl(pdbParam)')],
];

const failures = checks.filter(([, passed]) => !passed).map(([label]) => label);
if (failures.length) {
  console.error('Viewer handoff regression check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`✓ Viewer handoff check passed (${checks.length} invariants)`);
