import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { selectVisibleSmartsRows } from '../client/src/utils/multiSmarts.js';
import { fetchWithGatewayRetry, isGatewayRetryable } from '../client/src/utils/gatewayRetry.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const simulation = readFileSync(
  path.join(root, 'client/src/pages/dashboard/simulation.jsx'),
  'utf8',
) + ['QueryControls', 'ResultTables', 'Feedback']
  .map((name) => readFileSync(path.join(root, `client/src/pages/dashboard/simulation/${name}.jsx`), 'utf8')).join('\n');
const stockOffersUtil = readFileSync(
  path.join(root, 'client/src/utils/stockOffers.js'),
  'utf8',
);
const controlPanel = readFileSync(path.join(root, 'client/src/pages/dashboard/controlpanel.jsx'), 'utf8');
const molstar = readFileSync(path.join(root, 'client/src/pages/dashboard/molstar3d.jsx'), 'utf8');
const emptyResponseFallbacks = (
  simulation.match(/responseText\.trim\(\) \? JSON\.parse\(responseText\) : \[\]/g) || []
).length;

const checks = [
  ['History refills Home without supplier calls or basket writes',
    !controlPanel.includes('Verified compound purchase offers are currently unavailable.')
    && !controlPanel.includes('/asinex/') && !controlPanel.includes('const addToCart')],
  ['Molstar never requests retired supplier prices or invents a price',
    !molstar.includes('/mol-price/search') && !/price(?:1|2|5|10)mg:.*100/.test(molstar)],

  ['browse requests have an abort controller', simulation.includes('const browseControllerRef = useRef(null)')],
  ['search requests have an abort controller', simulation.includes('const searchControllerRef = useRef(null)')],
  ['route cleanup aborts browse work', simulation.includes('browseControllerRef.current?.abort();')],
  ['route cleanup aborts search work', simulation.includes('searchControllerRef.current?.abort();')],
  ['new searches start from cursor zero', simulation.includes('const fromId = 0;')],
  ['new searches do not read the stale cursor', !simulation.includes('const fromId = lastFromId;')],
  ['catalog fetches carry cancellation signals', simulation.includes('signal: controller.signal')],
  ['a new search disables old infinite-scroll state', simulation.includes('isSearchActiveRef.current = false;')],
  ['search errors remain visible until the next search', !simulation.includes('setSearchError("");\n      }, 2000')],
  ['wrapped result arrays stay arrays', simulation.includes('Array.isArray(result.data)')],
  ['catalog result shapes share one normalizer', simulation.includes('resultRows.map(normalizeCatalogMolecule)')],
  // Catalog checkout identity moved into the shared offers util
  // (catalogOfferCode / cartItemFromCatalogPrice); the page must use it and
  // must not re-derive catalog identity inline.
  ['BAS codes outrank numeric row IDs for checkout (shared catalogOfferCode)', stockOffersUtil.includes('molecule.BAS_CODE || molecule.bas_code || molecule.basCode') && stockOffersUtil.includes('|| molecule.ASINEX_ID || molecule.id_number || molecule.id') && simulation.includes('cartItemFromCatalogPrice')],
  ['catalog rows carry the catalog pack prices from their own browse/search response', simulation.includes('PRICE_1MG: molecule.PRICE_1MG ?? molecule.price_1mg')],
  ['empty successful search pages are treated as no matches', emptyResponseFallbacks === 2],
  ['changing Per page keeps the rows of a search and applies to its next page',
    simulation.includes("if (searchSource !== 'asinex' || isSearchActive) return;")],
  ['a page is judged full by the size it asked for, not one chosen while it loaded',
    !/length >= pageSizeRef\.current/.test(simulation)],
  ['Load more keeps the method that produced the open results after the AI switch changes',
    simulation.includes('if (lastOpenMethodRef.current?.openUseAi) {')],
  ['open-compound downloads use the executed query, not an unsent edit',
    simulation.includes("const rawQuery = (lastSearchQueryRef.current || '').trim();")],
  ['an ID, exact or substructure search without matches does not advise a lower similarity threshold',
    simulation.includes("{isSearchActive && searchSource !== 'asinex' && searchType !== 'similarity'")],
  ['a DiffDock result too large for browser storage cannot crash Home or store the receptor twice',
    simulation.includes("JSON.stringify({ ...diffDockResult, protein: undefined })")
    && simulation.includes("console.error('Failed to hand the DiffDock result to the viewer:', error);")],
  ['blank search queries stay disabled', simulation.includes('!searchCode.trim()')],
  ['pre-search and no-match states are distinct', simulation.includes('No molecules matched this search.') && simulation.includes('Enter a molecule identifier or structure above')],
  ['search errors do not also show an empty-state prompt', simulation.includes('!topError && !searchError && topMolecules.length === 0')],
  ['simulation feedback is rendered on the active page', simulation.includes('{active && message && (') && simulation.includes('showMessage(`Added ') && simulation.includes('to cart`);')],
  ['copy failures do not block the browser', !simulation.includes('alert(')],
  ['selection fallbacks stay stable across renders', simulation.includes('const moleculeId = moleculeSelectionId(topMolecules[index], index)') && simulation.includes('handleCheckboxChange(mol, idx, e.target.checked)')],
  ['structure preview never mutates SMILES for fallback images', !simulation.includes("replace(/[^\\w")],
  ['retired API playground state is absent', !simulation.includes("'/api/hello'") && !simulation.includes('_fetchApiData')],
  ['SMILES copy uses the shared clipboard helper', simulation.includes("import { copyToClipboard } from '@/utils/copyToClipboard'")],
];

const { copyToClipboard } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/copyToClipboard.js')).href
);
const { workbookPacksForRow } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/compoundPriceGuide.js')).href
);
{
  const { decodeSmiles, historyMolecules, historySearchEntry, simulationHistoryRows } = await import('../client/src/utils/simulationHistory.js');
  const { queueSavedSearchRestore, takeQueuedSavedSearch } = await import('../client/src/utils/searchHistory.js');
  const largeRing = 'C%10CCCCCCCCCC%10';
  checks.push(['History CSV and filter keep %10 ring closures in raw SMILES',
    decodeSmiles(largeRing) === largeRing && simulationHistoryRows([{ smiles: largeRing }], largeRing).matches.length === 1]);
  checks.push(['History still decodes URL-encoded SMILES', decodeSmiles('CC%28%3DO%29O') === 'CC(=O)O' && decodeSmiles('C%2510CC%2510') === 'C%10CC%10']);
  const home = await import('../client/src/utils/ownedSearch.js');
  for (const [input, expected] of [
    ['N%23C%2C%5BNH4%2B%5D', ['N#C', '[NH4+]']],
    [[' CCO ', 'C%23N', null], ['CCO', 'C#N']],
    ['CCO, CCN', ['CCO', 'CCN']], ['C%10CC%10', ['C%10CC%10']],
    ['', []], [null, []], ['N/A', []], ['CC%ZZ', []], ['garbage', []], [{}, []],
  ]) {
    checks.push([`History normalizes ${JSON.stringify(input)}`, JSON.stringify(historyMolecules(input)) === JSON.stringify(expected)]);
  }
  const body = controlPanel.split('function findMolecule(smiles) {')[1].split('\n  }')[0];
  let destination;
  new Function('dialog', 'queueSavedSearchRestore', 'historySearchEntry', 'navigate', 'smiles', body)(
    { current: { close() {} } }, queueSavedSearchRestore, historySearchEntry, (path) => { destination = path; }, 'N#C',
  );
  const entry = takeQueuedSavedSearch();
  checks.push(['History queues one Home-compatible Stock query without running it',
    destination === '/dashboard/simulation' && entry.source === 'stock' && entry.mode === 'similarity'
    && home.OWNED_SEARCH_MODES.some(({ value }) => value === entry.mode)
    && JSON.stringify(home.parseSearchQueries(entry.queries.join('\n'), entry.mode)) === '["N#C"]'
    && takeQueuedSavedSearch() === null]);
  const viewerBody = molstar.split('const fetchAllMoleculePrices = async () => {')[1].split('\n  };')[0];
  let prices = { CCO: { price1mg: 100 } };
  new Function('viewerClearedRef', 'setMoleculePrices', viewerBody)(
    { current: false }, (value) => { prices = value; },
  );
  checks.push(['loading docking metadata clears old offers without a supplier request', Object.keys(prices).length === 0]);
}

checks.push(
  ['stock row mapping uses LAS, PRO and not-LAS separately', workbookPacksForRow('stock', 'LAS 001')?.packs[0]?.unitAmountCents === 19400 && workbookPacksForRow('stock', 'PRO 001')?.packs[0]?.unitAmountCents === 25100 && workbookPacksForRow('stock', 'ASN 001')?.packs[0]?.unitAmountCents === 13200],
  ['RPX and VPX rows use their own tiers and only three pack sizes', workbookPacksForRow('real', 'RPX 001')?.packs.length === 3 && workbookPacksForRow('real', 'RPX 001')?.packs[0]?.eur === 317 && workbookPacksForRow('virtual', 'VPX 001')?.packs[0]?.eur === 400],
  ['unexpected source prefixes cannot acquire a workbook price', workbookPacksForRow('stock', 'VPX 001') === null && workbookPacksForRow('real', 'LAS 001') === null],
);

const copied = [];
const removed = [];
const fakeTextarea = {
  value: '',
  style: {},
  focus: () => {},
  select: () => {},
  setSelectionRange: () => {},
  setAttribute: () => {},
  remove: () => { removed.push(true); },
};
const fakeDocument = {
  body: { appendChild: (node) => { copied.push(node.value); } },
  createElement: () => fakeTextarea,
  execCommand: (command) => command === 'copy',
};
const firstClickDenied = {
  navigator: {
    clipboard: {
      writeText: async () => {
        throw Object.assign(new Error('Document is not focused.'), { name: 'NotAllowedError' });
      },
    },
  },
  window: { isSecureContext: true, focus() {} },
  document: fakeDocument,
};

await copyToClipboard('CCO', firstClickDenied);
const firstClickRecovers = copied.includes('CCO') && removed.length === 1;

checks.push(['first-click Clipboard API rejection still copies via execCommand', firstClickRecovers]);

// ── Stock-compound search integrated into the Simulation result list ─────────
// The stock corpus is a second SOURCE in the same screen (not a link to Deep
// Similarity). These invariants protect: honest source switching (never a silent
// corpus fallback), offset pagination over the engine ranking (never a parsed
// compound code), a clear unprovisioned state, and stock rows that never get
// dressed up as purchasable Asinex rows.

checks.push(
  ['stock source posts to the authenticated stock endpoint', simulation.includes("/stock-search/similarity")],
  ['stock availability is probed via the status endpoint', simulation.includes("/stock-search/status")],
  ['stock search is similarity-only and restarts at offset zero', simulation.includes("const progressed = await runStockSearch(0, false,")],
  ['stock pagination advances by offset, never a parsed code', simulation.includes('stockOffsetRef.current = offsetStart + rows.length;') && simulation.includes('stockOffsetRef.current = 0;')],
  ['ASINEX paging cursor is the numeric row id, not the parsed display code', simulation.includes('const parsed = Number(molecule.id);')],
  ['score-ranked similarity is not paged by an unproven id cursor', simulation.includes("method !== 'similarity' && formattedMolecules.length >= pageSize")],
  ['switching the corpus aborts in-flight work and clears results', simulation.includes('const handleSourceChange = (nextSource) =>') && simulation.includes('searchControllerRef.current?.abort();') && simulation.includes('setTopMolecules([]);')],
  ['unprovisioned stock search is a visible state, not a fallback', simulation.includes('Stock-compound search is not available yet') && simulation.includes('Please try again later or choose another collection.')],
  ['stock rows render no purchase or pricing UI', !simulation.includes('>Purchase</') && !simulation.includes('stockOffersByCode') && !simulation.includes('/stock-offers')],
  ['owned search never starts the legacy IP currency lookup', /if \(searchSource !== 'asinex'\) return;\s*const initCurrency/.test(simulation)],
  ['stock snapshot quantities are labelled as dated snapshots', simulation.includes('Dated snapshot quantity from the supplier export')],
  ['stock empty/error states are distinct from the catalog', simulation.includes('No stock compounds matched this structure at the current')],
  ['stock row checkboxes share moleculeSelectionId with the docking handoff', simulation.includes('const id = moleculeSelectionId(mol, idx)')],
  // Fingerprint / metric selectors (binary RDKit only; no count/ctanimoto)
  ['stock fingerprint select is labelled for a11y', simulation.includes('aria-label="Stock fingerprint"')],
  ['stock metric select is labelled for a11y', simulation.includes('aria-label="Stock metric"')],
  ['stock fingerprint/metric state defaults to morgan/tanimoto', simulation.includes("useState('morgan')") && simulation.includes("useState('tanimoto')")],
  ['stock fingerprint/metric refs mirror state', simulation.includes('stockFingerprintTypeRef') && simulation.includes('stockSimilarityMetricRef')],
  ['stock method snapshot ref exists for result banners', simulation.includes('lastStockMethodRef')],
  ['runStockSearch forwards fingerprint_type and similarity_metric', simulation.includes('fingerprint_type: stockFingerprintTypeRef.current') && simulation.includes('similarity_metric: stockSimilarityMetricRef.current')],
  ['stock metric fallback label is Tanimoto (binary)', simulation.includes("'Tanimoto (binary)'")],
  ['stock UI states count-based searching is unavailable', simulation.includes('These are binary fingerprints.')],
  ['stock pagination dedupes by stockRowId via appendUniqueStockRows', simulation.includes('appendUniqueStockRows(prev, rows)')],
  ['hardcoded Morgan/Tanimoto results banner is gone', !simulation.includes('ranked by RDKit Morgan (ECFP4) Tanimoto similarity')],
);

// Pure row-mapping checks against REAL engine payloads captured 2026-09-06 from
// the isolated scratch stack on oracleOld (:8010, dataset 10) — see
// server/test/stock-search-route.test.mjs for the provenance note. This proves
// the client mapper preserves stock codes/IDs as strings and never invents
// Asinex fields, without needing a browser.
const { stockResultsFromPayload, appendUniqueStockRows } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/stockResults.js')).href
);
const fixtureDir = path.join(root, 'server/test/fixtures');
const page1Payload = JSON.parse(readFileSync(path.join(fixtureDir, 'stock-similarity-benzoic-page1.json'), 'utf8'));
const emptyPayload = JSON.parse(readFileSync(path.join(fixtureDir, 'stock-similarity-empty.json'), 'utf8'));

const mappedRows = stockResultsFromPayload(page1Payload);
const firstRow = mappedRows[0];
const { formulaFromRdkitJson, calculateCompoundDescriptors, loadCompoundDescriptors } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/compoundDescriptors.js')).href
);
const ethanolJson = { defaults: { atom: { z: 6, impHs: 0, chg: 0 } }, molecules: [{ atoms: [{ impHs: 3 }, { impHs: 2 }, { z: 8, impHs: 1 }] }] };
let deletedDescriptors = 0;
const descriptorRdkit = { get_mol: () => ({ is_valid: () => true, get_json: () => JSON.stringify(ethanolJson), get_descriptors: () => JSON.stringify({ amw: 46.069 }), delete: () => { deletedDescriptors++; } }) };
const ethanolDescriptors = calculateCompoundDescriptors(descriptorRdkit, 'CCO');
let descriptorLoads = 0;
const loadDescriptors = async () => { descriptorLoads++; return descriptorRdkit; };
const [cachedFirst, cachedSecond] = await Promise.all([loadCompoundDescriptors('CCO', loadDescriptors), loadCompoundDescriptors('CCO', loadDescriptors)]);
let invalidDescriptorsRejected = false;
try {
  calculateCompoundDescriptors({ get_mol: () => ({ is_valid: () => false, delete: () => { deletedDescriptors++; } }) }, 'broken');
} catch { invalidDescriptorsRejected = true; }
checks.push(
  ['owned result tables show compact identifier, lead-time and pack-price columns with exact structure previews', simulation.includes('>IDNUMBER</th>') && simulation.includes('>Lead time</th>') && simulation.includes('>Pack size · price') && !simulation.includes('<CompoundDescriptorCells') && simulation.includes('structurePreviewTrigger(mol.SMILES_STRING, code, { expanded })')],
  ['missing export lead time renders an em dash without invention', simulation.includes("{mol.snapshotLeadTime || '—'}") && mappedRows.every(row => typeof row.snapshotLeadTime === 'string')],
  ['formula derives implicit hydrogens from RDKit atoms', ethanolDescriptors.formula === 'C2H6O' && ethanolDescriptors.mw === 46.069],
  ['charged formula includes charge and explicit hydrogen exactly once', formulaFromRdkitJson({ defaults: ethanolJson.defaults, molecules: [{ atoms: [{ z: 7, impHs: 3, chg: 1 }, { z: 1 }] }] }) === 'H4N+'],
  ['formula does not invent an element for dummy attachment atoms', formulaFromRdkitJson({ defaults: ethanolJson.defaults, molecules: [{ atoms: [{ z: 0 }] }] }) === null],
  ['descriptor cache shares one parse for repeated exact SMILES', descriptorLoads === 1 && cachedFirst === cachedSecond],
  ['RDKit molecules are deleted on success and invalid structure', deletedDescriptors === 3 && invalidDescriptorsRejected],
);
checks.push(
  ['real scratch page maps to one Simulation row per engine hit', mappedRows.length === page1Payload.results.length],
  ['stock code survives mapping as a string with its prefix', firstRow && /^[A-Z]+ \d+$/.test(firstRow.stockCode) && firstRow.ASINEX_ID === firstRow.stockCode],
  ['structure survives mapping into the card SMILES field', firstRow && typeof firstRow.SMILES_STRING === 'string' && firstRow.SMILES_STRING.length > 0],
  ['similarity score survives as a number', firstRow && typeof firstRow.SIMILARITY === 'number'],
  ['stock rows are flagged and never gain Asinex price/IUPAC fields', mappedRows.every((row) => row.isStockRow === true && row.PRICE_1MG === undefined && row.IUPAC_NAME === undefined)],
  ['empty engine page maps to no rows', stockResultsFromPayload(emptyPayload).length === 0],
);

{
  // Leading-zero stock IDs are strings end to end (ASN 04188606 must never
  // become the number 4188606 or 0 in a card/selection key).
  const row = stockResultsFromPayload({
    found: true, count: 1, query_smiles: 'CCO',
    results: [{
      molecule_id: 999, canonical_smiles: 'CCO', similarity: 1,
      metadata: { ID: '04188606', MAIN_BAS: 'ASN 04188606', compound_id: 'ASN 04188606', CURRENT_TOT_AMOUNT_UM: '2012', CURRENT_TOT_NETTO_MG: '277.89999', Lead_TIME: '14 days' },
    }],
  })[0];
  checks.push(
    ['leading-zero stock IDs stay strings (ASN 04188606)', row && row.stockCode === 'ASN 04188606' && row.ASINEX_ID === 'ASN 04188606'],
    ['database row id is kept separate from the stock code', row && row.stockRowId === 999],
    ['stock export lead time survives mapping when present', row?.snapshotLeadTime === '14 days'],
  );
}

// Execute the real threshold handler to prove it cancels and resets a ranking.
const handlerBody = simulation.split('const handleThresholdChange = (value) => {')[1].split('\n  };')[0];
const calls = [];
const context = {
  searchSourceRef: { current: 'stock' },
  searchControllerRef: { current: { abort() { calls.push('abort'); } } },
  searchRequestIdRef: { current: 7 }, isSearchActiveRef: { current: true },
  isLoadingPageRef: { current: true }, stockOffsetRef: { current: 50 },
  openRankedCacheRef: { current: [{ chemblId: 'stale' }] },
};
for (const name of ['setSimilarityThreshold', 'setStockOffset', 'setIsSearchActive', 'setSearchLoading', 'setTopLoading', 'setHasMore', 'setTopMolecules', 'setSelectedMolecules', 'setSearchError', 'setOpenAiStage', 'setOpenAiExplanation']) context[name] = value => calls.push([name, value]);
new Function(...Object.keys(context), 'value', handlerBody)(...Object.values(context), 0.7);
checks.push(
  ['threshold change aborts the old stock ranking', calls.includes('abort') && context.searchRequestIdRef.current === 8],
  ['threshold change resets paging and old rows', context.stockOffsetRef.current === 0 && !context.isSearchActiveRef.current && calls.some(c => c[0] === 'setTopMolecules' && c[1].length === 0)],
  ['threshold change clears open AI cache', context.openRankedCacheRef.current === null],
  ['returning to stock retries unfinished availability', simulation.includes("if (stockStatusRef.current?.state !== 'available') fetchStockStatus()")],
  ['stock threshold matches API minimum', simulation.includes('searchSource === "stock" || isMultiSource(searchSource) ? "0.1"') && simulation.includes('Math.max(0.1, value)')],
);

// Execute handleStockMethodChange the same way — fingerprint/metric changes must
// invalidate the ranking exactly like a threshold change (stock/open reset body).
{
  const methodBody = simulation.split('const handleStockMethodChange = (field, value) => {')[1].split('\n  };')[0];
  const methodCalls = [];
  const methodCtx = {
    searchSourceRef: { current: 'stock' },
    searchControllerRef: { current: { abort() { methodCalls.push('abort'); } } },
    searchRequestIdRef: { current: 3 }, isSearchActiveRef: { current: true },
    isLoadingPageRef: { current: true }, stockOffsetRef: { current: 100 },
    stockFingerprintTypeRef: { current: 'morgan' },
    stockSimilarityMetricRef: { current: 'tanimoto' },
    openRankedCacheRef: { current: [{ chemblId: 'stale' }] },
  };
  for (const name of ['setStockFingerprintType', 'setStockSimilarityMetric', 'setStockOffset', 'setIsSearchActive', 'setSearchLoading', 'setTopLoading', 'setHasMore', 'setTopMolecules', 'setSelectedMolecules', 'setSearchError', 'setOpenAiStage', 'setOpenAiExplanation']) {
    methodCtx[name] = value => methodCalls.push([name, value]);
  }
  new Function(...Object.keys(methodCtx), 'field', 'value', methodBody)(...Object.values(methodCtx), 'fingerprint', 'maccs');
  checks.push(
    ['stock method change aborts the old ranking', methodCalls.includes('abort') && methodCtx.searchRequestIdRef.current === 4],
    ['stock method change resets paging and old rows', methodCtx.stockOffsetRef.current === 0 && !methodCtx.isSearchActiveRef.current && methodCalls.some(c => c[0] === 'setTopMolecules' && c[1].length === 0)],
    ['stock method change updates fingerprint state+ref', methodCalls.some(c => c[0] === 'setStockFingerprintType' && c[1] === 'maccs') && methodCtx.stockFingerprintTypeRef.current === 'maccs'],
    ['stock method change clears open AI cache', methodCtx.openRankedCacheRef.current === null],
  );
}

{
  const existing = [
    { stockRowId: 1, stockCode: 'ASN 1' },
    { stockRowId: 2, stockCode: 'ASN 2' },
  ];
  const incoming = [
    { stockRowId: 2, stockCode: 'ASN 2 dup' },
    { stockRowId: 3, stockCode: 'ASN 3' },
  ];
  const unique = appendUniqueStockRows(existing, incoming);
  checks.push(
    ['appendUniqueStockRows drops duplicate stockRowId across pages', unique.length === 1 && unique[0].stockRowId === 3],
    ['appendUniqueStockRows keeps novel rows', unique[0].stockCode === 'ASN 3'],
  );
}

checks.push(
  ['open source posts to the authenticated open-compounds endpoint', simulation.includes("/open-compounds/similarity")],
  ['open AI search posts to ai-search', simulation.includes("/open-compounds/ai-search")],
  ['open availability is probed via the status endpoint', simulation.includes("/open-compounds/status")],
  ['open search is similarity-only and restarts at offset zero', simulation.includes("runOpenSearch(0, false,") || simulation.includes("runOpenAiSearch({")],
  ['ChEMBL remains an explicit staging source', simulation.includes('value="open" checked={searchSource === \'open\'}') && simulation.includes('ChEMBL discovery · searched on its own') && simulation.includes('name="searchSource"')],
  ['open threshold floor is 0.4', simulation.includes('searchSource === "open" ? "0.4"') && simulation.includes('Math.max(0.4, value)')],
  ['open export uses authenticated export route', simulation.includes("/open-compounds/export")],
  ['open empty/error states are distinct', simulation.includes('No open compounds matched this structure')],
  ['open rows never claim purchase/stock', simulation.includes('not stocked or priced. Select rows for docking handoff.')],
  ['explicit Search without AI control exists', simulation.includes('Search without AI')],
  ['AI failure does not pretend deterministic search ran', simulation.includes('did not silently run that path')],
);

checks.push(
  ['all builds group Small molecules (stock + virtual) and Macrocycles (RPX + VPX) as selectable collections', simulation.includes("{ title: 'Small molecules', detail: 'Stock 630,646 · Virtual 6,717,749', collections: ['stock', 'smallvirtual'] }") && simulation.includes("{ title: 'Macrocycles', detail: 'RPX 18,171 · VPX 2,347,736', collections: ['real', 'virtual'] }") && simulation.includes('handleCollectionsChange(collections, e.target.checked)') && simulation.includes('handleCollectionsChange([entry.value], e.target.checked)') && !simulation.includes("{ value: 'asinex', title: 'Internal catalog'")],
  ['all builds open the Pyxis stock index', simulation.includes('useState("stock")') && simulation.includes("fetchStockStatus()")],
  ['a non-catalog default settles the browse spinner', !simulation.includes("if (searchSourceRef.current === 'asinex') fetchAllMolecules(0, false);") && simulation.includes('setInitialLoading(false);') && simulation.includes('setCatalogSettled(true);')],
  ['macrocycle status and similarity use authenticated routes', simulation.includes("/macrocycles/status") && simulation.includes("/macrocycles/similarity")],
  ['macrocycle search forwards its selected metric with the Morgan fingerprint', simulation.includes("fingerprint_type: 'morgan'") && simulation.includes('similarity_metric: macrocycleSimilarityMetricRef.current')],
  ['macrocycle metric options come from the dataset capabilities', simulation.includes('activeMacrocycleStatus.capabilities?.similarityMetrics') && simulation.includes('macrocycleMetricOptions')],
  ['macrocycle method selector is labelled for a11y', simulation.includes('aria-label="Macrocycle similarity method"')],
  ['macrocycle status clamps the metric to what the dataset can score', simulation.includes('countMetricsAvailable') && simulation.includes("macrocycleSimilarityMetricRef.current = 'tanimoto'")],
  ['macrocycle result banner reports the method that produced the rows', simulation.includes('macrocycleResultMethodLabel') && simulation.includes('macrocycleMetricLabel')],
  ['macrocycle count copy never claims MOE equivalence', simulation.includes('a Pyxis method, not MOE ctanimoto')],
  ['macrocycle rows retain source identity and docking handoff alongside owned offers', simulation.includes('Select rows for docking handoff.') && simulation.includes('CompoundShopPacks offer={mol.shopOffer}') && simulation.includes('Real RPX') && simulation.includes('Virtual VPX')],
  ['owned rows show server offers and the approved workbook tier', simulation.includes('CompoundShopPacks offer={mol.shopOffer}') && simulation.includes('up to 3 distinct compounds') && simulation.includes('review shipping and terms before checkout')],
  ['header blurb follows the selected collection', simulation.includes('sourceBlurb(searchSource)') && simulation.includes('const sourceBlurb = (source) => SOURCE_BLURBS[source]') && simulation.includes('Search small-molecule screening stock by structure.')],
  ['stock pack add confirms locally and counts repeats', simulation.includes("{justAdded ? '✓ Added to cart' : 'Add to cart'}") && simulation.includes('Added another ${selected.mg} mg pack of ${offer.code}')],
  ['query and results are adjacent columns with a wider query panel', simulation.includes('lg:grid-cols-[minmax(25rem,29rem)_minmax(0,1fr)]') && simulation.includes('aria-labelledby="results-heading"')],
  ['results offer explicit pagination in the two-column layout', simulation.includes('Load more results')],
);

{
  // Execute handleMacrocycleMethodChange the same way as the stock one: a metric
  // change defines a new ranking, and a non-macrocycle source is left untouched.
  const macroBody = simulation.split('const handleMacrocycleMethodChange = (value) => {')[1].split('\n  };')[0];
  const buildCtx = (source) => {
    const calls = [];
    const ctx = {
      MACROCYCLE_SOURCES: { real: { label: 'Real macrocycles' }, virtual: { label: 'Virtual macrocycles' } },
      searchSourceRef: { current: source },
      searchControllerRef: { current: { abort() { calls.push('abort'); } } },
      searchRequestIdRef: { current: 5 }, isSearchActiveRef: { current: true },
      isLoadingPageRef: { current: true }, stockOffsetRef: { current: 50 },
      openRankedCacheRef: { current: [{ chemblId: 'stale' }] },
      macrocycleSimilarityMetricRef: { current: 'tanimoto' },
    };
    for (const name of ['setMacrocycleSimilarityMetric', 'setStockOffset', 'setIsSearchActive', 'setSearchLoading', 'setTopLoading', 'setHasMore', 'setTopMolecules', 'setSelectedMolecules', 'setSearchError', 'setOpenAiStage', 'setOpenAiExplanation']) {
      ctx[name] = (value) => calls.push([name, value]);
    }
    return { ctx, calls };
  };
  const active = buildCtx('real');
  new Function(...Object.keys(active.ctx), 'value', macroBody)(...Object.values(active.ctx), 'count_tanimoto');
  checks.push(
    ['macrocycle metric change aborts the old ranking', active.calls.includes('abort') && active.ctx.searchRequestIdRef.current === 6],
    ['macrocycle metric change resets paging and old rows', active.ctx.stockOffsetRef.current === 0 && !active.ctx.isSearchActiveRef.current && active.calls.some((c) => c[0] === 'setTopMolecules' && c[1].length === 0)],
    ['macrocycle metric change updates state and ref', active.calls.some((c) => c[0] === 'setMacrocycleSimilarityMetric' && c[1] === 'count_tanimoto') && active.ctx.macrocycleSimilarityMetricRef.current === 'count_tanimoto'],
    ['macrocycle metric change clears the open AI cache', active.ctx.openRankedCacheRef.current === null],
  );
  const inactive = buildCtx('stock');
  new Function(...Object.keys(inactive.ctx), 'value', macroBody)(...Object.values(inactive.ctx), 'count_tanimoto');
  checks.push(
    ['macrocycle metric change leaves other corpora untouched', inactive.calls.length === 1 && inactive.ctx.stockOffsetRef.current === 50 && inactive.ctx.isSearchActiveRef.current === true],
  );
}

const { macrocycleResultsFromPayload, appendUniqueMacrocycleRows } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/macrocycleResults.js')).href
);
const macroRows = macrocycleResultsFromPayload({ results: [
  { molecule_id: 41, canonical_smiles: 'O=C1NC2C(NCCC2)CC1', similarity: 0.71, metadata: { MAIN_BAS: 'BAS 00132206', web_mg: '12.5', web_uM: '44', Lead_TIME: '28 days', source: 'macrocycle_real' } },
] }, 'real');
const virtualRows = macrocycleResultsFromPayload({ results: [
  { molecule_id: 1, canonical_smiles: 'C1CCCCC1', similarity: 1, metadata: { MAIN_BAS: 'VPX 900000001', web_mg: '', web_uM: '', CURRENT_TOT_NETTO_MG: '5', CURRENT_TOT_AMOUNT_UM: '11.3', Lead_TIME: '28 days' } },
] }, 'virtual');
const combinedRows = macrocycleResultsFromPayload({ results: [
  { source: 'real', molecule_id: 1, canonical_smiles: 'C1CCCCC1', similarity: 1, metadata: { MAIN_BAS: 'RPX 1' } },
  { source: 'virtual', molecule_id: 1, canonical_smiles: 'C1CCCCC1', similarity: 1, metadata: { MAIN_BAS: 'VPX 1' } },
] }, 'both');
checks.push(
  ['macrocycle hit preserves source, identity, structure, and numeric score', macroRows.length === 1 && macroRows[0].macrocycleSource === 'real' && macroRows[0].macrocycleCode === 'BAS 00132206' && macroRows[0].SMILES_STRING === 'O=C1NC2C(NCCC2)CC1' && macroRows[0].SIMILARITY === 0.71],
  ['macrocycle dated quantities and lead time survive with caveated labels', macroRows[0].snapshotMg === '12.5' && macroRows[0].snapshotUm === '44' && macroRows[0].snapshotLeadTime === '28 days' && simulation.includes('Dated supplier export; amount and lead time are unverified now')],
  ['virtual export amount fields appear when real-stock columns are blank', virtualRows[0].snapshotMg === '5' && virtualRows[0].snapshotUm === '11.3'],
  ['macrocycle hit cannot enter catalog pricing through row fields', macroRows[0].isMacrocycleRow === true && macroRows[0].PRICE_1MG === undefined && macroRows[0].STOCK_MG === undefined],
  ['macrocycle page append removes duplicate row IDs', appendUniqueMacrocycleRows(macroRows, [...macroRows, { ...macroRows[0], macrocycleRowId: 42 }]).length === 1],
  ['combined macrocycle rows keep equal structures and row IDs from both sources', combinedRows.length === 2 && combinedRows[0].macrocycleSource === 'real' && combinedRows[1].macrocycleSource === 'virtual' && appendUniqueMacrocycleRows([combinedRows[0]], [combinedRows[1]]).length === 1],
);

checks.push(['stock backend inherits the resolved Tanimoto default', readFileSync(path.join(root, 'server/index.js'), 'utf8').includes('stockSearchConfig({ ...process.env, TANIMOTO_API_BASE })')]);
checks.push(['open compounds routes are registered', readFileSync(path.join(root, 'server/index.js'), 'utf8').includes("/api/open-compounds/similarity")]);
checks.push(['open compounds AI route is registered', readFileSync(path.join(root, 'server/index.js'), 'utf8').includes("/api/open-compounds/ai-search")]);

const { parseSearchQueries, searchModesFromStatus, ownedRowsFromPayload, appendUniqueOwnedRows, isMultiSource, ownedSearchSourceParams, collectionsForSource, sourceForCollections } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/ownedSearch.js')).href
);
{
  const eq = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  checks.push(
    ['legacy single selections keep their dedicated sources', eq(['stock', 'real', 'virtual', 'both'], [['stock'], ['real'], ['virtual'], ['virtual', 'real']].map(sourceForCollections))],
    ['other selections become one ordered multi source', sourceForCollections(['virtual', 'stock', 'smallvirtual', 'real']) === 'multi:stock,smallvirtual,real,virtual' && sourceForCollections(['smallvirtual']) === 'multi:smallvirtual' && sourceForCollections([]) === null],
    ['collections round-trip through the page source', eq(collectionsForSource('both'), ['real', 'virtual']) && eq(collectionsForSource('multi:virtual,stock'), ['stock', 'virtual']) && eq(collectionsForSource('open'), [])],
    ['multi rows map by their own collection', eq(ownedRowsFromPayload({ results: [{ source: 'stock', molecule_id: 4, canonical_smiles: 'CCO', metadata: { MAIN_BAS: 'BAS 1' } }, { source: 'smallvirtual', molecule_id: 2, canonical_smiles: 'CCN', metadata: { ID: '1-2', MAIN_BAS: '1-2' } }] }, 'multi').map((row) => row.isStockRow ? 'stock' : row.macrocycleSource), ['stock', 'smallvirtual'])],
  );
  checks.push(
    ['batch parser preserves leading-zero identifiers and internal spaces', eq(parseSearchQueries('ASN 001, RPX 004\nVPX 003', 'id'), ['ASN 001', 'RPX 004', 'VPX 003'])],
    ['batch parser preserves disconnected chemical fragments', eq(parseSearchQueries('CCO.[Na+]\nCCN'), ['CCO.[Na+]', 'CCN'])],
    ['batch parser preserves SMARTS atom-list commas', eq(parseSearchQueries('[C,N]CC, [O,S]C', 'substructure'), ['[C,N]CC', '[O,S]C'])],
    ['batch parser preserves SMARTS bond-list commas', eq(parseSearchQueries('C-,=C, c1ccccc1\nC!-,:N\n[#6]~,@[#7],CC', 'substructure'), ['C-,=C', 'c1ccccc1', 'C!-,:N', '[#6]~,@[#7]', 'CC'])],
    ['batch parser still splits plain comma batches after ring closures and branches', eq(parseSearchQueries('c1ccccc1,C(C)C, CN', 'substructure'), ['c1ccccc1', 'C(C)C', 'CN'])],
    ['batch parser preserves CXSMILES metadata commas', eq(parseSearchQueries('CCO |$a,b,c$|,CCN'), ['CCO |$a,b,c$|', 'CCN'])],
    ['batch parser preserves duplicate input provenance', eq(parseSearchQueries('CCO,CCO'), ['CCO', 'CCO'])],
    ['batch parser ignores blank lines without changing nonblank entries', eq(parseSearchQueries('\nCCO\n\nCCN\n'), ['CCO', 'CCN'])],
    ['search capabilities require an available source', searchModesFromStatus({ available: false, modes: ['id', 'exact'] }, 'stock').length === 0],
    ['search capabilities cannot invent methods', eq(searchModesFromStatus({ available: true, modes: ['id', 'exact', 'made_up'] }, 'stock'), ['id', 'exact'])],
  );
  for (const [input, mode, expected] of [['CCO,,CCN', 'exact', 'empty'], ['CCO,', 'similarity', 'empty'], [Array(21).fill('CCO').join('\n'), 'exact', 'at most 20']]) {
    let error = ''; try { parseSearchQueries(input, mode); } catch (caught) { error = caught.message; }
    checks.push([`batch parser refuses ${expected} entries (${mode})`, error.includes(expected)]);
  }
  const offer = { source: 'stock', rowId: 9, token: 'signedfixture' };
  const rows = ownedRowsFromPayload({ results: [{ molecule_id: 9, canonical_smiles: 'CCO', metadata: { MAIN_BAS: 'ASN 001' }, shopOffer: offer, matchedQueryIndices: [0, 2] }] }, 'stock');
  checks.push(
    ['owned search mapping preserves signed offer, row identity and matching inputs', rows[0].shopOffer === offer && rows[0].stockRowId === 9 && eq(rows[0].matchedQueryIndices, [0, 2])],
    ['owned search append preserves unique source rows', appendUniqueOwnedRows(rows, [rows[0], { ...rows[0], stockRowId: 10 }], 'stock').length === 1],
    ['owned methods remain backed by capability discovery', simulation.includes('/owned-search/status') && simulation.includes("disabled: option.value !== 'similarity' && !ownedModes.includes(option.value)")],
    ['new owned requests preserve explicit source and chemistry mode', simulation.includes("API_CONFIG.buildApiUrl('/owned-search')") && simulation.includes('payload?.source !== request.source || payload?.mode !== request.mode')],
    ['query outcome and truncation are visible', simulation.includes('Results for each query') && simulation.includes('Counts are lower bounds') && simulation.includes('matchedQueryIndices.map')],
  );
}

// Execute the actual request handlers with a rejected engine query. This catches
// the failure-to-catalog transition, rather than only checking source strings.
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const searchBody = simulation.split('const handleSearch = async () => {')[1].split('\n  // Function to load more search results')[0].replace(/};\s*$/, '');
const rejectedCalls = [];
const rejectedContext = {
  isMultiSource, ownedSearchSourceParams,
  parseSearchQueries, searchModesFromStatus,
  AbortController, searchCode: '[N](C)(C)(C)C',
  MACROCYCLE_SOURCES: { real: true, virtual: true },
  getAuthToken: () => 'fixture',
  runStockSearch: async () => { throw new Error('RDKit rejected fixture'); },
  runOpenSearch: async () => { throw new Error('should not run open'); },
};
for (const name of new Set(searchBody.match(/\b\w+Ref\b/g))) rejectedContext[name] = { current: null };
rejectedContext.searchSourceRef.current = 'stock';
rejectedContext.hasMoreRef.current = true;
rejectedContext.browseRequestIdRef.current = 0;
rejectedContext.searchRequestIdRef.current = 0;
for (const name of new Set(searchBody.match(/\bset[A-Z]\w*/g))) rejectedContext[name] = value => rejectedCalls.push([name, value]);
await new AsyncFunction(...Object.keys(rejectedContext), searchBody)(...Object.values(rejectedContext));
checks.push(
  ['rejected stock query clears previous visible rows', rejectedCalls.some(([name, value]) => name === 'setTopMolecules' && value.length === 0)],
  ['rejected stock query cannot keep pagination enabled', rejectedContext.hasMoreRef.current === false && !rejectedCalls.some(([name, value]) => name === 'setHasMore' && value === true)],
  ['rejected stock query preserves the actual error', rejectedCalls.some(([name, value]) => name === 'setSearchError' && value.includes('RDKit rejected fixture'))],
);

const rejectedOpenCalls = [];
const rejectedOpenContext = {
  isMultiSource, ownedSearchSourceParams,
  parseSearchQueries, searchModesFromStatus,
  AbortController, searchCode: '[N](C)(C)(C)C',
  MACROCYCLE_SOURCES: { real: true, virtual: true },
  getAuthToken: () => 'fixture',
  runStockSearch: async () => { throw new Error('should not run stock'); },
  runOpenSearch: async () => { throw new Error('ChEMBL rejected fixture'); },
  runOpenAiSearch: async () => { throw new Error('should not run AI'); },
};
for (const name of new Set(searchBody.match(/\b\w+Ref\b/g))) rejectedOpenContext[name] = { current: null };
rejectedOpenContext.searchSourceRef.current = 'open';
rejectedOpenContext.openUseAiRef = { current: false };
rejectedOpenContext.hasMoreRef.current = true;
rejectedOpenContext.browseRequestIdRef.current = 0;
rejectedOpenContext.searchRequestIdRef.current = 0;
for (const name of new Set(searchBody.match(/\bset[A-Z]\w*/g))) rejectedOpenContext[name] = value => rejectedOpenCalls.push([name, value]);
await new AsyncFunction(...Object.keys(rejectedOpenContext), searchBody)(...Object.values(rejectedOpenContext));
checks.push(
  ['rejected open query clears previous visible rows', rejectedOpenCalls.some(([name, value]) => name === 'setTopMolecules' && value.length === 0)],
  ['rejected open query cannot keep pagination enabled', rejectedOpenContext.hasMoreRef.current === false && !rejectedOpenCalls.some(([name, value]) => name === 'setHasMore' && value === true)],
  ['rejected open query preserves the actual error', rejectedOpenCalls.some(([name, value]) => name === 'setSearchError' && value.includes('ChEMBL rejected fixture'))],
);

const rejectedMacroCalls = [];
const rejectedMacroContext = {
  isMultiSource, ownedSearchSourceParams,
  parseSearchQueries, searchModesFromStatus,
  AbortController, searchCode: '[N](C)(C)(C)C',
  MACROCYCLE_SOURCES: { real: true, virtual: true },
  getAuthToken: () => 'fixture',
  runMacrocycleSearch: async () => { throw new Error('Macrocycle query rejected'); },
};
for (const name of new Set(searchBody.match(/\b\w+Ref\b/g))) rejectedMacroContext[name] = { current: null };
rejectedMacroContext.searchSourceRef.current = 'real';
rejectedMacroContext.hasMoreRef.current = true;
rejectedMacroContext.browseRequestIdRef.current = 0;
rejectedMacroContext.searchRequestIdRef.current = 0;
for (const name of new Set(searchBody.match(/\bset[A-Z]\w*/g))) rejectedMacroContext[name] = value => rejectedMacroCalls.push([name, value]);
await new AsyncFunction(...Object.keys(rejectedMacroContext), searchBody)(...Object.values(rejectedMacroContext));
checks.push(
  ['rejected macrocycle query clears results without fallback', rejectedMacroCalls.some(([name, value]) => name === 'setTopMolecules' && value.length === 0) && !rejectedMacroCalls.some(([name, value]) => name === 'setHasMore' && value === true)],
  ['rejected macrocycle query shows its error', rejectedMacroCalls.some(([name, value]) => name === 'setSearchError' && value.includes('Macrocycle query rejected'))],
);

// Exercise the new owned batch branch of the actual handler: no legacy fallback,
// old rows clear before a request, and source/query snapshots drive later paging.
{
  const requestCalls = [];
  const updates = [];
  const context = {
    AbortController, searchCode: 'ASN 001, ASN 002', parseSearchQueries, searchModesFromStatus, isMultiSource, ownedSearchSourceParams,
    MACROCYCLE_SOURCES: { both: true, real: true, virtual: true }, getAuthToken: () => 'fixture',
    runOwnedSearch: async (offset, append, options) => { requestCalls.push({ offset, append, ...options.request }); return true; },
    runStockSearch: async () => { throw new Error('legacy fallback must not run'); },
  };
  for (const name of new Set(searchBody.match(/\b\w+Ref\b/g))) context[name] = { current: null };
  Object.assign(context, {
    searchSourceRef: { current: 'stock' }, searchTypeRef: { current: 'id' },
    ownedSearchStatusRef: { current: { stock: { available: true, modes: ['id', 'similarity'], maxQueries: 20 } } },
    similarityThresholdRef: { current: 0.7 }, stockFingerprintTypeRef: { current: 'morgan' }, stockSimilarityMetricRef: { current: 'tanimoto' },
    browseRequestIdRef: { current: 0 }, searchRequestIdRef: { current: 0 }, hasMoreRef: { current: true },
  });
  for (const name of new Set(searchBody.match(/\bset[A-Z]\w*/g))) context[name] = value => updates.push([name, value]);
  await new AsyncFunction(...Object.keys(context), searchBody)(...Object.values(context));
  checks.push(
    ['batch ID request carries only selected source and exact input entries', requestCalls.length === 1 && requestCalls[0].source === 'stock' && requestCalls[0].mode === 'id' && requestCalls[0].queries.join('|') === 'ASN 001|ASN 002'],
    ['new batch search clears old rows and selections first', updates.some(([name, value]) => name === 'setTopMolecules' && value.length === 0) && updates.some(([name, value]) => name === 'setSelectedMolecules' && value.size === 0)],
    ['batch pagination retains the original request snapshot', context.ownedSearchRequestRef.current.mode === 'id' && context.ownedSearchRequestRef.current.queries[0] === 'ASN 001' && context.isSearchActiveRef.current === true],
    ['batch success preserves original query text', updates.some(([name, value]) => name === 'setLastSearchQuery' && value === 'ASN 001, ASN 002') && !updates.some(([name]) => name === 'setSearchCode')],
  );
  requestCalls.length = 0; updates.length = 0;
  context.ownedSearchStatusRef.current.stock = { available: true, modes: ['similarity'] };
  await new AsyncFunction(...Object.keys(context), searchBody)(...Object.values(context));
  checks.push(['unsupported mode refuses locally without searching another collection', !requestCalls.length && updates.some(([name, value]) => name === 'setSearchError' && value.includes('No other collection was searched')) && context.hasMoreRef.current === false]);
  requestCalls.length = 0; updates.length = 0;
  // A mixed selection always uses owned search, even for one similarity query.
  context.searchSourceRef.current = 'multi:stock,smallvirtual'; context.searchTypeRef.current = 'similarity';
  context.ownedSearchStatusRef.current['multi:stock,smallvirtual'] = { available: true, modes: ['similarity'], maxQueries: 20 };
  const singleQuery = { ...context, searchCode: 'CCO' };
  await new AsyncFunction(...Object.keys(singleQuery), searchBody)(...Object.values(singleQuery));
  checks.push(['mixed collections send one multi request with Morgan Tanimoto and never a legacy path',
    requestCalls.length === 1 && requestCalls[0].source === 'multi' && requestCalls[0].sources.join(',') === 'stock,smallvirtual'
      && requestCalls[0].fingerprint_type === 'morgan' && requestCalls[0].similarity_metric === 'tanimoto']);
}
{
  const body = simulation.split('const runOwnedSearch = async (offset, append, { token, controller, requestId, request }) => {')[1].split('\n  };')[0];
  const controller = new AbortController();
  const changes = [];
  const request = { source: 'stock', mode: 'exact', queries: ['CCO'] };
  let payload = { source: 'stock', mode: 'exact', results: [{ molecule_id: 9, canonical_smiles: 'CCO', metadata: { MAIN_BAS: 'ASN 001' }, matchedQueryIndices: [0] }], hasMore: false, queries: [{ index: 0, input: 'CCO', status: 'matched', matchCount: 1 }], total: 1 };
  const context = { API_CONFIG: { buildApiUrl: route => route }, ownedRowsFromPayload, appendUniqueOwnedRows,
    pageSizeRef: { current: 10 }, searchControllerRef: { current: controller }, searchRequestIdRef: { current: 5 }, stockOffsetRef: { current: 0 }, hasMoreRef: { current: true },
    fetchWithGatewayRetry: async (url, options) => { changes.push(['request', url, options]); return { ok: true, json: async () => payload }; },
  };
  for (const name of new Set(body.match(/\bset[A-Z]\w*/g))) context[name] = value => changes.push([name, typeof value === 'function' ? value([]) : value]);
  const run = new AsyncFunction(...Object.keys(context), 'offset', 'append', '{ token, controller, requestId, request }', body);
  await run(...Object.values(context), 0, false, { token: 'fixture', controller, requestId: 5, request });
  checks.push(
    ['owned request is authenticated, cancelable and carries explicit mode', changes[0][2].headers.Authorization === 'Bearer fixture' && changes[0][2].signal === controller.signal && JSON.parse(changes[0][2].body).mode === 'exact'],
    ['owned response preserves provenance and stops pagination explicitly', changes.some(([name, value]) => name === 'setTopMolecules' && value[0].matchedQueryIndices[0] === 0) && context.hasMoreRef.current === false],
  );
  changes.length = 0; context.searchRequestIdRef.current = 6;
  const superseded = await run(...Object.values(context), 0, false, { token: 'fixture', controller, requestId: 5, request });
  checks.push(['superseded owned response cannot repopulate the table', superseded === false && !changes.some(([name]) => name.startsWith('set'))]);
  context.searchRequestIdRef.current = 5; payload = { ...payload, source: 'open' };
  let refused = false; try { await run(...Object.values(context), 0, false, { token: 'fixture', controller, requestId: 5, request }); } catch { refused = true; }
  checks.push(['owned response from wrong source is rejected atomically', refused]);
}

{
  // A failed page used to read "No more results to load" and take the button away.
  const body = simulation.split('const loadMoreSearchResults = async () => {')[1].split('\n  };')[0];
  const updates = [];
  let pages = 0;
  const context = {
    AbortController, console: { error() {} }, getAuthToken: () => 'fixture',
    runStockSearch: async () => { pages += 1; if (pages === 1) throw new Error('HTTP 500'); },
  };
  for (const name of new Set(body.match(/\b\w+Ref\b/g))) context[name] = { current: null };
  for (const name of new Set(body.match(/\bset[A-Z]\w*/g))) context[name] ??= value => updates.push([name, value]);
  Object.assign(context, {
    isSearchActiveRef: { current: true }, lastSearchQueryRef: { current: 'CCO' }, searchRequestIdRef: { current: 1 },
    searchSourceRef: { current: 'stock' }, hasMoreRef: { current: true },
  });
  const loadMore = () => new AsyncFunction(...Object.keys(context), body)(...Object.values(context));
  await loadMore();
  checks.push(['a failed next page keeps the retry button but stops scroll from repeating it',
    updates.some(([name, value]) => name === 'setSearchError' && value.includes('Could not load more results'))
      && !updates.some(([name]) => name === 'setHasMore') && context.hasMoreRef.current === false]);
  updates.length = 0;
  await loadMore();
  checks.push(['retrying the next page clears the error and resumes paging',
    pages === 2 && updates.some(([name, value]) => name === 'setSearchError' && value === '') && context.hasMoreRef.current === true]);
  checks.push(['Open compounds never shows customers the server-setting reason AI is off', !simulation.includes('openStatus.ai?.reason')]);
  checks.push(['Enter in a docking field runs that docking form',
    simulation.includes('<form id="simulation-inputs" onSubmit={event => { event.preventDefault(); handleSimulation(); }}')
      && simulation.includes('<form id="diffdock-inputs" onSubmit={event => { event.preventDefault(); handleDiffDock(); }}')]);
}

const { openResultsFromPayload } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/openResults.js')).href
);
const openMapped = openResultsFromPayload({
  results: [{
    rank: 1,
    chemblId: 'CHEMBL1373993',
    smiles: 'O=C(O)CSc1nc2ccccc2s1',
    similarity: 1,
    sourceUrl: 'https://www.ebi.ac.uk/chembl/compound_report_card/CHEMBL1373993/',
    sourceLabel: 'ChEMBL',
    inchiKey: 'ZZUQWNYNSKJLPI-UHFFFAOYSA-N',
  }],
});
checks.push(
  ['open mapper keeps ChEMBL id as selection key', openMapped[0]?.ASINEX_ID === 'CHEMBL1373993' && openMapped[0]?.isOpenRow === true],
  ['open mapper never invents prices', openMapped[0]?.PRICE_1MG === undefined],
);

const browseBody = simulation.split('const fetchAllMolecules = async (page = 0, append = false, requestedPageSize = pageSizeRef.current) => {')[1].split('\n  };')[0];
// No fetch mocks: reaching the catalog network code would fail this execution.
await new AsyncFunction('searchSourceRef', 'searchControllerRef', browseBody)({ current: 'stock' }, { current: null });
await new AsyncFunction('searchSourceRef', 'searchControllerRef', browseBody)({ current: 'open' }, { current: null });
await new AsyncFunction('searchSourceRef', 'searchControllerRef', browseBody)({ current: 'asinex' }, { current: {} });
checks.push(['catalog handler refuses stock/open source and pending searches before fetching', true]);

// Selected purchases are atomic and retain source/row identity and chosen packs.
{
  const { addSelectedShopPacks, offerSelectionKey } = await import(pathToFileURL(path.join(root, 'client/src/utils/compoundSelection.js')).href);
  const offer = (rowId, source = 'real') => ({ source, rowId, code: `RPX ${rowId}`, smiles: 'CCO', token: `signed-${source}-${rowId}`, packs: [{ mg: 1, unitAmountCents: 36033, eur: 317 }, { mg: 5, unitAmountCents: 47741, eur: 420 }] });
  const selections = [{ offer: offer(1), amountMg: 5 }, { offer: offer(1, 'virtual'), amountMg: 1 }];
  const initial = [];
  const ordered = addSelectedShopPacks(initial, selections);
  checks.push(['selected ordering preserves packs and separates equal real/virtual row IDs', initial.length === 0 && ordered.length === 2 && ordered[0].amountMg === 5 && ordered[1].catalogSource === 'virtual' && offerSelectionKey(selections[0].offer) !== offerSelectionKey(selections[1].offer)]);
  let rejected = false;
  try { addSelectedShopPacks(ordered, [{ offer: offer(2), amountMg: 1 }, { offer: offer(3), amountMg: 1 }]); } catch { rejected = true; }
  checks.push(['over-limit bulk selection leaves the existing basket unchanged', rejected && ordered.length === 2 && ordered.every(item => item.quantity === 1)]);
  rejected = false;
  try { addSelectedShopPacks(ordered, [{ offer: offer(2), amountMg: 1 }, { offer: null, amountMg: 1 }]); } catch { rejected = true; }
  checks.push(['missing selected offer refuses the whole batch', rejected && ordered.length === 2]);
  rejected = false;
  try { addSelectedShopPacks([], []); } catch { rejected = true; }
  checks.push(['empty selected batch is refused', rejected]);
  const identityBody = simulation.split('const moleculeSelectionId = (molecule, index) => ')[1].split(';')[0];
  const identity = new Function('molecule', 'index', `return ${identityBody}`);
  checks.push(['stock selection preserves distinct index rows with duplicate display codes', identity({ isStockRow: true, stockRowId: 10, ASINEX_ID: 'BAS 001' }, 0) !== identity({ isStockRow: true, stockRowId: 11, ASINEX_ID: 'BAS 001' }, 1)]);
}

// Execute selection and submission handlers: selecting products must preserve
// the editable query while docking still submits those products, never the query.
{
  const identityBody = simulation.split('const moleculeSelectionId = (molecule, index) => ')[1].split(';')[0];
  const moleculeSelectionId = new Function('molecule', 'index', `return ${identityBody}`);
  const topMolecules = [
    { isStockRow: true, stockRowId: 1, ASINEX_ID: 'same-code', SMILES_STRING: 'CCO' },
    { isStockRow: true, stockRowId: 2, ASINEX_ID: 'same-code', SMILES: 'CCN' },
    { isMacrocycleRow: true, macrocycleSource: 'real', macrocycleRowId: 1, smiles: 'C1CCCCC1' },
  ];
  let selectedMolecules = new Set();
  const searchCode = 'O=C1NC2C(NCCC2)CC1';
  const setSelectedMolecules = value => { selectedMolecules = typeof value === 'function' ? value(selectedMolecules) : value; };
  const setSearchCode = () => { throw new Error('Result selection overwrote the search query'); };
  const singleBody = simulation.split('const handleCheckboxChange = useCallback((molecule, index, isChecked) => {')[1].split('\n  }, []);')[0];
  const allBody = simulation.split('const handleSelectAll = (isChecked) => {')[1].split('\n  };')[0];
  const select = new Function('moleculeSelectionId', 'topMolecules', 'setSelectedMolecules', 'setSearchCode', 'molecule', 'index', 'isChecked', singleBody);
  const selectAll = new Function('moleculeSelectionId', 'topMolecules', 'setSelectedMolecules', 'setSearchCode', 'isChecked', 'visibleSmartsIndices', 'selectVisibleSmartsRows', allBody);
  const inputBody = simulation.split('const dockingInput = ')[1].split(';')[0];
  const input = (searchType = 'similarity', queryCount = 1) => new Function('selectedMolecules', 'topMolecules', 'moleculeSelectionId', 'searchCode', 'searchType', 'queryCount', `return ${inputBody}`)(selectedMolecules, topMolecules, moleculeSelectionId, searchCode, searchType, queryCount);
  checks.push(['without selection docking falls back to the preserved query', input() === searchCode]);
  checks.push(['ID/SMARTS/batch query text never becomes the docking ligand', input('id') === '' && input('substructure') === '' && input('similarity', 3) === '']);
  select(moleculeSelectionId, topMolecules, setSelectedMolecules, setSearchCode, topMolecules[1], 1, true);
  checks.push(['selecting a row preserves the query and uses that exact row for docking', selectedMolecules.has('stock-2') && input() === 'CCN']);
  select(moleculeSelectionId, topMolecules, setSelectedMolecules, setSearchCode, topMolecules[1], 1, false);
  checks.push(['unticking the last result restores query fallback without clearing it', selectedMolecules.size === 0 && input() === searchCode]);
  selectAll(moleculeSelectionId, topMolecules, setSelectedMolecules, setSearchCode, true, [0, 1, 2], selectVisibleSmartsRows);
  checks.push(['select-all keeps distinct identities without joining multiple molecules for docking', selectedMolecules.size === 3 && input() === '']);
  selectAll(moleculeSelectionId, topMolecules, setSelectedMolecules, setSearchCode, false, [0, 1, 2], selectVisibleSmartsRows);
  checks.push(['deselect-all preserves the original query', selectedMolecules.size === 0 && input() === searchCode]);
  selectAll(moleculeSelectionId, topMolecules, setSelectedMolecules, setSearchCode, true, [1], selectVisibleSmartsRows);
  checks.push(['SMARTS-filter select-all preserves original row index and docking identity', selectedMolecules.size === 1 && selectedMolecules.has('stock-2') && input() === 'CCN']);
  selectAll(moleculeSelectionId, topMolecules, setSelectedMolecules, setSearchCode, false, [1], selectVisibleSmartsRows);
  checks.push(['SMARTS-filter deselection restores query without rewriting it', selectedMolecules.size === 0 && input() === searchCode]);
  checks.push(['search remains available while multiple results are selected', !simulation.includes('selectedMolecules.size > 1 || sourceSearchDisabled')]);

  const submissions = [];
  let creditSignals = 0;
  const ctx = {
    searchCode, dockingInput: 'CCN', simPdbId: '7WH5', diffDockPdbId: '7WH5', diffDockLigandId: '',
    AbortController, simulationControllerRef: { current: null }, diffDockControllerRef: { current: null }, diffDockSubmittedLigandRef: { current: '' },
    window: { setTimeout: () => 1, clearTimeout() {} },
    API_CONFIG: { buildApiUrl: value => value }, getAuthToken: () => null,
    clearViewerStorage() {}, clearDiffDockStorage() {},
    notifyCreditsChanged: () => { creditSignals += 1; },
    fetch: async (url, options) => {
      submissions.push({ url, body: JSON.parse(options.body) });
      return { ok: false, status: 400, json: async () => ({ error: 'Local submission fixture: no compute' }) };
    },
  };
  for (const name of ['setSimError', 'setSimLoading', 'setSimResult', 'setDiffDockError', 'setDiffDockLoading', 'setDiffDockResult']) ctx[name] = () => {};
  const submitDocking = new AsyncFunction(...Object.keys(ctx), simulation.split('const handleSimulation = async () => {')[1].split('\n  };')[0]);
  const submitDiffDock = new AsyncFunction(...Object.keys(ctx), simulation.split('const handleDiffDock = async () => {')[1].split('\n  };')[0]);
  await submitDocking(...Object.values(ctx));
  checks.push(['one-click docking sends the selected structure instead of the query', submissions[0]?.body.smiles === encodeURIComponent('CCN') && submissions[0]?.body.pdbid === '7WH5']);
  await submitDiffDock(...Object.values(ctx));
  checks.push(['DiffDock sends and snapshots the selected structure', submissions[1]?.body.ligand === 'CCN' && submissions[1]?.body.ligandKind === 'smiles' && ctx.diffDockSubmittedLigandRef.current === 'CCN']);
  ctx.diffDockLigandId = ' explicit-ligand ';
  await submitDiffDock(...Object.values(ctx));
  checks.push(['an explicit DiffDock ligand still overrides selection', submissions[2]?.body.ligand === 'explicit-ligand' && submissions[2]?.body.ligandKind === 'id' && ctx.diffDockSubmittedLigandRef.current === 'explicit-ligand']);
  checks.push(['DiffDock preview handoff uses the submitted snapshot after edits', simulation.includes("localStorage.setItem('diffdock_ligand_input', diffDockSubmittedLigandRef.current)") && simulation.includes("localStorage.setItem('diffdock_ligand_id', diffDockSubmittedLigandRef.current)")]);
  const completed = [];
  ctx.setSimResult = ctx.setDiffDockResult = value => { if (value) completed.push(value); };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ simulationKey: 'completed' }) });
  const pending = [submitDocking(...Object.values(ctx)), submitDiffDock(...Object.values(ctx))];
  ctx.simPdbId = ctx.diffDockPdbId = '44HP';
  await Promise.all(pending);
  checks.push(['pending requests keep their original receptor after form edits',
    completed.length === 2 && completed.every(run => run.submittedPdbId === '7WH5')]);
  checks.push(['every settled dock refreshes the credit balance, including failures that refund', creditSignals === 5]);

}

// Execute the real effects' early exits: hidden or already handed-off results
// must not touch viewer storage or navigate another dashboard page.
const simulationHandoffBody = simulation.split('// Redirect to Molstar3D when simulation results are available')[1].split('useEffect(() => {')[1].split('}, [active, simResult, navigate]);')[0];
const result = { simulationKey: 'completed' };
const evaluateSimulationHandoff = new Function('active', 'simResult', 'simHandoffRef', simulationHandoffBody);
evaluateSimulationHandoff(false, result, { current: null });
evaluateSimulationHandoff(true, result, { current: result });
const diffDockHandoffBody = simulation.split('// Redirect to RDKit Molecule Viewer when DiffDock results are available')[1].split('useEffect(() => {')[1].split('}, [active, diffDockResult, navigate]);')[0];
const evaluateDiffDockHandoff = new Function('active', 'diffDockResult', 'diffDockHandoffRef', diffDockHandoffBody);
evaluateDiffDockHandoff(false, result, { current: null });
evaluateDiffDockHandoff(true, result, { current: result });
checks.push(['viewer effects read the completed receptor only',
  simulationHandoffBody.includes('simResult.submittedPdbId') && !simulationHandoffBody.includes('simPdbId')
  && diffDockHandoffBody.includes('diffDockResult.submittedPdbId') && !diffDockHandoffBody.includes('diffDockPdbId')]);
checks.push(['hidden and already-opened docking results do not write storage or navigate', true]);

const scrollBody = simulation.split('// Separate useEffect for scroll handling')[1].split('useEffect(() => {')[1].split('}, [active]);')[0];
const listeners = new Map();
let pageCalls = 0;
const scrollWindow = {
  innerHeight: 900,
  addEventListener: (name, listener) => listeners.set(name, listener),
  removeEventListener: name => listeners.delete(name),
};
const evaluateScroll = new Function('active', 'window', 'document', 'setTimeout', 'clearTimeout', 'hasMoreRef', 'topLoadingRef', 'initialLoadingRef', 'isLoadingPageRef', 'isSearchActiveRef', 'loadMoreSearchResults', 'smartsFilterPausedRef', scrollBody);
const scrollArgs = [scrollWindow, { documentElement: { scrollTop: 0, offsetHeight: 900 } }, fn => { fn(); return 1; }, () => {}, { current: true }, { current: false }, { current: false }, { current: false }, { current: true }, () => { pageCalls++; }, { current: false }];
evaluateScroll(false, ...scrollArgs);
checks.push(['inactive Home installs no window paging listener', listeners.size === 0]);
const stopPaging = evaluateScroll(true, ...scrollArgs);
listeners.get('scroll')();
stopPaging();
checks.push(['active Home pages and removes its listener when hidden', pageCalls === 1 && listeners.size === 0]);
const stopFilteredPaging = evaluateScroll(true, ...scrollArgs.slice(0, -1), { current: true });
listeners.get('scroll')();
stopFilteredPaging();
checks.push(['SMARTS filtering pauses scroll auto-pagination without requesting hidden pages', pageCalls === 1 && listeners.size === 0]);

const editorBody = simulation.split('const handleEditorLoad = () => {')[1].split('\n  };')[0];
const editorStates = [];
const editorWindow = { clearTimeout() {}, setTimeout: fn => { editorWindow.tick = fn; return 1; } };
const editorRef = { current: { contentWindow: {} } };
new Function('window', 'editorReadyTimerRef', 'ketcherIframeRef', 'setEditorState', editorBody)(editorWindow, { current: null }, editorRef, state => editorStates.push(state));
checks.push(['iframe load waits for Ketcher API readiness', editorStates.length === 0 && typeof editorWindow.tick === 'function']);
let startupFocusReleased = false;
editorRef.current.contentDocument = { activeElement: { blur: () => { startupFocusReleased = true; } } };
editorRef.current.contentWindow.ketcher = { getSmiles() {} };
editorWindow.tick();
checks.push(['editor unlocks only after its API is usable', editorStates.length === 1 && editorStates[0] === 'ready']);
checks.push(['editor releases startup focus before revealing its fixed-height frame', startupFocusReleased && simulation.includes("style={editorState === 'ready' ? undefined : { display: 'none' }}")]);
// ── TPSA, attribute CSV export and search history (owner request 2026-11) ──
{
  const { buildResultsCsv, csvCell, resultRowIdentity } = await import(
    pathToFileURL(path.join(root, 'client/src/utils/resultsExport.js')).href
  );
  const descriptorWithTpsa = calculateCompoundDescriptors({ get_mol: () => ({ is_valid: () => true, get_json: () => JSON.stringify(ethanolJson), get_descriptors: () => JSON.stringify({ amw: 46.069, tpsa: 20.23, CrippenClogP: -0.0014, NumHBD: 1, NumHBA: 1, NumRotatableBonds: 0, NumHeavyAtoms: 3 }), delete: () => {} }) }, 'CCO');
  const stockRow = { isStockRow: true, stockCode: 'BAS 1', SMILES_STRING: 'CCO', SIMILARITY: 0.91234, STOCK_MG: 12, snapshotLeadTime: '1 week' };
  const csv = buildResultsCsv([stockRow, { macrocycleCode: '=HYPERLINK("x")', macrocycleSource: 'real', SMILES_STRING: 'bad', SIMILARITY: null }], [descriptorWithTpsa, null], { similarity: true });
  const csvLines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  const { queueSavedSearchRestore, takeQueuedSavedSearch } = await import(
    pathToFileURL(path.join(root, 'client/src/utils/searchHistory.js')).href
  );
  queueSavedSearchRestore({ source: 'stock', mode: 'similarity', queries: ['CCO'] });
  const queuedFirstTake = takeQueuedSavedSearch();
  const queuedSecondTake = takeQueuedSavedSearch();
  const libraryHistory = readFileSync(path.join(root, 'client/src/components/SearchHistory.jsx'), 'utf8');
  checks.push(
    ['RDKit TPSA and Lipinski-style attributes come from the same exact-SMILES parse', descriptorWithTpsa.tpsa === 20.23 && descriptorWithTpsa.hbd === 1 && descriptorWithTpsa.clogp === -0.0014 && ethanolDescriptors.tpsa === null],
    ['every owned and open result table shows a TPSA column', (simulation.match(/<PolarSurfaceValue smiles=/g) || []).length === 2 && (simulation.match(/<tbody>\{renderOwnedRows\(\)\}<\/tbody>/g) || []).length === 3 && !simulation.includes('<CompoundDescriptorCells')],
    ['CSV rows carry identity, collection, score and descriptors without inventing values', csvLines[0].startsWith('rank,id,collection,smiles,score,tpsa_A2') && csvLines[1] === '1,BAS 1,Stock,CCO,0.9123,20.23,46.069,C2H6O,-0.001,1,1,0,3,12 mg,1 week' && csvLines[2].startsWith('2,"\'=HYPERLINK(""x"")",Real RPX,bad,,,,')],
    ['CSV text cells cannot become spreadsheet formulas, numbers stay numeric', csvCell('+SUM(A1)') === "'+SUM(A1)" && csvCell(-1.5) === '-1.5' && resultRowIdentity({ chemblId: 'CHEMBL25' }).collection === 'open'],
    ['CSV export covers the shown rows only, after SMARTS and local result filters/sort', simulation.includes('const indices = displayedIndices.filter((index) => Boolean(topMolecules[index]));') && simulation.includes('resolveDisplayedResultView({') && simulation.includes('if (!rows.length || resultsExporting || resultViewSyncing) return;') && simulation.includes('buildResultsCsv(rows, descriptors')],
    ['every successful search path is remembered, and only after success', (simulation.match(/setLastSearchQuery\(rawQuery\);\n        rememberSearch\(source, mode, queries\);/g) || []).length === 4],
    ['saving history never blocks the search and unavailable history hides itself', libraryHistory.includes('Fire-and-forget') && libraryHistory.includes("state.status === 'unavailable'")],
    ['restoring a saved search fills the form without running it', simulation.includes('const restoreSavedSearch = (entry) =>') && !/const restoreSavedSearch[\s\S]{0,1500}handleSearch\(/.test(simulation)],
    ['the History tab lists saved compound searches and opens them in Home', controlPanel.includes('<SearchHistory\n        variant="page"') && /queueSavedSearchRestore\(entry\);\s*navigate\("\/dashboard\/simulation"\)/.test(controlPanel)],
    ['Home applies a History pick once, only when it is the visible page', /if \(!active\) return;\s*const queued = takeQueuedSavedSearch\(\);\s*if \(queued\) restoreSavedSearch\(queued\);\s*\}, \[active\]\);/.test(simulation) && queuedFirstTake?.queries?.[0] === 'CCO' && queuedSecondTake === null],
    ['the History section stays visible when empty or unavailable', libraryHistory.includes("if (!isPage && empty) return null;") && libraryHistory.includes('Retry loading')],
    ['saved searches keep a failed delete retry on that row', libraryHistory.includes('deleteError === item.searchId') && libraryHistory.includes('onClick={() => remove(item.searchId)}>Retry delete')],
    ['the query shortcut respects search availability and preserves multiline input', simulation.includes("event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing") && simulation.includes('if (!event.repeat) onSearch()') && simulation.includes('if (active && !searchDisabled) handleSearch()') && simulation.includes('disabled={searchDisabled}')],
  );
}

checks.push(['Draw preserves the iframe after switching to text', simulation.includes('{editorVisited && (') && simulation.includes('hidden={queryType === "text"}')]);

{
  // Gateway retry: only nginx's non-JSON 5xx during a restart is retried. A JSON
  // 5xx is the API's own answer (e.g. a stock similarity time budget) and must
  // reach the user once, not after three ~30 s repeats behind "Searching".
  const reply = (status, type) => ({ status, ok: status < 400, headers: { get: (name) => (name.toLowerCase() === 'content-type' ? type : null) } });
  checks.push(
    ['gateway HTML 502/503/504 is retryable', [502, 503, 504].every((status) => isGatewayRetryable(reply(status, 'text/html')))],
    ['API JSON 5xx is never retried', [502, 503, 504].every((status) => !isGatewayRetryable(reply(status, 'application/json; charset=utf-8')))],
    ['other statuses are never retried', [200, 400, 401, 403, 500].every((status) => !isGatewayRetryable(reply(status, 'text/html')))],
  );
  let calls = 0;
  const jsonFailure = await fetchWithGatewayRetry('/x', {}, { baseDelayMs: 0, fetchImpl: async () => { calls += 1; return reply(502, 'application/json'); } });
  checks.push(['JSON 502 returns after one request', calls === 1 && jsonFailure.status === 502]);
  calls = 0;
  const recovered = await fetchWithGatewayRetry('/x', {}, { baseDelayMs: 0, fetchImpl: async () => { calls += 1; return calls < 3 ? reply(502, 'text/html') : reply(200, 'application/json'); } });
  checks.push(['gateway 502 during restart retries until the API answers', calls === 3 && recovered.status === 200]);
  calls = 0;
  const exhausted = await fetchWithGatewayRetry('/x', {}, { baseDelayMs: 0, fetchImpl: async () => { calls += 1; return reply(504, 'text/html'); } });
  checks.push(['gateway retries stop at three attempts', calls === 3 && exhausted.status === 504]);
  checks.push(['Simulation uses the shared gateway retry helper', simulation.includes('from "@/utils/gatewayRetry"') && !simulation.includes('async function fetchWithGatewayRetry')]);
}

// ── Progressive row rendering for large owned result lists ───────────────────
{
  const {
    OWNED_RENDER_INITIAL_BATCH,
    OWNED_RENDER_STEP,
    initialRenderedCount,
    nextRenderedCount,
    clampRenderedCount,
    shouldRevealMoreOnScroll,
    isAppendedResultList,
    resolveDisplayedResultView,
  } = await import(
    pathToFileURL(path.join(root, 'client/src/pages/dashboard/simulation/progressiveRows.js')).href
  );
  const makeRows = (start, count) => Array.from({ length: count }, (_, i) => ({
    isStockRow: true,
    stockRowId: start + i,
    ASINEX_ID: `ASN ${start + i}`,
    SMILES_STRING: 'CCO',
  }));
  const identityBody = simulation.split('const moleculeSelectionId = (molecule, index) => ')[1].split(';')[0];
  const rowId = new Function('molecule', 'index', `return ${identityBody}`);

  // Small lists render every row with no progressive truncation or extra controls.
  checks.push(
    ['small owned lists render all rows immediately without extra batching', initialRenderedCount(10) === 10 && initialRenderedCount(OWNED_RENDER_INITIAL_BATCH) === OWNED_RENDER_INITIAL_BATCH && initialRenderedCount(0) === 0],
    ['large owned lists start with the initial batch and advance cleanly in steps', initialRenderedCount(250) === OWNED_RENDER_INITIAL_BATCH && nextRenderedCount(OWNED_RENDER_INITIAL_BATCH, 250) === OWNED_RENDER_INITIAL_BATCH + OWNED_RENDER_STEP && nextRenderedCount(240, 250) === 250 && nextRenderedCount(250, 250) === 250],
    ['clamping shrinks for strict SMARTS filters and restores a batch when rows reappear', clampRenderedCount(150, 12) === 12 && clampRenderedCount(0, 120) === OWNED_RENDER_INITIAL_BATCH && clampRenderedCount(12, 120) === OWNED_RENDER_INITIAL_BATCH && clampRenderedCount(100, 120) === 100 && clampRenderedCount(50, 0) === 0],
    ['scroll reveal threshold triggers near the bottom of the scroll frame only', !shouldRevealMoreOnScroll({ scrollTop: 0, clientHeight: 600, scrollHeight: 2000 }) && shouldRevealMoreOnScroll({ scrollTop: 1150, clientHeight: 600, scrollHeight: 2000 }) && !shouldRevealMoreOnScroll({ scrollTop: 0, clientHeight: 600, scrollHeight: 500 })],
  );

  // Append vs fresh-list detection preserves scroll/batch progress across Load more
  // and resets cleanly on a brand-new search or replaced list.
  const page1 = makeRows(1, 50);
  const page1And2 = [...page1, ...makeRows(51, 50)];
  const freshSearch = makeRows(500, 100);
  checks.push(
    ['appended pagination pages are recognized as continuations', isAppendedResultList(page1, page1And2, rowId)],
    ['fresh search results reset progressive rendering instead of preserving prior depth', !isAppendedResultList(page1, freshSearch, rowId) && !isAppendedResultList([], page1, rowId) && !isAppendedResultList(page1And2, page1, rowId)],
  );

  // Load more must never briefly expose unfiltered/unsorted parent counts or CSV
  // while ResultTables reconciles the appended snapshot.
  const base1 = page1.map((_, i) => i);
  const base2 = page1And2.map((_, i) => i);
  const filteredPage1 = [4, 1, 9];
  const prevView = {
    rows: page1,
    baseIndices: base1,
    searchSource: 'stock',
    indices: filteredPage1,
    hasActiveFilter: true,
    hasActiveSort: true,
    descriptorsLoading: false,
  };
  const duringAppend = resolveDisplayedResultView({
    resultViewState: prevView,
    topMolecules: page1And2,
    visibleSmartsIndices: base2,
    visibleSmartsIndexSet: new Set(base2),
    searchSource: 'stock',
    moleculeSelectionId: rowId,
  });
  const afterAppendSync = resolveDisplayedResultView({
    resultViewState: { ...prevView, rows: page1And2, baseIndices: base2, indices: [4, 1, 9, 55, 62] },
    topMolecules: page1And2,
    visibleSmartsIndices: base2,
    visibleSmartsIndexSet: new Set(base2),
    searchSource: 'stock',
    moleculeSelectionId: rowId,
  });
  checks.push(
    ['Load more never falls back to unfiltered/unsorted parent indices before ResultTables syncs',
      duringAppend.syncing === true
      && duringAppend.hasActiveFilter === true
      && duringAppend.hasActiveSort === true
      && duringAppend.indices.join(',') === '4,1,9'],
    ['parent view clears syncing once ResultTables commits the appended filtered/sorted snapshot',
      afterAppendSync.syncing === false && afterAppendSync.indices.join(',') === '4,1,9,55,62'],
  );

  // Structural/contract invariants: small lists show no footer, auto-reveal pauses when hidden,
  // keyboard button exists, and select-all / CSV / SMARTS still operate on full visibleSmartsIndices.
  checks.push(
    ['owned results slice only the rendered window while keeping full list for select-all and CSV', simulation.includes('visibleSmartsIndices.slice(0, effectiveRenderedOwnedCount).map') && simulation.includes('const indices = displayedIndices.filter((index) => Boolean(topMolecules[index]));') && simulation.includes('selectVisibleSmartsRows(\n      topMolecules, visibleSmartsIndices, previous, moleculeSelectionId, isChecked,')],
    ['progressive footer hides completely when all rows are already rendered', simulation.includes('const remaining = Math.max(0, totalCount - renderedCount);\n  if (remaining === 0) return null;') && simulation.includes('Show {nextStep} more rows')],
    ['auto-reveal scroll and observer stay inert when Home is hidden', simulation.includes('if (!active || !hasMoreToRender) return undefined;') && simulation.includes('if (!active || !hasMoreToRender) return;')],
    ['select-all state is memoized and reused once per table render', simulation.includes('const selectAllState = useMemo(() => {') && simulation.includes('const selectAllState = getSelectAllState();')],
  );
}

const failures = checks.filter(([, passed]) => !passed).map(([label]) => label);
if (failures.length) {
  console.error('Simulation search lifecycle regression check failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`✓ Simulation search lifecycle check passed (${checks.length} invariants)`);
