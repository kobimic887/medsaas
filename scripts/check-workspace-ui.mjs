// Saved sets and projects: payloads Home sends, reopening a set, and the Home
// effect that executes it. Payloads go through the real server normalizer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REOPEN_MAX_PAGES, buildSetDraft, isRunnableQuery, matchSavedRows, nextReopenStep, planSet, queueSetReopen, savedRowCheck, savedRowIdentity, savedRowLabels, setPayload, takeQueuedSetReopen } from '../client/src/utils/savedSets.js';
import { normalizeSetPayload } from '../server/utils/workspace.js';

const read = (file) => readFileSync(new URL(`../client/src/${file}`, import.meta.url), 'utf8');
const stock = (id, code = `BAS ${id}`) => ({ isStockRow: true, stockRowId: id, stockCode: code, SMILES_STRING: 'CCO', shopOffer: { token: 'secret', packs: [{ mg: 1, usd: 132 }] } });
const macro = (source, id, code = `${source} ${id}`) => ({ isMacrocycleRow: true, macrocycleSource: source, macrocycleRowId: id, macrocycleCode: code, shopOffer: { token: 'secret' } });
const query = { source: 'multi:stock,real', mode: 'similarity', queries: ['CCO'], settings: { threshold: 0.7 } };

// Identity: row id plus collection, never a display code that can repeat.
assert.deepEqual(savedRowIdentity(stock(0)), { id: '0', collection: 'stock' });
assert.deepEqual(savedRowIdentity({ isOpenRow: true, chemblId: 'CHEMBL25' }), { id: 'CHEMBL25', collection: 'open' });
assert.equal(savedRowIdentity({ isOpenRow: true, chemblId: 'N/A' }), null);
assert.equal(savedRowIdentity({ isStockRow: true, stockRowId: null, stockCode: 'BAS 1' }), null);

// Saving keeps result order and equal ids in different collections, and no offers.
const loaded = [stock(5), macro('real', 5), stock(9), stock(7), { isStockRow: true, stockRowId: null }];
const draft = buildSetDraft(query, loaded, (_row, index) => index !== 2);
assert.equal(draft.skipped, 1);
const saved = normalizeSetPayload(setPayload(draft, { name: '  Round 1 ', note: 'n', projectId: '' }));
assert.equal(saved.name, 'Round 1');
assert.equal(saved.projectId, null);
assert.deepEqual(saved.rows, [{ id: '5', collection: 'stock' }, { id: '5', collection: 'real' }, { id: '7', collection: 'stock' }]);
assert.deepEqual(savedRowLabels(saved), ['BAS 5', 'real 5', 'BAS 7'], 'codes survive the server normalizer');
assert.equal(saved.query.loaded, 5);
assert(isRunnableQuery(saved.query));
assert(!/secret|usd|packs|offer/i.test(JSON.stringify(saved)), 'prices and offers are never stored');
const searchOnly = normalizeSetPayload(setPayload(draft, { name: 's', includeRows: false }));
assert.deepEqual([searchOnly.rows, searchOnly.query.rowLabels], [[], undefined], 'a search can be saved without compounds');

// 500 rows fit the server bounds (100 keys, 200 entries, 2,000 characters, 20,000
// bytes) with realistic codes, and every row keeps its identity check.
const many = Array.from({ length: 500 }, (_, i) => stock(i, `BAS ${String(30900000 + i)}`));
const fullDraft = buildSetDraft(query, many, () => true);
const full = normalizeSetPayload(setPayload(fullDraft, { name: 'm' }));
assert.equal(full.rows.length, 500);
assert.equal(savedRowLabels(full)[499], 'BAS 30900499');
assert.equal(matchSavedRows(full, many).foundIndices.length, 500);

// Long queries leave no room for codes: the dialog says so, and the checks that
// prevent a wrong reselection are still stored for all 500 rows.
const longDraft = buildSetDraft({ ...query, queries: Array(8).fill('C'.repeat(1900)) }, many, () => true);
assert.equal(planSet(longDraft).labelsOmitted, true);
const unlabelled = normalizeSetPayload(setPayload(longDraft, { name: 'm' }));
assert.deepEqual([unlabelled.rows.length, unlabelled.query.rowLabels], [500, undefined]);
assert.equal(matchSavedRows(unlabelled, many).foundIndices.length, 500);
const shifted = many.map((row, i) => ({ ...many[(i + 1) % 500], stockRowId: row.stockRowId }));
const rebuilt = matchSavedRows(unlabelled, shifted);
assert.equal(rebuilt.foundIndices.length, 0, 'a rebuilt index never reselects other compounds');
assert(rebuilt.missing.every(({ changed }) => changed));

// What cannot be stored whole is refused before the request, never cut.
const tooLong = buildSetDraft({ ...query, queries: Array(9).fill('C'.repeat(1900)) }, many, () => true);
assert.match(planSet(tooLong).error, /Uncheck some compounds/);
assert.throws(() => setPayload(tooLong, { name: 'm' }), /too large/);
assert.equal(planSet(tooLong, false).error, '');
normalizeSetPayload(setPayload(tooLong, { name: 'm', includeRows: false }));
assert.match(planSet(buildSetDraft({ ...query, queries: Array(20).fill('C'.repeat(1900)) }, many, () => true), false).error, /queries are too long/);
assert.match(planSet(buildSetDraft(query, [...many, stock(500)], () => true)).error, /at most 500/);
// The client bound is the server bound: the largest plan it accepts is accepted there.
const pad = (n) => buildSetDraft({ ...query, queries: [...Array(9).fill('C'.repeat(2000)), 'C'.repeat(n)] }, [stock(1)], () => true);
let edge = 1;
while (!planSet(pad(edge + 1)).error) edge += 1;
normalizeSetPayload(setPayload(pad(edge), { name: 'edge' }));
assert.throws(() => normalizeSetPayload({ name: 'edge', rows: [], query: { ...pad(edge + 1).query, rowChecks: [savedRowCheck(stock(1))] } }), { code: 'WORKSPACE_QUERY_TOO_LARGE' });

for (const bad of [null, {}, { ...query, source: 'asinex' }, { ...query, source: 'multi:' }, { ...query, mode: 'x' }, { ...query, queries: [] }, { ...query, queries: [' '] }]) assert(!isRunnableQuery(bad));

// Matching selects only returned identities and distrusts a reused row id.
const set = { id: 's', ...saved };
assert.deepEqual(matchSavedRows(set, [stock(7), macro('virtual', 5), stock(5)]), { foundIndices: [2, 0], missing: [{ id: '5', collection: 'real', label: 'real 5' }] });
assert.equal(matchSavedRows(set, [stock(5, 'BAS 999')]).foundIndices.length, 0, 'rebuilt index: same id, other compound');
assert.equal(matchSavedRows(set, [{ ...stock(5), SMILES_STRING: 'CCN' }]).missing[0].changed, true, 'codes repeat: same id and code, other structure');
assert.equal(matchSavedRows({ ...set, query: { ...set.query, rowChecks: undefined } }, [stock(5)]).foundIndices.length, 0, 'an unverifiable row is not selected');
const noCode = normalizeSetPayload(setPayload(buildSetDraft(query, [stock(5, 'N/A')], () => true), { name: 'n' }));
assert.equal(matchSavedRows(noCode, [stock(5, 'N/A')]).foundIndices.length, 1);
assert.equal(matchSavedRows(noCode, [{ ...stock(5, 'N/A'), SMILES_STRING: 'CCN' }]).foundIndices.length, 0, 'rows without a code are still verified');
const chembl = { isOpenRow: true, chemblId: 'CHEMBL25', SMILES_STRING: 'CCO' };
const openSet = normalizeSetPayload(setPayload(buildSetDraft({ ...query, source: 'open' }, [chembl], () => true), { name: 'o' }));
assert.equal(matchSavedRows(openSet, [{ ...chembl, SMILES_STRING: 'OCC' }]).foundIndices.length, 1, 'a ChEMBL id is durable on its own');

// Reopen decisions.
const base = { set, requestId: 3, pageSize: 10, pages: 1 };
const home = { requestId: 3, pageSize: 10, availability: 'available', formMatches: true, searchLoading: false, topLoading: false, searchActive: true, searchError: '', rows: [stock(5)], hasMore: true };
const step = (phase, patch = {}, extra = {}) => nextReopenStep({ ...base, phase, ...extra }, { ...home, ...patch });
assert.equal(step('preparing').action, 'prepare');
assert.equal(step('waiting', { availability: 'loading', formMatches: false }).action, 'wait');
assert.equal(step('waiting').action, 'run');
assert.equal(step('waiting', { formMatches: false }).action, 'fail');
assert.deepEqual(step('waiting', { availability: 'unavailable', unavailableReason: 'down' }), { action: 'fail', reason: 'down' });
assert.equal(step('running', { searchLoading: true }).action, 'wait');
assert.deepEqual(step('running', { searchActive: false, searchError: 'boom' }), { action: 'fail', reason: 'boom' });
for (const phase of ['preparing', 'waiting', 'running', 'done', 'failed']) assert.equal(step(phase, { requestId: 4 }).action, 'cancel', `${phase}: another search supersedes it`);
assert.equal(step('running', { pageSize: 20 }).action, 'cancel');
assert.equal(step('done').action, 'idle');
assert.equal(step('running').action, 'more', 'rows below the first page are looked for before being called missing');
assert.equal(step('running', {}, { pages: REOPEN_MAX_PAGES }).action, 'finish', 'paging is bounded');
assert.equal(step('running', { hasMore: false }).missing.length, 2);
assert.equal(step('running', { rows: [stock(5), stock(7, 'other'), macro('real', 5)] }).action, 'finish', 'a changed row id is not searched for further');
assert.equal(step('running', { rows: loaded }).action, 'finish', 'stops once every saved row is found');
assert.equal(step('running', { rows: [1, 2, 3, 4, 5].map((id) => stock(id)) }).action, 'finish', 'stops at the saved depth');
const pageFailure = step('running', { searchError: 'Could not load more', hasMore: false });
assert.deepEqual([pageFailure.action, pageFailure.foundIndices, pageFailure.pageError], ['finish', [0], 'Could not load more']);

queueSetReopen(set);
assert.equal(takeQueuedSetReopen(), set);
assert.equal(takeQueuedSetReopen(), null, 'a queued set is consumed once');

// Execute Home's effect body: one search, then selection of returned rows only.
const simulation = read('pages/dashboard/simulation.jsx');
const body = simulation.split('const sourceStatus = usesOwnedSearch ? activeOwnedStatus : singleSearchStatus;')[1].split('useEffect(() => {')[1].split('\n  }, [active, reopen,')[0];
const calls = [];
const scope = {
  active: true, reopen: { ...base, phase: 'waiting', pages: 0 }, nextReopenStep, searchRequestIdRef: { current: 3 }, pageSize: 10,
  sourceStatus: { state: 'available' }, sourceSearchDisabled: false, searchSource: query.source, searchType: 'similarity', searchCode: 'CCO', similarityThreshold: 0.7,
  stockFingerprintType: 'morgan', stockSimilarityMetric: 'tanimoto', MACROCYCLE_SOURCES: {}, macrocycleSimilarityMetric: 'tanimoto', openUseAi: true,
  searchLoading: false, topLoading: false, isSearchActive: false, searchError: '', topMolecules: [], hasMore: false,
  handleSearch: () => { calls.push('search'); scope.searchRequestIdRef.current += 1; }, loadMoreSearchResults: () => calls.push('more'),
  setReopen: (update) => { scope.reopen = update(scope.reopen); }, setSelectedMolecules: (value) => calls.push([...value]), moleculeSelectionId: (row) => `${row.macrocycleSource || 'stock'}-${row.macrocycleRowId ?? row.stockRowId}`,
};
const tick = (patch) => { Object.assign(scope, patch); new Function(...Object.keys(scope), body)(...Object.values(scope)); };
tick({ active: false });
assert.deepEqual(calls, [], 'hidden Home does not start the search');
tick({ active: true });
tick({ searchLoading: true });
assert.deepEqual([calls, scope.reopen.phase, scope.reopen.requestId], [['search'], 'running', 4]);
tick({ active: false, searchLoading: false, isSearchActive: true, topMolecules: [stock(5), stock(6)], hasMore: true });
assert.deepEqual(calls, ['search'], 'hidden Home does not load further pages');
tick({ active: true });
tick({ topMolecules: [stock(5), stock(6), stock(7)], hasMore: false });
assert.deepEqual(calls, ['search', 'more', ['stock-5', 'stock-7']]);
assert.deepEqual([scope.reopen.phase, scope.reopen.report.missing.length], ['done', 1]);
tick({}); assert.equal(calls.length, 3, 'a finished reopen never runs again');
scope.searchRequestIdRef.current += 1; tick({}); assert.equal(scope.reopen, null, 'a new search removes the old report');

// A set queued while an old report is showing must survive that report's cleanup.
const queued = { ...base, phase: 'preparing' };
Object.assign(scope, { reopen: { ...base, phase: 'done', requestId: 1 } });
new Function(...Object.keys(scope), body)(...Object.values({ ...scope, setReopen: (update) => { scope.reopen = update(queued); } }));
assert.equal(scope.reopen, queued);

// Ordinary restores stay refill-only; History offers both actions.
const history = read('pages/dashboard/controlpanel.jsx');
assert(/onRestore=\{\(query\) => \{\s*queueSavedSearchRestore\(query\);/.test(history) && /onReopen=\{\(set\) => \{\s*queueSetReopen\(set\);/.test(history));

// --- Summary endpoints (?summary=1), on-demand detail fetches & independent timeouts ---
const memLocal = new Map([['access_token', 'tok-summary-test']]);
globalThis.localStorage = {
  getItem: (k) => (memLocal.has(k) ? memLocal.get(k) : null),
  setItem: (k, v) => memLocal.set(k, String(v)),
  removeItem: (k) => memLocal.delete(k),
  clear: () => memLocal.clear(),
};
globalThis.window = {
  location: { hostname: 'localhost', origin: 'http://localhost:5173', href: 'http://localhost:5173/dashboard/controlpanel' },
  dispatchEvent: () => {},
};
const recordedRequests = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const pathUrl = String(url);
  recordedRequests.push({ url: pathUrl, method: opts.method || 'GET', auth: opts.headers?.Authorization || '' });
  if (pathUrl.endsWith('/api/workspace/projects?summary=1')) {
    return new Response(JSON.stringify({ projects: [{ id: 'p1', name: 'EGFR', note: 'n', createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z' }] }), { status: 200 });
  }
  if (pathUrl.endsWith('/api/workspace/projects')) {
    return new Response(JSON.stringify({ projects: [{ id: 'p1', name: 'EGFR', note: 'n', links: [{ label: 'Doc', url: 'https://example.com' }], createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z' }] }), { status: 200 });
  }
  if (pathUrl.endsWith('/api/workspace/projects/p1')) {
    return new Response(JSON.stringify({ project: { id: 'p1', name: 'EGFR', note: 'n', links: [{ label: 'Doc', url: 'https://example.com' }], createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z' } }), { status: 200 });
  }
  if (pathUrl.endsWith('/api/workspace/sets?summary=1')) {
    return new Response(JSON.stringify({ sets: [{ id: 's1', name: 'Hits', note: '', projectId: 'p1', rowCount: 2, hasQuery: true, rowLabels: ['RPX 1', 'RPX 2'], createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z' }] }), { status: 200 });
  }
  if (pathUrl.endsWith('/api/workspace/sets')) {
    return new Response(JSON.stringify({ sets: [{ id: 's1', name: 'Hits', note: '', projectId: 'p1', query, rows: [{ id: '5', collection: 'real' }], createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z' }] }), { status: 200 });
  }
  if (pathUrl.endsWith('/api/workspace/sets/s1')) {
    return new Response(JSON.stringify({ set: { id: 's1', name: 'Hits', note: '', projectId: 'p1', query, rows: [{ id: '5', collection: 'real' }], createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z' } }), { status: 200 });
  }
  return new Response('{}', { status: 404 });
};

try {
  const api = await import('../client/src/utils/workspaceApi.js');
  const fullProjects = await api.listProjects();
  const sumProjects = await api.listProjects({ summary: true });
  const detailProject = await api.getProject('p1');
  const fullSets = await api.listSets();
  const sumSets = await api.listSets({ summary: true });
  const detailSet = await api.getSet('s1');

  assert.equal(api.isFullProject(fullProjects[0]), true, 'default listProjects remains full-endpoint compatible');
  assert.equal(api.isFullProject(sumProjects[0]), false, 'summary project has no links');
  assert.equal(api.isFullProject(detailProject), true, 'getProject returns full project with links');
  assert.equal(api.isFullSet(fullSets[0]), true, 'default listSets remains full-endpoint compatible');
  assert.equal(api.isFullSet(sumSets[0]), false, 'summary set omits query and rows');
  assert.equal(api.setRowCount(sumSets[0]), 2);
  assert.deepEqual(api.setSummaryRowLabels(sumSets[0]), ['RPX 1', 'RPX 2']);
  assert.equal(api.isFullSet(detailSet), true, 'getSet returns full set with query and rows');
  assert.ok(recordedRequests.every((r) => r.auth === 'Bearer tok-summary-test'), 'every workspace request sends Bearer token');

  // Independent request timeouts: a slow listProjects timeout never aborts sibling listSets sharing a parent controller.
  globalThis.fetch = (url, opts = {}) => {
    if (String(url).includes('/projects')) {
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
      });
    }
    return new Promise((resolve) => {
      setTimeout(() => resolve(new Response(JSON.stringify({ sets: [{ id: 's1', name: 'Hits', rowCount: 1, hasQuery: true, rowLabels: [] }] }), { status: 200 })), 40);
    });
  };
  const sharedParent = new AbortController();
  const [projRes, setRes] = await Promise.allSettled([
    api.listProjects({ controller: sharedParent, summary: true, timeout: 15 }),
    api.listSets({ controller: sharedParent, summary: true, timeout: 500 }),
  ]);
  assert.equal(projRes.status, 'rejected');
  assert.equal(projRes.reason?.code, 'TIMEOUT');
  assert.equal(sharedParent.signal.aborted, false, 'timeout in one request must not abort the shared parent controller');
  assert.equal(setRes.status, 'fulfilled', 'sibling request succeeds despite other source timing out');
  assert.equal(setRes.value.length, 1);
} finally {
  globalThis.fetch = originalFetch;
}

// WorkspacePanel uses ?summary=1 lists and guards project editing & set launches with on-demand detail fetches.
const panel = read('components/workspace/WorkspacePanel.jsx');
assert.ok(panel.includes('listProjects({ controller, summary: true, token })') && panel.includes('listSets({ controller, summary: true, token })'), 'WorkspacePanel loads summary lists');
assert.ok(panel.includes('getProject(id,') && panel.includes('getSet(id,'), 'WorkspacePanel fetches full project/set on demand');
assert.ok(panel.includes('startEditProject(project)') && panel.includes('Could not load project links before editing'), 'WorkspacePanel never opens ProjectForm before loading links');
assert.ok(panel.includes("handleSetLaunch(set, 'reopen')") && panel.includes("handleSetLaunch(set, 'restore')"), 'WorkspacePanel loads full set on demand for reopen and refill-only restore');

const saveDialog = read('components/workspace/SaveSetDialog.jsx');
assert.ok(saveDialog.includes('onClose={handleClose}') && saveDialog.includes('if (saving) dialogRef.current?.showModal();'),
  'repeated Escape during a save cannot hide a failure and leave Save unusable');

const dropOlder = panel.slice(panel.indexOf('const dropOlderReads ='), panel.indexOf('const countIn ='));
assert.ok(dropOlder.includes('if (controllerRef.current) load();') && dropOlder.includes('dropOlderReads(key, saved.id);') && dropOlder.includes('dropOlderReads(key, item.id);'),
  'a list read started before a save or delete cannot restore the old name or the deleted item');

console.log('✓ Saved sets and reopen checks passed');
