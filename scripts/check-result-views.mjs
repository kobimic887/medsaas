// Focused verification for Pyxis Home interactive result views:
// 1. Sortable results, configurable columns (with owned Formula/MW/SMILES guard),
//    and numeric/collection filters with honest missing-value handling.
// 2. Interactive dataset charts (histograms, scatter plots) and comparison views
//    (filtered vs all, selected vs unselected, by collection, pinned baseline).
// 3. Printable/exportable annotated reports (HTML + embedded SVG, Markdown, JSON)
//    with provenance, researcher notes, comparison deltas, and strict XSS escaping.
//
// Run: bun scripts/check-result-views.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const simDir = path.join(root, 'client/src/pages/dashboard/simulation');
const clientRequire = createRequire(path.join(root, 'client/package.json'));
const { selectedList, smilesFile } = await import(pathToFileURL(path.join(simDir, 'resultLists.js')).href);
const listRows = [{ stockCode: 'A 1', isStockRow: true, SMILES_STRING: 'C[C@H](O)F' }, { chemblId: 'X' }, {}, { macrocycleCode: 'A 1', SMILES_STRING: 'CC' }];
const listArgs = [listRows, new Set([3, 0, 2]), (_, index) => index];
assert.deepEqual(selectedList(...listArgs, 'codes'), { text: 'A 1\nA 1', count: 2, skipped: 1 });
assert.deepEqual(selectedList(...listArgs, 'SMILES'), { text: 'C[C@H](O)F\nCC', count: 2, skipped: 1 });

assert.deepEqual(smilesFile(listRows, [3, 1, 0]), { text: 'CC\tA 1\nC[C@H](O)F\tA 1\n', skipped: 1 });
assert.deepEqual(smilesFile([{ smiles: 'CC extra' }, { smiles: 'N' }], [0, 1]), { text: 'N\n', skipped: 1 });
assert.deepEqual(smilesFile(listRows, [2]), { text: '', skipped: 1 });

// RDKit is fetched with a running search only; loading it on Home mount would add ~2 MB to login.
const homeSource = readFileSync(path.join(root, 'client/src/pages/dashboard/simulation.jsx'), 'utf8');
assert.deepEqual(homeSource.match(/^.*loadRDKit.*$/gm), ['    if (searchLoading) void window.loadRDKit?.().catch(() => {});']);

const React = clientRequire('react');

const {
  OWNED_FORBIDDEN_COLUMN_IDS,
  TABLE_FAMILIES,
  columnPresetsForFamily,
  columnsForFamily,
  defaultColumnLayout,
  moveColumnInLayout,
  numericFieldsForFamily,
  readColumnLayout,
  resolveVisibleColumns,
  tableFamilyForSource,
  toggleColumnVisibility,
  writeColumnLayout,
} = await import(pathToFileURL(path.join(simDir, 'resultTableColumns.js')).href);

const {
  COHORT_PALETTE,
  baselineOwnerKey,
  buildChartItems,
  buildComparisonSummary,
  buildComparisonViewModel,
  buildMultiCohortHistogram,
  buildScatterDataset,
  computeMetricStats,
  createBaselineSnapshot,
  extractRowMinPackPrice,
  extractRowSnapshotMg,
  codesNotLoaded,
  filterAndSortIndices,
  parseLeadTimeDays,
  readPinnedBaseline,
  resolveChartFieldIds,
  writePinnedBaseline,
} = await import(pathToFileURL(path.join(simDir, 'resultAnalytics.js')).href);

const {
  resolveDisplayedResultView,
} = await import(pathToFileURL(path.join(simDir, 'progressiveRows.js')).href);

const {
  useResultDescriptors,
} = await import(pathToFileURL(path.join(simDir, 'useResultDescriptors.js')).href);

const {
  loadCompoundDescriptors,
  peekCompoundDescriptors,
} = await import(pathToFileURL(path.join(root, 'client/src/utils/compoundDescriptors.js')).href);

const {
  buildReportHistogramSvg,
  buildReportModel,
  buildReportScatterSvg,
  escapeHtml,
  renderReportHtml,
  renderReportJson,
  renderReportMarkdown,
} = await import(pathToFileURL(path.join(simDir, 'resultReport.js')).href);

const {
  RESULT_BASELINE_STORAGE_KEY,
  clearResultViewStorage,
} = await import(pathToFileURL(path.join(root, 'client/src/utils/resultViewStorage.js')).href);

const { installStorageNamespace } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/storageNamespace.js')).href
);

const { buildResultsCsv } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/resultsExport.js')).href
);

const { selectVisibleSmartsRows, smartsVisibleIndices } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/multiSmarts.js')).href
);

const { buildSetDraft, matchSavedRows, nextReopenStep, setPayload } = await import(
  pathToFileURL(path.join(root, 'client/src/utils/savedSets.js')).href
);

const { normalizeSetPayload } = await import(
  pathToFileURL(path.join(root, 'server/utils/workspace.js')).href
);

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  PASS ${name}`);
    passed += 1;
  } catch (error) {
    console.error(`  FAIL ${name}: ${error.message}`);
    failed += 1;
  }
}
async function testAsync(name, fn) {
  try {
    await fn();
    console.log(`  PASS ${name}`);
    passed += 1;
  } catch (error) {
    console.error(`  FAIL ${name}: ${error.message}`);
    failed += 1;
  }
}

// Frozen prototype-only Storage stub (matches staging Storage namespace rules:
// only getItem/setItem/removeItem are allowed, never property writes).
class StrictStorage {
  #map = new Map();
  getItem(k) { return this.#map.has(k) ? this.#map.get(k) : null; }
  setItem(k, v) { this.#map.set(String(k), String(v)); }
  removeItem(k) { this.#map.delete(String(k)); }
}

console.log('Pyxis Home interactive result views verification:\n');

// ── 1. Column registry & owned-table Formula/MW/SMILES invariant ─────────────
test('owned tables strictly omit Formula, MW, and SMILES across defaults, presets, and corrupted storage', () => {
  assert.equal(tableFamilyForSource('stock'), TABLE_FAMILIES.OWNED);
  assert.equal(tableFamilyForSource('both'), TABLE_FAMILIES.OWNED);
  assert.equal(tableFamilyForSource('multi:stock,real'), TABLE_FAMILIES.OWNED);
  assert.equal(tableFamilyForSource('open'), TABLE_FAMILIES.OPEN);
  assert.equal(tableFamilyForSource('asinex'), TABLE_FAMILIES.CATALOG);

  const ownedCols = columnsForFamily(TABLE_FAMILIES.OWNED);
  for (const forbidden of OWNED_FORBIDDEN_COLUMN_IDS) {
    assert.ok(!ownedCols.some((c) => c.id === forbidden), `owned columns must exclude ${forbidden}`);
  }
  for (const preset of columnPresetsForFamily(TABLE_FAMILIES.OWNED)) {
    for (const forbidden of OWNED_FORBIDDEN_COLUMN_IDS) {
      assert.ok(!preset.visible.includes(forbidden), `preset ${preset.id} must exclude ${forbidden}`);
    }
  }

  const storage = Object.freeze(new StrictStorage());
  storage.setItem(
    'pyxis.home.resultColumns.v1.owned',
    JSON.stringify({ order: ['formula', 'mw', 'smiles', 'tpsa', 'id'], visible: ['formula', 'mw', 'smiles', 'tpsa'] }),
  );
  const loaded = readColumnLayout(TABLE_FAMILIES.OWNED, { searchType: 'similarity' }, storage);
  const resolved = resolveVisibleColumns(TABLE_FAMILIES.OWNED, loaded, { searchType: 'similarity' });
  const ids = resolved.map((c) => c.id);
  assert.ok(!ids.includes('formula') && !ids.includes('mw') && !ids.includes('smiles'));
  assert.ok(ids.includes('id'), 'locked id column must stay visible');
  assert.ok(ids.includes('tpsa'));
});

test('column toggling, reordering, and strict storage persistence work cleanly', () => {
  const storage = Object.freeze(new StrictStorage());
  const base = defaultColumnLayout(TABLE_FAMILIES.OWNED, { searchType: 'similarity' });
  // Locked column cannot be disabled.
  const afterLockedToggle = toggleColumnVisibility(TABLE_FAMILIES.OWNED, base, 'id');
  assert.ok(afterLockedToggle.visible.includes('id'));
  // Optional RDKit column can be enabled and reordered.
  const withClogp = toggleColumnVisibility(TABLE_FAMILIES.OWNED, base, 'clogp');
  assert.ok(withClogp.visible.includes('clogp'));
  const moved = moveColumnInLayout(TABLE_FAMILIES.OWNED, withClogp, 'clogp', -1);
  assert.equal(moved.order.indexOf('clogp'), withClogp.order.indexOf('clogp') - 1);
  writeColumnLayout(TABLE_FAMILIES.OWNED, moved, { searchType: 'similarity' }, storage);
  const roundTripped = readColumnLayout(TABLE_FAMILIES.OWNED, { searchType: 'similarity' }, storage);
  assert.deepEqual(roundTripped, moved);
  // Open tables still allow SMILES, MW, and Formula.
  const openIds = columnsForFamily(TABLE_FAMILIES.OPEN).map((c) => c.id);
  assert.ok(openIds.includes('smiles') && openIds.includes('mw') && openIds.includes('formula'));
});

// ── 2. Parsing, sorting, numeric filters & collection filters ────────────────
const sampleMolecules = [
  {
    isStockRow: true, stockRowId: 101, stockCode: 'BAS 10', ASINEX_ID: 'BAS 10',
    SMILES_STRING: 'CCO', SIMILARITY: 0.92, STOCK_MG: 15.5, snapshotLeadTime: '2 weeks',
    shopOffer: { source: 'stock', rowId: 101, token: 't1', packs: [{ mg: 1, unitAmountCents: 13200, eurCents: 11600 }, { mg: 5, unitAmountCents: 18400, eurCents: 16200 }] },
  },
  {
    isStockRow: true, stockRowId: 102, stockCode: 'BAS 2', ASINEX_ID: 'BAS 2',
    SMILES_STRING: 'c1ccccc1O', SIMILARITY: 0.85, STOCK_MG: 4.2, snapshotLeadTime: '7-14 days',
    shopOffer: { source: 'stock', rowId: 102, token: 't2', packs: [{ mg: 1, unitAmountCents: 19400, eurCents: 17100 }] },
  },
  {
    isMacrocycleRow: true, macrocycleSource: 'real', macrocycleRowId: 201, macrocycleCode: 'RPX 005', ASINEX_ID: 'RPX 005',
    SMILES_STRING: 'O=C1NC2C(NCCC2)CC1', SIMILARITY: 0.85, snapshotMg: '12.5', snapshotLeadTime: '1 month',
    shopOffer: { source: 'real', rowId: 201, token: 't3', packs: [{ mg: 1, unitAmountCents: 36033, eurCents: 31700 }] },
  },
  {
    isMacrocycleRow: true, macrocycleSource: 'virtual', macrocycleRowId: 301, macrocycleCode: 'VPX 001', ASINEX_ID: 'VPX 001',
    SMILES_STRING: 'BROKEN_SMILES', SIMILARITY: null, snapshotMg: '', snapshotLeadTime: 'TBD',
    shopOffer: null,
  },
  {
    isMacrocycleRow: true, macrocycleSource: 'smallvirtual', macrocycleRowId: 401, macrocycleCode: '1-401', ASINEX_ID: '1-401',
    SMILES_STRING: 'CC(=O)O', SIMILARITY: 0.71, snapshotMg: '8', snapshotLeadTime: '10 days',
    shopOffer: { source: 'smallvirtual', rowId: 401, token: 't4', packs: [{ mg: 1, unitAmountCents: 45468, eurCents: 40000 }] },
  },
];

const sampleDescriptors = new Map([
  ['CCO', { formula: 'C2H6O', mw: 46.07, tpsa: 20.23, clogp: -0.001, hbd: 1, hba: 1, rotatableBonds: 0, heavyAtoms: 3 }],
  ['c1ccccc1O', { formula: 'C6H6O', mw: 94.11, tpsa: 20.23, clogp: 1.39, hbd: 1, hba: 1, rotatableBonds: 0, heavyAtoms: 7 }],
  ['O=C1NC2C(NCCC2)CC1', { formula: 'C8H14N2O', mw: 154.21, tpsa: 41.13, clogp: -0.45, hbd: 2, hba: 2, rotatableBonds: 0, heavyAtoms: 11 }],
  // BROKEN_SMILES intentionally absent (unparseable — must stay null, never 0)
  ['CC(=O)O', { formula: 'C2H4O2', mw: 60.05, tpsa: 37.3, clogp: -0.17, hbd: 1, hba: 2, rotatableBonds: 0, heavyAtoms: 4 }],
]);

const moleculeSelectionId = (mol, idx) => (
  mol.isMacrocycleRow ? `${mol.macrocycleSource}-${mol.macrocycleRowId}`
    : mol.isStockRow ? `stock-${mol.stockRowId}`
      : `${mol.ASINEX_ID || idx}`
);

test('lead-time, pack-price, and snapshot-mg extractors never guess unparseable values', () => {
  assert.equal(parseLeadTimeDays('14 days'), 14);
  assert.equal(parseLeadTimeDays('2 weeks'), 14);
  assert.equal(parseLeadTimeDays('7-14 days'), 7);
  assert.equal(parseLeadTimeDays('1 month'), 30);
  assert.equal(parseLeadTimeDays('TBD'), null);
  assert.equal(parseLeadTimeDays(''), null);
  assert.equal(parseLeadTimeDays('—'), null);
  assert.equal(extractRowMinPackPrice(sampleMolecules[0], 'usd'), 132);
  assert.equal(extractRowMinPackPrice(sampleMolecules[0], 'eur'), 116);
  assert.equal(extractRowMinPackPrice(sampleMolecules[3], 'usd'), null);
  assert.equal(extractRowSnapshotMg(sampleMolecules[0]), 15.5);
  assert.equal(extractRowSnapshotMg(sampleMolecules[2]), 12.5);
  assert.equal(extractRowSnapshotMg(sampleMolecules[3]), null);
});

test('sorting places missing/unparseable values last in both asc and desc and breaks ties by original index', () => {
  const baseIndices = [0, 1, 2, 3, 4];
  const ascTpsa = filterAndSortIndices(sampleMolecules, baseIndices, {
    descriptorsBySmiles: sampleDescriptors,
    sort: { field: 'tpsa', direction: 'asc' },
  });
  // Row 0 & 1 tie at 20.23 -> preserve original order (0 before 1); row 4 (37.3); row 2 (41.13); row 3 (missing) LAST.
  assert.deepEqual(ascTpsa.indices, [0, 1, 4, 2, 3]);

  const descTpsa = filterAndSortIndices(sampleMolecules, baseIndices, {
    descriptorsBySmiles: sampleDescriptors,
    sort: { field: 'tpsa', direction: 'desc' },
  });
  // Descending: row 2 (41.13), row 4 (37.3), tie 0 then 1 (20.23), row 3 (missing) STILL LAST.
  assert.deepEqual(descTpsa.indices, [2, 4, 0, 1, 3]);

  const codeRows = [{ isStockRow: true, stockCode: 'BAS 10' }, { macrocycleCode: 'VPX 55' }, { isStockRow: true, stockCode: 'BAS 10' }];
  assert.deepEqual(filterAndSortIndices(codeRows, [2, 1, 0], { codeFilter: 'bas10' }).indices, [2, 0]);
  assert.deepEqual(filterAndSortIndices(codeRows, [1, 0], { codeFilter: 'vpx 5' }).indices, [1]);
  assert.equal(filterAndSortIndices(codeRows, [1], { codeFilter: '   ' }).hasActiveFilter, false);
  assert.deepEqual(filterAndSortIndices(codeRows, [2, 1, 0], { codeFilter: 'bas10, vpx5' }).indices, [2, 0]);
  assert.deepEqual(filterAndSortIndices(codeRows, [1, 2], { codeFilter: 'BAS 10, VPX55' }).indices, [1, 2]);
  assert.deepEqual(codesNotLoaded('BAS 10, Nope 1, nope1, VPX55,', codeRows), ['Nope 1']);
  assert.deepEqual(codesNotLoaded('Nope 1', codeRows), []);
  // Natural string collation: BAS 2 sorts before BAS 10.
  const ascCode = filterAndSortIndices(sampleMolecules, [0, 1], {
    sort: { field: 'code', direction: 'asc' },
  });
  assert.deepEqual(ascCode.indices, [1, 0]);

  // Negative cLogP sorts accurately with missing last.
  const ascClogp = filterAndSortIndices(sampleMolecules, baseIndices, {
    descriptorsBySmiles: sampleDescriptors,
    sort: { field: 'clogp', direction: 'asc' },
  });
  assert.deepEqual(ascClogp.indices, [2, 4, 0, 1, 3]);
});

test('numeric filters handle ranges, negative bounds, invalid min>max, missing counts, and SMARTS subset preservation', () => {
  const baseIndices = [0, 1, 2, 3, 4];
  // Negative cLogP range excludes missing row 3 and reports missing count accurately.
  const filtered = filterAndSortIndices(sampleMolecules, baseIndices, {
    descriptorsBySmiles: sampleDescriptors,
    numericFilters: { clogp: { min: '-0.5', max: '0', includeMissing: false } },
  });
  assert.deepEqual(filtered.indices, [0, 2, 4]);
  assert.equal(filtered.excludedMissingByField.clogp, 1);

  // includeMissing keeps unparseable row 3 transparently.
  const withMissing = filterAndSortIndices(sampleMolecules, baseIndices, {
    descriptorsBySmiles: sampleDescriptors,
    numericFilters: { clogp: { min: '-0.5', max: '0', includeMissing: true } },
  });
  assert.deepEqual(withMissing.indices, [0, 2, 3, 4]);
  assert.equal(withMissing.excludedMissingByField.clogp || 0, 0);

  // Invalid min > max surfaces an error and does not wipe the table.
  const invalid = filterAndSortIndices(sampleMolecules, baseIndices, {
    descriptorsBySmiles: sampleDescriptors,
    numericFilters: { tpsa: { min: '100', max: '20', includeMissing: false } },
  });
  assert.ok(invalid.filterErrors.tpsa.includes('Minimum cannot exceed maximum'));
  assert.deepEqual(invalid.indices, baseIndices);

  // Preserves original server indices when SMARTS already narrowed the base list.
  const smartsSubset = [1, 2, 4];
  const colFiltered = filterAndSortIndices(sampleMolecules, smartsSubset, {
    descriptorsBySmiles: sampleDescriptors,
    collectionFilter: new Set(['real', 'smallvirtual']),
    sort: { field: 'tpsa', direction: 'asc' },
  });
  assert.deepEqual(colFiltered.indices, [4, 2]);
  assert.equal(colFiltered.availableCollections.length, 3);
});

// ── 3. Interactive dataset charts & comparison engine ────────────────────────
test('descriptive stats, multi-cohort histograms, scatter plots, and comparison deltas handle edge cases cleanly', () => {
  const emptyStats = computeMetricStats([null, undefined, Number.NaN]);
  assert.equal(emptyStats.count, 0);
  assert.equal(emptyStats.missing, 3);
  assert.equal(emptyStats.median, null);

  const stats = computeMetricStats([-1.5, 0, 2.5, null, 4]);
  assert.equal(stats.count, 4);
  assert.equal(stats.missing, 1);
  assert.equal(stats.min, -1.5);
  assert.equal(stats.max, 4);
  assert.equal(stats.mean, 1.25);
  assert.equal(stats.median, 1.25);

  const ownedFields = numericFieldsForFamily(TABLE_FAMILIES.OWNED, { searchType: 'similarity' });
  const selected = new Set(['stock-101', 'real-201']);
  const allItems = buildChartItems(sampleMolecules, [0, 1, 2, 3, 4], {
    fields: ownedFields,
    descriptorsBySmiles: sampleDescriptors,
    selectedMolecules: selected,
    moleculeSelectionId,
    currency: 'usd',
    searchType: 'similarity',
  });
  const selectedItems = allItems.filter((item) => item.selected);
  const unselectedItems = allItems.filter((item) => !item.selected);

  const cohorts = [
    { key: 'selected', label: 'Selected', color: COHORT_PALETTE[0], items: selectedItems },
    { key: 'unselected', label: 'Unselected', color: COHORT_PALETTE[1], items: unselectedItems },
  ];

  // Multi-cohort histogram bin counts sum to valid count per cohort, percentages sum to ~100%.
  const hist = buildMultiCohortHistogram(
    cohorts.map((c) => ({ ...c, values: c.items.map((i) => i.metrics.tpsa) })),
    { binCount: 6 },
  );
  assert.equal(hist.bins.length, 6);
  const selSum = hist.bins.reduce((s, b) => s + b.counts.selected, 0);
  const unselSum = hist.bins.reduce((s, b) => s + b.counts.unselected, 0);
  assert.equal(selSum, 2);
  assert.equal(unselSum, 2); // row 3 has null TPSA and is excluded from histogram bins
  const selPctSum = hist.bins.reduce((s, b) => s + b.pcts.selected, 0);
  assert.ok(Math.abs(selPctSum - 100) < 0.01);

  // Single-value histogram renders 1 clean bin.
  const singleHist = buildMultiCohortHistogram([{ key: 'a', label: 'A', color: '#0f766e', values: [42, 42, null] }]);
  assert.equal(singleHist.bins.length, 1);
  assert.equal(singleHist.bins[0].counts.a, 2);

  // Scatter dataset skips missing X/Y row (row 3) without plotting it at 0.
  const scatter = buildScatterDataset(cohorts, 'tpsa', 'clogp');
  assert.equal(scatter.points.length, 4);
  assert.equal(scatter.skippedMissing, 1);
  assert.ok(scatter.points.every((p) => p.code !== 'VPX 001'));

  // Comparison summary calculates exact deltas (Selected - Unselected).
  const comparison = buildComparisonSummary(cohorts, ownedFields);
  const simMetric = comparison.metrics.find((m) => m.fieldId === 'similarity');
  assert.equal(simMetric.byCohort[0].stats.count, 2);
  assert.equal(simMetric.byCohort[1].stats.count, 2);
  assert.ok(Math.abs(simMetric.meanDelta - (((0.92 + 0.85) / 2) - ((0.85 + 0.71) / 2))) < 1e-9);
});

test('pinned baseline snapshots persist safely via getItem/setItem/removeItem and support cross-search comparison', () => {
  const storage = Object.freeze(new StrictStorage());
  const ownedFields = numericFieldsForFamily(TABLE_FAMILIES.OWNED, { searchType: 'similarity' });
  const items = buildChartItems(sampleMolecules, [0, 1], {
    fields: ownedFields,
    descriptorsBySmiles: sampleDescriptors,
    selectedMolecules: new Set(),
    moleculeSelectionId,
  });
  const snap = createBaselineSnapshot({
    label: 'Baseline · Stock',
    provenance: '2 rows',
    items,
    searchSource: 'stock',
    searchType: 'similarity',
  });
  writePinnedBaseline(snap, storage);
  const loaded = readPinnedBaseline(storage);
  assert.equal(loaded.label, 'Baseline · Stock');
  assert.equal(loaded.count, 2);
  assert.equal(loaded.items[0].metrics.tpsa, 20.23);
  writePinnedBaseline(null, storage);
  assert.equal(readPinnedBaseline(storage), null);
});

// ── 4. Printable / exportable annotated reports & XSS safety ─────────────────
test('annotated report enforces owned Formula/MW/SMILES hiding, escapes hostile XSS, and preserves provenance + comparison', () => {
  const ownedFields = numericFieldsForFamily(TABLE_FAMILIES.OWNED, { searchType: 'similarity' });
  const hostileMolecules = [
    { ...sampleMolecules[0], stockCode: 'BAS <script>alert(1)</script> & "1"' },
    sampleMolecules[2],
    sampleMolecules[3],
  ];
  const selected = new Set(['stock-101']);
  const allItems = buildChartItems(hostileMolecules, [0, 1, 2], {
    fields: ownedFields,
    descriptorsBySmiles: sampleDescriptors,
    selectedMolecules: selected,
    moleculeSelectionId,
  });
  const cohorts = [
    { key: 'stock', label: 'Small molecules · Stock', color: COHORT_PALETTE[0], items: [allItems[0]] },
    { key: 'real', label: 'Macrocycles · Real RPX', color: COHORT_PALETTE[1], items: [allItems[1]] },
    { key: 'virtual', label: 'Macrocycles · Virtual VPX', color: COHORT_PALETTE[2], items: [allItems[2]] },
    { key: 'extra', label: 'Small molecules · Virtual', color: COHORT_PALETTE[3], items: [allItems[0]] },
  ];
  const comparison = buildComparisonSummary(cohorts, ownedFields);
  const histField = ownedFields.find((f) => f.id === 'tpsa');
  const clogpField = ownedFields.find((f) => f.id === 'clogp');
  const hist = buildMultiCohortHistogram(
    cohorts.map((c) => ({ ...c, values: c.items.map((i) => i.metrics.tpsa) })),
    { binCount: 6 },
  );
  const scatter = buildScatterDataset(cohorts, 'tpsa', 'clogp');

  const model = buildReportModel({
    title: 'Hit Series <script>alert("xss")</script>',
    project: 'Target "Alpha" & Beta',
    author: "Dr. O'Brien",
    notes: 'Line 1 <img src=x onerror=alert(1)>\nLine 2 | pipe test',
    topMolecules: hostileMolecules,
    filteredIndices: [0, 1, 2],
    visibleSmartsIndices: [0, 1, 2],
    selectedMolecules: selected,
    moleculeSelectionId,
    descriptorsBySmiles: sampleDescriptors,
    // Intentionally attempt to smuggle forbidden owned columns into the report.
    columnLayout: { order: ['rank', 'id', 'formula', 'mw', 'smiles', 'tpsa', 'similarity'], visible: ['rank', 'id', 'formula', 'mw', 'smiles', 'tpsa', 'similarity'] },
    tableFamily: TABLE_FAMILIES.OWNED,
    searchSource: 'multi:stock,real,virtual',
    searchType: 'similarity',
    activeNumericFilters: [{ fieldId: 'tpsa', min: null, max: 90, includeMissing: true }],
    sort: { field: 'tpsa', direction: 'asc' },
    currency: 'usd',
    rdkitVersion: '2026.9.3',
    provenanceExtras: { query: 'CCO', similarityThreshold: 0.7 },
    comparison,
    comparisonModeLabel: 'Compare collections',
    histogram: hist,
    histogramField: histField,
    scatter,
    scatterXField: histField,
    scatterYField: clogpField,
    rowLimit: 2,
    generatedAt: '2026-12-19T12:00:00.000Z',
  });

  // Owned report omits Formula/MW/SMILES columns.
  const reportColIds = model.columns.map((c) => c.id);
  assert.ok(!reportColIds.includes('formula') && !reportColIds.includes('mw') && !reportColIds.includes('smiles'));
  // Truncated print table still keeps all filtered rows in allRows.
  assert.equal(model.tableRows.length, 2);
  assert.equal(model.allRows.length, 3);
  assert.equal(model.truncatedTable, true);
  // Missing/unparseable row 2 stays blank, never "0".
  assert.equal(model.allRows[2].cells.tpsa, '');
  assert.equal(model.allRows[2].cells.similarity, '');

  // HTML export is standalone, print-ready, script-free, and strictly escaped.
  const html = renderReportHtml(model);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!/<script\b/i.test(html), 'HTML report must never contain executable <script> tags');
  assert.ok(!/<img\b/i.test(html), 'Hostile <img> inside notes must be escaped');
  assert.ok(html.includes(escapeHtml('Hit Series <script>alert("xss")</script>')));
  assert.ok(html.includes('@media print'));
  assert.ok(html.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(html.includes('Compare collections'));
  assert.ok(html.includes('RDKit 2026.9.3'));
  assert.ok(html.includes('TPSA ≤ 90 Å² (incl. missing)'));

  // Multi-cohort SVG legends wrap across rows cleanly.
  const histSvg = buildReportHistogramSvg(hist, histField, 'usd');
  const scatterSvg = buildReportScatterSvg(scatter, histField, clogpField, 'usd');
  assert.ok(histSvg.includes('translate(46, 26)'), '4-cohort histogram legend should wrap to row 2');
  assert.ok(scatterSvg.includes('<circle') && scatterSvg.includes('Macrocycles · Real RPX'));

  // Markdown export escapes pipes and retains all filtered rows (ignoring print rowLimit).
  const md = renderReportMarkdown(model);
  assert.ok(md.includes('# Hit Series <script>alert("xss")</script>'));
  assert.ok(md.includes('> Line 2 | pipe test'));
  assert.ok(md.includes('## Comparison (Compare collections)'));
  assert.ok(md.includes('## Filtered Results (3 compounds)'));
  assert.ok(md.includes('VPX 001'));

  // JSON export parses cleanly and carries complete schema, comparison, and all rows.
  const parsedJson = JSON.parse(renderReportJson(model));
  assert.equal(parsedJson.schema, 'pyxis.discovery.results-report.v1');
  assert.equal(parsedJson.totalFilteredRows, 3);
  assert.equal(parsedJson.rows.length, 3);
  assert.equal(parsedJson.comparison.cohorts.length, 4);
});

// ── 5. Storage privacy across sign-out, account switch, and /staging/ ────────
test('pinned baselines enforce owner isolation, clear on sign-out, and stay isolated under /staging/ Storage namespace', () => {
  const aliceKey = baselineOwnerKey({ username: 'alice', companyId: 'comp-a' });
  const bobKey = baselineOwnerKey({ username: 'bob', companyId: 'comp-a' });
  const otherCompanyKey = baselineOwnerKey({ username: 'alice', companyId: 'comp-b' });
  assert.notEqual(aliceKey, bobKey);
  assert.notEqual(aliceKey, otherCompanyKey);
  assert.equal(baselineOwnerKey(null), '');

  const storage = Object.freeze(new StrictStorage());
  const ownedFields = numericFieldsForFamily(TABLE_FAMILIES.OWNED, { searchType: 'similarity' });
  const items = buildChartItems(sampleMolecules, [0, 1], {
    fields: ownedFields,
    descriptorsBySmiles: sampleDescriptors,
    selectedMolecules: new Set(),
    moleculeSelectionId,
  });
  const aliceSnap = createBaselineSnapshot({
    label: 'Baseline · Alice',
    provenance: '2 rows · CCO',
    items,
    searchSource: 'stock',
    searchType: 'similarity',
    ownerKey: aliceKey,
  });
  writePinnedBaseline(aliceSnap, storage);

  // Same owner reads it back; signed-out caller gets null without corrupting storage.
  assert.equal(readPinnedBaseline(storage, aliceKey)?.label, 'Baseline · Alice');
  assert.equal(readPinnedBaseline(storage, ''), null);
  assert.ok(storage.getItem(RESULT_BASELINE_STORAGE_KEY), 'signed-out check does not read data');

  // Different user or different company cannot read Alice's baseline, and reading clears the mismatch.
  assert.equal(readPinnedBaseline(storage, bobKey), null);
  assert.equal(storage.getItem(RESULT_BASELINE_STORAGE_KEY), null);

  // Sign-out cleanup clears baseline via clearResultViewStorage.
  writePinnedBaseline(aliceSnap, storage);
  clearResultViewStorage(storage);
  assert.equal(storage.getItem(RESULT_BASELINE_STORAGE_KEY), null);

  // Staging Storage.prototype namespacing isolates both baselines and column layouts.
  class MockBrowserStorage {
    #values = new Map();
    get length() { return this.#values.size; }
    key(i) { return [...this.#values.keys()][i] ?? null; }
    getItem(k) { return this.#values.get(k) ?? null; }
    setItem(k, value) { this.#values.set(k, String(value)); }
    removeItem(k) { this.#values.delete(k); }
    clear() { this.#values.clear(); }
  }
  const rootSession = Object.freeze(new MockBrowserStorage());
  const rootLocal = Object.freeze(new MockBrowserStorage());
  const rawGet = MockBrowserStorage.prototype.getItem;

  // Root production stores a baseline and a column layout.
  writePinnedBaseline(aliceSnap, rootSession);
  const rootCols = toggleColumnVisibility(TABLE_FAMILIES.OWNED, defaultColumnLayout(TABLE_FAMILIES.OWNED), 'clogp');
  writeColumnLayout(TABLE_FAMILIES.OWNED, rootCols, { searchType: 'similarity' }, rootLocal);

  // Staging installs its prototype namespace on the shared origin.
  installStorageNamespace(MockBrowserStorage);
  assert.equal(readPinnedBaseline(rootSession, aliceKey), null, 'staging must not read root production baseline');
  assert.ok(!readColumnLayout(TABLE_FAMILIES.OWNED, { searchType: 'similarity' }, rootLocal).visible.includes('clogp'), 'staging must not read root column layout');

  // Staging writes its own baseline, then signs out — root production baseline survives intact.
  const stageSnap = createBaselineSnapshot({
    label: 'Baseline · Staging',
    items,
    searchSource: 'stock',
    searchType: 'similarity',
    ownerKey: aliceKey,
  });
  writePinnedBaseline(stageSnap, rootSession);
  assert.equal(readPinnedBaseline(rootSession, aliceKey)?.label, 'Baseline · Staging');
  assert.ok(rawGet.call(rootSession, `pxstg__${RESULT_BASELINE_STORAGE_KEY}`));
  clearResultViewStorage(rootSession);
  assert.equal(readPinnedBaseline(rootSession, aliceKey), null, 'staging sign-out clears staging baseline');
  assert.ok(rawGet.call(rootSession, RESULT_BASELINE_STORAGE_KEY)?.includes('Baseline · Alice'), 'staging sign-out preserves root baseline');

  // Verify every auth cleanup path and navbar logout clear viewer + result-view storage,
  // and report drafts are never persisted to browser storage.
  const viewerStorageSrc = readFileSync(path.join(root, 'client/src/utils/viewerStorage.js'), 'utf8');
  const authSrc = readFileSync(path.join(root, 'client/src/context/auth.jsx'), 'utf8');
  const constantsSrc = readFileSync(path.join(root, 'client/src/utils/constants.js'), 'utf8');
  const navbarSrc = readFileSync(path.join(root, 'client/src/widgets/layout/dashboard-navbar.jsx'), 'utf8');
  const appSrc = readFileSync(path.join(root, 'client/src/App.jsx'), 'utf8');
  const reportModalSrc = readFileSync(path.join(simDir, 'ResultReportModal.jsx'), 'utf8');
  assert.ok(
    viewerStorageSrc.includes('clearResultViewStorage();')
    || (constantsSrc.includes('clearResultViewStorage();') && constantsSrc.includes('clearSessionClientStorage')),
    'session auth cleanup must clear pinned baseline',
  );
  assert.ok(
    (authSrc.includes('clearViewerStorage();') || authSrc.includes('clearSessionClientStorage();'))
    && constantsSrc.includes('clearViewerStorage();'),
  );
  assert.ok(navbarSrc.includes('const { logout: clearAuthSession } = useAuth();') && navbarSrc.includes('clearAuthSession();'), 'DashboardNavbar logout must route through AuthContext.logout');
  assert.ok(appSrc.includes('function GuestOnly(') && !appSrc.includes('const isAuthenticated = hasValidToken()'), 'App /auth/* route must evaluate token state live so Sign Out does not redirect-loop');
  assert.ok(!/localStorage|sessionStorage/.test(reportModalSrc), 'report drafts must stay in memory only, never persisted to storage');
});

// ── 6. Integrated Home workflow (SMARTS + filter + sort + select + CSV + report + saved set) ──
test('combined Home workflow preserves SMARTS identities, filtered/sorted CSV, executed provenance, charts, and saved-set reopen', () => {
  const executedQuery = {
    source: 'multi:stock,real,virtual',
    mode: 'similarity',
    queries: ['CCO'],
    settings: { threshold: 0.7 },
  };
  // SMARTS filter keeps rows [0, 1, 2, 4] (row 3 is unparseable/unknown -> hidden by SMARTS).
  const smartsSnapshot = {
    rows: sampleMolecules,
    mode: 'any',
    patterns: [{ smarts: '[O]', label: 'Oxygen' }],
    annotations: [
      { state: 'match', patternIndices: [0] },
      { state: 'match', patternIndices: [0] },
      { state: 'match', patternIndices: [0] },
      { state: 'unknown', patternIndices: [] },
      { state: 'match', patternIndices: [0] },
    ],
  };
  const visibleSmarts = smartsVisibleIndices(sampleMolecules, smartsSnapshot);
  assert.deepEqual(visibleSmarts, [0, 1, 2, 4]);

  // Researcher previously checked row 2 (Real RPX, TPSA 41.13) before narrowing by TPSA <= 38.
  let selected = new Set([moleculeSelectionId(sampleMolecules[2], 2)]);

  // Numeric filter TPSA <= 38 + sort cLogP ascending narrows to [4 (cLogP -0.17), 0 (-0.001), 1 (1.39)].
  const ownedFields = numericFieldsForFamily(TABLE_FAMILIES.OWNED, { searchType: 'similarity' });
  const view = filterAndSortIndices(sampleMolecules, visibleSmarts, {
    descriptorsBySmiles: sampleDescriptors,
    numericFilters: { tpsa: { min: '', max: '38', includeMissing: false } },
    allowedFieldIds: new Set(ownedFields.map((f) => f.id)),
    sort: { field: 'clogp', direction: 'asc' },
    searchType: 'similarity',
    currency: 'usd',
    smartsSnapshot,
  });
  assert.deepEqual(view.indices, [4, 0, 1]);
  assert.equal(view.hasActiveFilter, true);
  assert.equal(view.hasActiveSort, true);

  // Filtered select-all checks [4, 0, 1] and preserves hidden selection row 2 ('real-201').
  selected = selectVisibleSmartsRows(sampleMolecules, view.indices, selected, moleculeSelectionId, true);
  assert.deepEqual([...selected].sort(), ['real-201', 'smallvirtual-401', 'stock-101', 'stock-102']);

  // Filtered/sorted CSV exports exact view.indices order with original server ranks (5, 1, 2).
  const csvRows = view.indices.map((idx) => sampleMolecules[idx]);
  const csvDescriptors = csvRows.map((mol) => sampleDescriptors.get(mol.SMILES_STRING) || null);
  const csv = buildResultsCsv(csvRows, csvDescriptors, {
    similarity: true,
    ranks: view.indices.map((idx) => sampleMolecules[idx]?.rank || idx + 1),
  });
  const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines.length, 4); // header + 3 filtered rows
  assert.ok(lines[1].startsWith('5,1-401,Small-molecule virtual,CC(=O)O,0.71,37.3,'));
  assert.ok(lines[2].startsWith('1,BAS 10,Stock,CCO,0.92,20.23,'));
  assert.ok(lines[3].startsWith('2,BAS 2,Stock,c1ccccc1O,0.85,20.23,'));

  // Annotated report uses executed query provenance ('CCO', 0.70), never unsent form edits.
  const filteredChartItems = buildChartItems(sampleMolecules, view.indices, {
    fields: ownedFields,
    descriptorsBySmiles: sampleDescriptors,
    selectedMolecules: selected,
    moleculeSelectionId,
    currency: 'usd',
    searchType: 'similarity',
    smartsSnapshot,
  });
  const allChartItems = buildChartItems(sampleMolecules, [0, 1, 2, 3, 4], {
    fields: ownedFields,
    descriptorsBySmiles: sampleDescriptors,
    selectedMolecules: selected,
    moleculeSelectionId,
    currency: 'usd',
    searchType: 'similarity',
    smartsSnapshot,
  });
  const compSummary = buildComparisonSummary([
    { key: 'filtered', label: 'Filtered', color: COHORT_PALETTE[0], items: filteredChartItems },
    { key: 'all', label: 'All loaded', color: COHORT_PALETTE[1], items: allChartItems },
  ], ownedFields);
  const report = buildReportModel({
    title: 'Combined Workflow Report',
    project: 'Macrocycle + Small Virtual Screen',
    notes: 'Filtered TPSA <= 38, sorted by cLogP asc.',
    topMolecules: sampleMolecules,
    filteredIndices: view.indices,
    visibleSmartsIndices: visibleSmarts,
    selectedMolecules: selected,
    moleculeSelectionId,
    descriptorsBySmiles: sampleDescriptors,
    tableFamily: TABLE_FAMILIES.OWNED,
    searchSource: executedQuery.source,
    searchType: executedQuery.mode,
    smartsSnapshot,
    activeNumericFilters: view.activeNumericFilters,
    sort: { field: 'clogp', direction: 'asc' },
    provenanceExtras: {
      query: executedQuery.queries.join('; '),
      queries: executedQuery.queries,
      similarityThreshold: executedQuery.settings.threshold,
    },
    comparison: compSummary,
    comparisonModeLabel: 'Filtered vs. All loaded',
    generatedAt: '2026-12-19T12:00:00.000Z',
  });
  assert.ok(report.provenance.some((entry) => entry.label === 'Query' && entry.value === 'CCO'));
  assert.ok(report.provenance.some((entry) => entry.label === 'Min. similarity threshold' && entry.value === '0.70'));
  assert.ok(report.provenance.some((entry) => entry.label === 'Sort order' && entry.value === 'cLogP (ascending)'));
  assert.deepEqual(report.allRows.map((row) => row.originalIndex), [4, 0, 1]);
  assert.ok(renderReportHtml(report).includes('Filtered vs. All loaded'));

  // Saved set captures original server identities + executed query, passes server validator,
  // and "Run and reopen" reselects all 4 saved compounds cleanly.
  const draft = buildSetDraft(executedQuery, sampleMolecules, (row, idx) => selected.has(moleculeSelectionId(row, idx)));
  const normalized = normalizeSetPayload(setPayload(draft, { name: 'Filtered + Hidden Set', note: 'From workflow' }));
  assert.equal(normalized.rows.length, 4);
  const matched = matchSavedRows({ id: 'set-1', ...normalized }, sampleMolecules);
  assert.deepEqual(matched.foundIndices, [0, 1, 2, 4]);
  assert.equal(matched.missing.length, 0);
  const reopenStep = nextReopenStep(
    { set: { id: 'set-1', ...normalized }, phase: 'running', requestId: 1, pageSize: 10, pages: 1 },
    { requestId: 1, pageSize: 10, availability: 'available', formMatches: true, searchLoading: false, topLoading: false, searchActive: true, searchError: '', rows: sampleMolecules, hasMore: false },
  );
  assert.equal(reopenStep.action, 'finish');
  assert.deepEqual(reopenStep.foundIndices, [0, 1, 2, 4]);
});

// ── 7. Architecture & simulation.jsx integration invariants ──────────────────
test('new/updated simulation modules avoid Material Tailwind, ApexCharts, raw Storage access, and eager chart code', () => {
  const files = [
    'ResultTables.jsx',
    'ResultToolbar.jsx',
    'ResultCells.jsx',
    'ResultCharts.jsx',
    'ResultReportModal.jsx',
    'resultTableColumns.js',
    'resultTableCore.js',
    'resultChartData.js',
    'resultAnalytics.js',
    'resultReport.js',
    'useResultDescriptors.js',
  ];
  for (const file of files) {
    const src = readFileSync(path.join(simDir, file), 'utf8');
    assert.ok(!src.includes('@material-tailwind/react'), `${file} must not import Material Tailwind`);
    assert.ok(!src.includes('apexcharts'), `${file} must not import apexcharts`);
    assert.ok(!/\b(?:localStorage|sessionStorage)\s*\[/.test(src), `${file} must use getItem/setItem/removeItem only`);
    assert.ok(!src.includes('dangerouslySetInnerHTML'), `${file} must not use dangerouslySetInnerHTML`);
  }
  const resultTablesSrc = readFileSync(path.join(simDir, 'ResultTables.jsx'), 'utf8');
  const resultCellsSrc = readFileSync(path.join(simDir, 'ResultCells.jsx'), 'utf8');
  const resultToolbarSrc = readFileSync(path.join(simDir, 'ResultToolbar.jsx'), 'utf8');
  const resultChartsSrc = readFileSync(path.join(simDir, 'ResultCharts.jsx'), 'utf8');
  const reportModalSrc = readFileSync(path.join(simDir, 'ResultReportModal.jsx'), 'utf8');
  const useDescriptorsSrc = readFileSync(path.join(simDir, 'useResultDescriptors.js'), 'utf8');
  const simulationSrc = readFileSync(path.join(root, 'client/src/pages/dashboard/simulation.jsx'), 'utf8');

  assert.ok(resultTablesSrc.includes("lazy(() => import('./ResultCharts'))"));
  assert.ok(resultTablesSrc.includes("lazy(() => import('./ResultReportModal'))"));
  assert.ok(resultTablesSrc.includes('export const OwnedResultRow = memo('));
  assert.ok(resultTablesSrc.includes('export function OwnedResults('));
  assert.ok(resultTablesSrc.includes('export function OpenResults('));
  assert.ok(resultTablesSrc.includes('export function CatalogResults('));
  assert.ok(resultTablesSrc.includes('export default function SimulationResultTables('));

  // Chart-only code stays deferred out of Table-only static imports.
  for (const [name, src] of [
    ['ResultTables.jsx', resultTablesSrc],
    ['ResultCells.jsx', resultCellsSrc],
    ['useResultDescriptors.js', useDescriptorsSrc],
  ]) {
    assert.ok(!/from\s+['"]\.\/resultAnalytics(?:\.js)?['"]/.test(src), `${name} must not statically import chart barrel resultAnalytics`);
    assert.ok(!/from\s+['"]\.\/resultChartData(?:\.js)?['"]/.test(src), `${name} must not statically import chart-only resultChartData`);
  }
  assert.ok(resultTablesSrc.includes("import('./resultChartData')"), 'Pin baseline loads chart helpers dynamically on demand');
  assert.ok(resultTablesSrc.includes('useIsomorphicLayoutEffect('), 'ResultTables synchronizes parent view before paint');

  // Visible RDKit retry UI and invalid-structure distinction exist in toolbar and report modal.
  assert.ok(resultToolbarSrc.includes('Retry descriptors') && resultToolbarSrc.includes('descriptorStatus?.canRetry'));
  assert.ok(resultToolbarSrc.includes('descriptorStatus?.invalidCount > 0'));
  assert.ok(reportModalSrc.includes('Retry descriptors') && reportModalSrc.includes('descriptorStatus?.canRetry'));

  // Verify simulation.jsx connects filtered/sorted indices, single CSV path, filtered select-all,
  // executed-query provenance, ownerKey, snapshot binding, Load-more sync guard, and avoids duplicate toolbar CSV button.
  assert.ok(simulationSrc.includes('onFilteredIndicesChange={handleFilteredIndicesChange}'));
  assert.ok(simulationSrc.includes('onSelectIndices={handleSelectIndices}'));
  assert.ok(simulationSrc.includes("onExportCsv={searchSource !== 'asinex' ? downloadResultsCsv : null}"));
  assert.ok(simulationSrc.includes('provenance={executedProvenance}'));
  assert.ok(simulationSrc.includes('ownerKey={resultViewOwnerKey}'));
  assert.ok(simulationSrc.includes('resultViewState.rows === topMolecules') && simulationSrc.includes('resultViewState.baseIndices === visibleSmartsIndices'));
  assert.ok(simulationSrc.includes('resolveDisplayedResultView({') && simulationSrc.includes('resultViewSyncing'));
  assert.ok(!simulationSrc.includes('searchQuery={searchCode}'), 'report provenance must come from executed query, never live form input');
  assert.ok(resultTablesSrc.includes('onExportFilteredCsv={onExportCsv ? null : handleExportFilteredCsv}'), 'toolbar avoids duplicate CSV action when parent supplies main Download CSV');
  assert.ok(resultToolbarSrc.includes("typeof onExportFilteredCsv === 'function'"));
  assert.ok(resultChartsSrc.includes('scatter.points.find((pt) => pt.id === inspectedPoint.id && pt.cohortKey === inspectedPoint.cohortKey)'), 'scatter inspector resolves live selection state');
});

// ── 8. Behavioral regressions: warm-cache descriptors, transient RDKit retry,
//        CSV cancellation safety, Load-more reconciliation & lazy chart helpers ──
function createHookHarness(hookFn, initialProps) {
  const Internals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  const hooks = [];
  let cursor = 0;
  let pendingEffects = [];
  let props = initialProps;
  let result = null;
  let scheduled = false;
  let running = false;
  let renderCount = 0;

  const depsEqual = (a, b) => {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
    return true;
  };

  function scheduleRender() {
    if (scheduled) return;
    scheduled = true;
    if (!running) {
      queueMicrotask(() => {
        if (scheduled) run();
      });
    }
  }

  const dispatcher = {
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = hooks[i];
      const setState = (update) => {
        const next = typeof update === 'function' ? update(slot.value) : update;
        if (!Object.is(next, slot.value)) {
          slot.value = next;
          scheduleRender();
        }
      };
      return [slot.value, setState];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { current: initial };
      return hooks[i];
    },
    useMemo(create, deps) {
      const i = cursor++;
      const slot = hooks[i];
      if (!slot || !depsEqual(slot.deps, deps)) {
        const value = create();
        hooks[i] = { value, deps };
        return value;
      }
      return slot.value;
    },
    useCallback(fn, deps) {
      return dispatcher.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const i = cursor++;
      const slot = hooks[i];
      if (!slot) {
        const created = { deps, cleanup: null };
        hooks[i] = created;
        pendingEffects.push({ slot: created, effect });
      } else if (!depsEqual(slot.deps, deps)) {
        pendingEffects.push({ slot, effect, previousCleanup: slot.cleanup });
        slot.cleanup = null;
        slot.deps = deps;
      }
    },
    useLayoutEffect(effect, deps) {
      return dispatcher.useEffect(effect, deps);
    },
  };

  const renderedFrames = [];

  function run() {
    if (running) return;
    running = true;
    let guard = 0;
    while (scheduled || renderCount === 0) {
      scheduled = false;
      cursor = 0;
      pendingEffects = [];
      const prevDispatcher = Internals.ReactCurrentDispatcher.current;
      Internals.ReactCurrentDispatcher.current = dispatcher;
      try {
        result = hookFn(props);
      } finally {
        Internals.ReactCurrentDispatcher.current = prevDispatcher;
      }
      renderCount += 1;
      renderedFrames.push({ render: renderCount, props, result });
      const effects = pendingEffects;
      pendingEffects = [];
      for (const entry of effects) {
        if (typeof entry.previousCleanup === 'function') entry.previousCleanup();
      }
      for (const entry of effects) {
        const cleanup = entry.effect();
        entry.slot.cleanup = typeof cleanup === 'function' ? cleanup : null;
      }
      guard += 1;
      if (guard > 250) throw new Error('Hook render loop guard tripped');
    }
    running = false;
  }

  run();
  return {
    get result() { return result; },
    get renderCount() { return renderCount; },
    get frames() { return renderedFrames; },
    setProps(next) {
      props = typeof next === 'function' ? next(props) : next;
      scheduled = true;
      if (!running) run();
    },
    unmount() {
      for (const slot of hooks) {
        if (slot && typeof slot.cleanup === 'function') {
          slot.cleanup();
          slot.cleanup = null;
        }
      }
    },
  };
}

const settleAsync = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms))
  .then(() => new Promise((resolve) => setTimeout(resolve, 0)));

function makeFixtureRdkit(rowsMap, costMs = 0) {
  return {
    get_mol(smiles) {
      if (costMs > 0) {
        const end = performance.now() + costMs;
        while (performance.now() < end) { /* simulate WASM work */ }
      }
      const values = rowsMap.get(smiles);
      if (!values) {
        return { is_valid: () => false, delete() {}, get_json: () => '', get_descriptors: () => '' };
      }
      return {
        is_valid: () => true,
        get_json: () => JSON.stringify({ defaults: { atom: { z: 6, impHs: 4, chg: 0 } }, molecules: [{ atoms: [{}] }] }),
        get_descriptors: () => JSON.stringify({
          amw: values.mw,
          tpsa: values.tpsa,
          CrippenClogP: values.clogp,
          NumHBD: values.hbd,
          NumHBA: values.hba,
          NumRotatableBonds: values.rot,
          NumHeavyAtoms: values.heavy,
        }),
        delete() {},
      };
    },
  };
}

await testAsync('useResultDescriptors immediately populates bySmiles when TPSA cells warmed the cache while disabled', async () => {
  const N = 120;
  const fixture = new Map();
  const rows = Array.from({ length: N }, (_, i) => {
    const smiles = `WARM_${i}`;
    fixture.set(smiles, {
      mw: 150 + i,
      tpsa: 20 + ((i * 37) % 120) * 1.5,
      clogp: -1 + ((i * 13) % 100) * 0.1,
      hbd: i % 5,
      hba: 2 + (i % 7),
      rot: i % 9,
      heavy: 10 + (i % 20),
    });
    return {
      isStockRow: true,
      stockRowId: 1000 + i,
      stockCode: `ASN ${String(i).padStart(4, '0')}`,
      SMILES_STRING: smiles,
      SIMILARITY: 0.9 - i * 0.001,
    };
  });
  const indices = rows.map((_, i) => i);
  const loader = async () => makeFixtureRdkit(fixture);

  const harness = createHookHarness(
    (p) => useResultDescriptors(p.rows, p.indices, p.enabled, { loadRdkit: loader }),
    { rows, indices, enabled: false },
  );
  try {
    assert.equal(harness.result.bySmiles.size, 0, 'disabled hook starts with empty map');

    // Simulate mounted TPSA cells warming all 120 rows into the shared descriptor cache.
    await Promise.all(rows.map((row) => loadCompoundDescriptors(row.SMILES_STRING, loader)));
    assert.equal(rows.filter((row) => peekCompoundDescriptors(row.SMILES_STRING)).length, N);

    // Enabling Charts / Report / descriptor filter / sort must immediately reflect all 120 descriptors.
    harness.setProps((p) => ({ ...p, enabled: true }));
    await settleAsync(40);
    assert.equal(harness.result.resolvedCount, N);
    assert.equal(harness.result.pendingCount, 0);
    assert.equal(harness.result.loading, false);
    assert.equal(harness.result.bySmiles.size, N, 'bySmiles must not stay stale when cache was already warm');

    // Downstream filter, sort, chart comparison, and report must all receive full data.
    const ownedFields = numericFieldsForFamily(TABLE_FAMILIES.OWNED, { searchType: 'similarity' });
    const filtered = filterAndSortIndices(rows, indices, {
      descriptorsBySmiles: harness.result.bySmiles,
      numericFilters: { tpsa: { min: '20', max: '120', includeMissing: false } },
      allowedFieldIds: new Set(ownedFields.map((f) => f.id)),
      sort: { field: 'tpsa', direction: 'asc' },
    });
    const expectedCount = rows.filter((r) => {
      const v = fixture.get(r.SMILES_STRING).tpsa;
      return v >= 20 && v <= 120;
    }).length;
    assert.equal(filtered.indices.length, expectedCount);
    assert.equal(filtered.excludedMissingByField.tpsa || 0, 0);

    const viewModel = buildComparisonViewModel({
      topMolecules: rows,
      filteredIndices: indices,
      numericFields: ownedFields,
      descriptorsBySmiles: harness.result.bySmiles,
      selectedMolecules: new Set(),
      moleculeSelectionId,
      searchSource: 'stock',
      searchType: 'similarity',
    });
    const tpsaSummary = viewModel.comparisonSummary.metrics.find((m) => m.fieldId === 'tpsa');
    assert.equal(tpsaSummary.byCohort[0].stats.count, N);

    const report = buildReportModel({
      topMolecules: rows,
      filteredIndices: indices,
      visibleSmartsIndices: indices,
      selectedMolecules: new Set(),
      descriptorsBySmiles: harness.result.bySmiles,
      tableFamily: TABLE_FAMILIES.OWNED,
      searchSource: 'stock',
      searchType: 'similarity',
      generatedAt: '2026-12-19T12:00:00.000Z',
    });
    assert.equal(report.summaryStats.find((s) => s.fieldId === 'tpsa')?.stats.count, N);

    // Toggling disabled -> enabled retains full warm-cache hydration cleanly.
    harness.setProps((p) => ({ ...p, enabled: false }));
    assert.equal(harness.result.bySmiles.size, 0);
    harness.setProps((p) => ({ ...p, enabled: true }));
    await settleAsync(40);
    assert.equal(harness.result.bySmiles.size, N);
  } finally {
    harness.unmount();
  }
});

await testAsync('transient RDKit failure exposes working retry without loops and distinguishes invalid structures', async () => {
  const fixture = new Map();
  const rows = Array.from({ length: 40 }, (_, i) => {
    const isInvalid = i < 3;
    const smiles = isInvalid ? `INVALID_STRUCT_${i}` : `TRANSIENT_VALID_${i}`;
    if (!isInvalid) {
      fixture.set(smiles, { mw: 200 + i, tpsa: 40 + i, clogp: 1.2, hbd: 1, hba: 3, rot: 2, heavy: 14 });
    }
    return { isStockRow: true, stockRowId: 2000 + i, stockCode: `TRY ${i}`, SMILES_STRING: smiles };
  });
  const indices = rows.map((_, i) => i);

  let attempts = 0;
  const flakyLoader = async () => {
    attempts += 1;
    if (attempts <= 2) throw new Error('Failed to fetch RDKit_minimal.wasm');
    return makeFixtureRdkit(fixture);
  };

  const harness = createHookHarness(
    (p) => useResultDescriptors(p.rows, p.indices, p.enabled, { loadRdkit: flakyLoader }),
    { rows, indices, enabled: true },
  );
  try {
    await settleAsync();
    assert.equal(attempts, 1, 'initial transient failure must not auto-retry in a loop');
    assert.equal(harness.result.loading, false);
    assert.equal(harness.result.resolvedCount, 0);
    assert.equal(harness.result.transientFailedCount, 40);
    assert.equal(harness.result.invalidCount, 0);
    assert.equal(harness.result.canRetry, true);
    assert.ok(harness.result.runtimeError.includes('RDKit_minimal.wasm'));

    // Re-rendering or toggling enabled must still not trigger an automatic retry loop.
    harness.setProps((p) => ({ ...p }));
    await settleAsync(40);
    assert.equal(attempts, 1);

    // First manual retry fails once more — still bounded to 1 attempt with retry available.
    harness.result.retry();
    await settleAsync();
    assert.equal(attempts, 2);
    assert.equal(harness.result.canRetry, true);
    assert.equal(harness.result.retryGeneration, 1);

    // Second manual retry succeeds: valid rows hydrate, invalid rows stay separated with no retry banner.
    harness.result.retry();
    await settleAsync();
    assert.equal(attempts, 3);
    assert.equal(harness.result.loading, false);
    assert.equal(harness.result.resolvedCount, 37);
    assert.equal(harness.result.invalidCount, 3);
    assert.equal(harness.result.transientFailedCount, 0);
    assert.equal(harness.result.failedCount, 3);
    assert.equal(harness.result.canRetry, false, 'permanent invalid structures must not trigger RDKit retry banner');
    assert.equal(harness.result.runtimeError, '');
    assert.equal(harness.result.bySmiles.size, 37);
  } finally {
    harness.unmount();
  }
});

await testAsync('Table-only TPSA transient failure surfaces retry and hook cancellation never harms concurrent CSV export', async () => {
  const fixture = new Map();
  const rows = Array.from({ length: 30 }, (_, i) => {
    const smiles = `CSV_SAFE_${i}`;
    fixture.set(smiles, { mw: 180 + i, tpsa: 30 + i, clogp: 0.8, hbd: 1, hba: 2, rot: 1, heavy: 12 });
    return { isStockRow: true, stockRowId: 3000 + i, stockCode: `CSV ${i}`, SMILES_STRING: smiles };
  });
  const indices = rows.map((_, i) => i);

  let tableAttempts = 0;
  const tableLoader = async () => {
    tableAttempts += 1;
    if (tableAttempts === 1) throw new Error('WASM offline');
    return makeFixtureRdkit(fixture, 1);
  };

  const harness = createHookHarness(
    (p) => useResultDescriptors(p.rows, p.indices, p.enabled, { loadRdkit: tableLoader }),
    { rows, indices, enabled: false },
  );
  try {
    // Simulate a mounted TPSA cell hitting transient RDKit failure while hook is disabled.
    const cellCtrl = new AbortController();
    const [cellOutcome] = await Promise.allSettled([
      loadCompoundDescriptors(rows[0].SMILES_STRING, tableLoader, { signal: cellCtrl.signal }),
    ]);
    assert.equal(cellOutcome.status, 'rejected');
    await settleAsync(40);
    assert.equal(harness.result.canRetry, true, 'Table-only TPSA runtime failure must expose visible retry');
    assert.equal(harness.result.runtimeError, 'WASM offline');

    // User clicks Retry -> clears runtime error and increments retryGeneration for TPSA cell remount.
    harness.result.retry();
    await settleAsync(20);
    assert.equal(harness.result.retryGeneration, 1);
    assert.equal(harness.result.runtimeError, '');

    // Start hook hydration AND a concurrent pinned CSV export, then abort hook via enabled=false + retry.
    harness.setProps((p) => ({ ...p, enabled: true }));
    const csvExportPromise = Promise.all(rows.map((r) => loadCompoundDescriptors(r.SMILES_STRING, tableLoader)));
    harness.setProps((p) => ({ ...p, enabled: false }));
    harness.setProps((p) => ({ ...p, enabled: true }));
    const csvDescriptors = await csvExportPromise;
    await settleAsync(120);
    assert.equal(csvDescriptors.length, 30);
    assert.ok(csvDescriptors.every((d) => Number.isFinite(d?.tpsa)), 'CSV export must receive every descriptor despite hook cancellations');
    assert.equal(harness.result.bySmiles.size, 30);
    assert.equal(harness.result.canRetry, false);
  } finally {
    harness.unmount();
  }
});

await testAsync('useResultDescriptors synchronously reports loading:true on initial enable and Load-more append before useEffect runs', async () => {
  const fixture = new Map();
  const makeRow = (i) => {
    const smiles = `SYNC_PENDING_${i}`;
    fixture.set(smiles, { mw: 190 + i, tpsa: 25 + i, clogp: 1.0, hbd: 1, hba: 2, rot: 1, heavy: 13 });
    return { isStockRow: true, stockRowId: 4000 + i, stockCode: `SP ${i}`, SMILES_STRING: smiles };
  };
  const page1 = Array.from({ length: 15 }, (_, i) => makeRow(i));
  const page2 = Array.from({ length: 15 }, (_, i) => makeRow(15 + i));
  const combined = [...page1, ...page2];
  const base1 = page1.map((_, i) => i);
  const base2 = combined.map((_, i) => i);

  let releaseRdkit;
  let gate = new Promise((resolve) => { releaseRdkit = resolve; });
  const gatedLoader = async () => {
    await gate;
    return makeFixtureRdkit(fixture);
  };

  // Initial enabled render: render frame 1 (before useEffect runs) must already
  // report loading=true and pendingCount=15 so ResultTables' layout effect never
  // briefly reports descriptorsLoading=false and re-enables filtered CSV.
  const harness = createHookHarness(
    (p) => useResultDescriptors(p.rows, p.indices, p.enabled, { loadRdkit: gatedLoader }),
    { rows: page1, indices: base1, enabled: true },
  );
  try {
    const initialFrame = harness.frames[0];
    assert.equal(initialFrame.result.loading, true, 'initial render must synchronously report loading=true before useEffect');
    assert.equal(initialFrame.result.pendingCount, 15);
    assert.equal(initialFrame.result.totalCount, 15);
    assert.equal(initialFrame.result.canRetry, false);

    // Verify parent resolveDisplayedResultView keeps CSV disabled on initial render frame.
    const initialParentView = resolveDisplayedResultView({
      resultViewState: {
        rows: page1,
        baseIndices: base1,
        searchSource: 'stock',
        indices: [],
        hasActiveFilter: true,
        hasActiveSort: false,
        descriptorsLoading: initialFrame.result.loading,
      },
      topMolecules: page1,
      visibleSmartsIndices: base1,
      visibleSmartsIndexSet: new Set(base1),
      searchSource: 'stock',
      moleculeSelectionId,
    });
    assert.equal(initialParentView.syncing, true, 'CSV stays disabled on initial descriptor-filter render');

    // Release RDKit for page 1 and verify hydration finishes cleanly.
    releaseRdkit();
    await settleAsync();
    assert.equal(harness.result.loading, false);
    assert.equal(harness.result.resolvedCount, 15);
    assert.equal(harness.result.pendingCount, 0);

    // Re-arm gate and append page 2 (Load more): the very first render frame with
    // `combined` (before useEffect runs) must synchronously flip loading=true.
    gate = new Promise((resolve) => { releaseRdkit = resolve; });
    const framesBeforeAppend = harness.frames.length;
    harness.setProps({ rows: combined, indices: base2, enabled: true });
    const firstAppendFrame = harness.frames[framesBeforeAppend];
    assert.equal(firstAppendFrame.result.loading, true, 'Load-more append render must synchronously report loading=true before useEffect');
    assert.equal(firstAppendFrame.result.resolvedCount, 15);
    assert.equal(firstAppendFrame.result.pendingCount, 15);
    assert.equal(firstAppendFrame.result.totalCount, 30);

    const appendParentView = resolveDisplayedResultView({
      resultViewState: {
        rows: combined,
        baseIndices: base2,
        searchSource: 'stock',
        indices: base1,
        hasActiveFilter: true,
        hasActiveSort: false,
        descriptorsLoading: firstAppendFrame.result.loading,
      },
      topMolecules: combined,
      visibleSmartsIndices: base2,
      visibleSmartsIndexSet: new Set(base2),
      searchSource: 'stock',
      moleculeSelectionId,
    });
    assert.equal(appendParentView.syncing, true, 'Load-more append must never briefly re-enable filtered CSV before page 2 hydrates');

    releaseRdkit();
    await settleAsync();
    assert.equal(harness.result.loading, false);
    assert.equal(harness.result.resolvedCount, 30);
    assert.equal(harness.result.pendingCount, 0);
  } finally {
    releaseRdkit?.();
    harness.unmount();
  }
});

test('Load more parent view reconciliation never exposes unfiltered/unsorted counts or CSV and preserves selection', () => {
  const page1 = Array.from({ length: 50 }, (_, i) => ({
    isStockRow: true,
    stockRowId: 100 + i,
    stockCode: `ASN ${100 + i}`,
    SMILES_STRING: `C${i}`,
  }));
  const page2 = Array.from({ length: 50 }, (_, i) => ({
    isStockRow: true,
    stockRowId: 150 + i,
    stockCode: `ASN ${150 + i}`,
    SMILES_STRING: `C${50 + i}`,
  }));
  const combined = [...page1, ...page2];
  const base1 = page1.map((_, i) => i);
  const base2 = combined.map((_, i) => i);

  // Active filter + sort on page 1 reduced 50 rows to 3 sorted indices.
  const prevState = {
    rows: page1,
    baseIndices: base1,
    searchSource: 'stock',
    indices: [12, 3, 27],
    hasActiveFilter: true,
    hasActiveSort: true,
    descriptorsLoading: false,
  };

  // Immediately after Load more appends 50 rows (before ResultTables commits the new snapshot):
  const pendingAppend = resolveDisplayedResultView({
    resultViewState: prevState,
    topMolecules: combined,
    visibleSmartsIndices: base2,
    visibleSmartsIndexSet: new Set(base2),
    searchSource: 'stock',
    moleculeSelectionId,
  });
  assert.deepEqual(pendingAppend.indices, [12, 3, 27], 'must carry forward filtered/sorted subset, never expose all 100 unfiltered rows');
  assert.equal(pendingAppend.hasActiveFilter, true);
  assert.equal(pendingAppend.hasActiveSort, true);
  assert.equal(pendingAppend.syncing, true, 'CSV stays guarded while ResultTables reconciles appended snapshot');

  // While descriptors for the newly appended 50 rows are still hydrating for an active descriptor filter/sort:
  const hydratingAppend = resolveDisplayedResultView({
    resultViewState: { ...prevState, rows: combined, baseIndices: base2, indices: [12, 3, 27], descriptorsLoading: true },
    topMolecules: combined,
    visibleSmartsIndices: base2,
    visibleSmartsIndexSet: new Set(base2),
    searchSource: 'stock',
    moleculeSelectionId,
  });
  assert.equal(hydratingAppend.syncing, true, 'CSV stays guarded until descriptor filter/sort finishes hydrating');

  // Once ResultTables finishes syncing all 100 rows:
  const syncedAppend = resolveDisplayedResultView({
    resultViewState: { ...prevState, rows: combined, baseIndices: base2, indices: [12, 3, 61, 27, 88], descriptorsLoading: false },
    topMolecules: combined,
    visibleSmartsIndices: base2,
    visibleSmartsIndexSet: new Set(base2),
    searchSource: 'stock',
    moleculeSelectionId,
  });
  assert.deepEqual(syncedAppend.indices, [12, 3, 61, 27, 88]);
  assert.equal(syncedAppend.syncing, false);

  // Non-appended row replacement while filter/sort is active leaks neither old indices nor unfiltered new rows.
  const freshRows = Array.from({ length: 20 }, (_, i) => ({
    isStockRow: true,
    stockRowId: 900 + i,
    stockCode: `NEW ${i}`,
    SMILES_STRING: `N${i}`,
  }));
  const freshBase = freshRows.map((_, i) => i);
  const replaced = resolveDisplayedResultView({
    resultViewState: prevState,
    topMolecules: freshRows,
    visibleSmartsIndices: freshBase,
    visibleSmartsIndexSet: new Set(freshBase),
    searchSource: 'stock',
    moleculeSelectionId,
  });
  assert.deepEqual(replaced.indices, []);
  assert.equal(replaced.syncing, true);

  // Selection across Load more preserves hidden + visible row identities.
  let selected = new Set([moleculeSelectionId(page1[0], 0), moleculeSelectionId(page1[12], 12)]);
  selected = selectVisibleSmartsRows(combined, syncedAppend.indices, selected, moleculeSelectionId, true);
  assert.ok(selected.has('stock-100'), 'hidden selection from page 1 survives Load more select-all');
  assert.ok(selected.has('stock-161') && selected.has('stock-188'), 'newly appended matching rows select cleanly');

  // Chart axis resolver clamps similarity axes when switching to exact/non-similarity mode.
  const exactFields = numericFieldsForFamily(TABLE_FAMILIES.OWNED, { searchType: 'exact' });
  const clamped = resolveChartFieldIds(exactFields, {
    histogramFieldId: 'similarity',
    scatterXFieldId: 'tpsa',
    scatterYFieldId: 'similarity',
  });
  assert.notEqual(clamped.histogramFieldId, 'similarity');
  assert.equal(clamped.scatterXFieldId, 'tpsa');
  assert.notEqual(clamped.scatterYFieldId, 'similarity');
});

test('typing in the report dialog never moves focus back to the title', () => {
  const src = readFileSync(path.join(simDir, 'ResultReportModal.jsx'), 'utf8');
  const start = src.indexOf('titleInputRef.current?.focus()');
  assert.ok(start > 0);
  const deps = src.slice(start).match(/\n  \}, \[([^\]]*)\]\);/);
  assert.equal(deps[1], 'open', 'onClose is a new function on every keystroke and must not re-run the focus effect');
});

console.log(`\nresult views verification: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
