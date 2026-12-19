// Chart, descriptive-statistics, cohort comparison, and baseline-snapshot
// helpers for Pyxis Home interactive views. Loaded lazily by ResultCharts,
// ResultReportModal, and Pin baseline so Table-only views pay zero cost.

import {
  describeSearchSource,
  extractNumericField,
  rowCollectionDisplay,
  rowCollectionKey,
  rowDisplayCode,
  rowSmiles,
} from './resultTableCore.js';

function percentile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * p;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (pos - lower);
}

/** Descriptive statistics for a numeric series (ignores null/non-finite entries). */
export function computeMetricStats(values) {
  const total = Array.isArray(values) ? values.length : 0;
  const valid = [];
  for (let i = 0; i < total; i += 1) {
    const v = values[i];
    if (typeof v === 'number' && Number.isFinite(v)) valid.push(v);
  }
  const count = valid.length;
  const missing = total - count;
  if (count === 0) {
    return { total, count: 0, missing, min: null, q1: null, median: null, mean: null, q3: null, p90: null, max: null };
  }
  valid.sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < count; i += 1) sum += valid[i];
  return {
    total,
    count,
    missing,
    min: valid[0],
    q1: percentile(valid, 0.25),
    median: percentile(valid, 0.5),
    mean: sum / count,
    q3: percentile(valid, 0.75),
    p90: percentile(valid, 0.9),
    max: valid[count - 1],
  };
}

/**
 * Build binned histogram for 1 or more cohorts over a shared numeric domain.
 * Each cohort is `{ key, label, color, values }`.
 */
export function buildMultiCohortHistogram(cohorts, { binCount = 12 } = {}) {
  const safeCohorts = Array.isArray(cohorts) ? cohorts : [];
  const allFinite = [];
  const cleanByCohort = safeCohorts.map((cohort) => {
    const clean = (cohort.values || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
    for (const v of clean) allFinite.push(v);
    return { ...cohort, clean };
  });

  if (allFinite.length === 0) {
    return { bins: [], min: null, max: null, maxCount: 0, maxPct: 0, cohorts: cleanByCohort.map((c) => ({ ...c, stats: computeMetricStats(c.values) })) };
  }

  let domainMin = allFinite[0];
  let domainMax = allFinite[0];
  for (const v of allFinite) {
    if (v < domainMin) domainMin = v;
    if (v > domainMax) domainMax = v;
  }

  // Single-value distribution: render one clean bin centered on that value.
  if (domainMin === domainMax) {
    const counts = {};
    const pcts = {};
    let maxCount = 0;
    let maxPct = 0;
    for (const cohort of cleanByCohort) {
      const count = cohort.clean.length;
      const pct = count > 0 ? 100 : 0;
      counts[cohort.key] = count;
      pcts[cohort.key] = pct;
      if (count > maxCount) maxCount = count;
      if (pct > maxPct) maxPct = pct;
    }
    return {
      bins: [{ index: 0, min: domainMin, max: domainMax, counts, pcts }],
      min: domainMin,
      max: domainMax,
      maxCount,
      maxPct,
      cohorts: cleanByCohort.map((c) => ({ ...c, stats: computeMetricStats(c.values) })),
    };
  }

  const count = Math.max(2, Math.min(30, Math.round(binCount)));
  const span = domainMax - domainMin;
  const step = span / count;
  const bins = Array.from({ length: count }, (_, index) => ({
    index,
    min: domainMin + index * step,
    max: index === count - 1 ? domainMax : domainMin + (index + 1) * step,
    counts: Object.fromEntries(cleanByCohort.map((c) => [c.key, 0])),
    pcts: Object.fromEntries(cleanByCohort.map((c) => [c.key, 0])),
  }));

  for (const cohort of cleanByCohort) {
    for (const value of cohort.clean) {
      const rawIdx = Math.floor((value - domainMin) / step);
      const binIdx = Math.max(0, Math.min(count - 1, rawIdx));
      bins[binIdx].counts[cohort.key] += 1;
    }
  }

  let maxCount = 0;
  let maxPct = 0;
  for (const bin of bins) {
    for (const cohort of cleanByCohort) {
      const n = bin.counts[cohort.key];
      const pct = cohort.clean.length > 0 ? (n / cohort.clean.length) * 100 : 0;
      bin.pcts[cohort.key] = pct;
      if (n > maxCount) maxCount = n;
      if (pct > maxPct) maxPct = pct;
    }
  }

  return {
    bins,
    min: domainMin,
    max: domainMax,
    maxCount,
    maxPct,
    cohorts: cleanByCohort.map((c) => ({ ...c, stats: computeMetricStats(c.values) })),
  };
}

/**
 * Build 2D scatter plot points across one or more cohorts.
 * Points missing either X or Y are counted in `skippedMissing` rather than plotted at 0.
 */
export function buildScatterDataset(cohorts, xFieldId, yFieldId) {
  const points = [];
  let skippedMissing = 0;
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;

  for (const cohort of cohorts) {
    for (const item of cohort.items || []) {
      const x = item.metrics?.[xFieldId];
      const y = item.metrics?.[yFieldId];
      if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
        skippedMissing += 1;
        continue;
      }
      if (x < xMin) xMin = x;
      if (x > xMax) xMax = x;
      if (y < yMin) yMin = y;
      if (y > yMax) yMax = y;
      points.push({
        id: item.id,
        idx: item.idx,
        code: item.code,
        smiles: item.smiles || '',
        collection: item.collection,
        collectionLabel: item.collectionLabel,
        selected: Boolean(item.selected),
        cohortKey: cohort.key,
        cohortLabel: cohort.label,
        color: cohort.color,
        x,
        y,
      });
    }
  }

  if (points.length === 0) {
    return { points: [], skippedMissing, xDomain: null, yDomain: null };
  }

  const pad = (lo, hi) => {
    if (lo === hi) {
      const delta = Math.abs(lo) > 0 ? Math.abs(lo) * 0.1 : 1;
      return [lo - delta, hi + delta];
    }
    const margin = (hi - lo) * 0.06;
    return [lo - margin, hi + margin];
  };

  return {
    points,
    skippedMissing,
    xDomain: pad(xMin, xMax),
    yDomain: pad(yMin, yMax),
  };
}

/**
 * Build structured metric-by-metric comparison summary for charts and reports.
 * When exactly two cohorts are present, includes `meanDelta` and `medianDelta` (A - B).
 */
export function buildComparisonSummary(cohorts, fields) {
  const safeCohorts = Array.isArray(cohorts) ? cohorts : [];
  const metrics = (fields || []).map((field) => {
    const byCohort = safeCohorts.map((cohort) => {
      const values = (cohort.items || []).map((item) => item.metrics?.[field.id] ?? null);
      return {
        key: cohort.key,
        label: cohort.label,
        color: cohort.color,
        stats: computeMetricStats(values),
      };
    });
    const first = byCohort[0]?.stats;
    const second = byCohort[1]?.stats;
    const meanDelta = byCohort.length === 2 && first?.mean !== null && second?.mean !== null
      ? first.mean - second.mean
      : null;
    const medianDelta = byCohort.length === 2 && first?.median !== null && second?.median !== null
      ? first.median - second.median
      : null;
    return {
      fieldId: field.id,
      label: field.label,
      unit: field.unit || '',
      decimals: field.decimals ?? 2,
      byCohort,
      meanDelta,
      medianDelta,
    };
  });

  return {
    cohorts: safeCohorts.map((c) => ({
      key: c.key,
      label: c.label,
      color: c.color,
      count: (c.items || []).length,
      provenance: c.provenance || '',
    })),
    metrics,
  };
}

export const COHORT_PALETTE = Object.freeze([
  '#0f766e', // Pyxis deep teal
  '#b4b239', // Pyxis brand citron
  '#7c3aed', // violet
  '#0284c7', // sky
  '#d97706', // amber
]);

/** Build compact item list with pre-extracted metrics for charts/comparison/baselines. */
export function buildChartItems(topMolecules, indices, {
  fields,
  descriptorsBySmiles,
  selectedMolecules,
  moleculeSelectionId,
  currency = 'usd',
  searchType = 'similarity',
  smartsSnapshot = null,
}) {
  const descriptorFor = (mol) => {
    if (!descriptorsBySmiles) return null;
    const smiles = rowSmiles(mol);
    if (!smiles) return null;
    return descriptorsBySmiles instanceof Map
      ? descriptorsBySmiles.get(smiles) || null
      : descriptorsBySmiles[smiles] || null;
  };
  const extractOpts = { currency, searchType, smartsSnapshot };
  return indices.map((idx) => {
    const mol = topMolecules[idx];
    const id = typeof moleculeSelectionId === 'function' ? moleculeSelectionId(mol, idx) : `row-${idx}`;
    const descriptor = descriptorFor(mol);
    const collection = rowCollectionKey(mol);
    const metrics = {};
    for (const field of fields) {
      metrics[field.id] = extractNumericField(mol, idx, field.id, descriptor, extractOpts);
    }
    return {
      id,
      idx,
      code: rowDisplayCode(mol, idx),
      smiles: rowSmiles(mol),
      collection,
      collectionLabel: rowCollectionDisplay(collection),
      selected: Boolean(selectedMolecules?.has?.(id)),
      metrics,
    };
  });
}

const MAX_BASELINE_ITEMS = 2000;

export function createBaselineSnapshot({ label, provenance = '', items = [], searchSource = '', searchType = '', ownerKey = '' }) {
  const bounded = items.slice(0, MAX_BASELINE_ITEMS).map((item) => ({
    id: String(item.id || ''),
    idx: Number.isInteger(item.idx) ? item.idx : 0,
    code: String(item.code || ''),
    collection: String(item.collection || 'unknown'),
    collectionLabel: String(item.collectionLabel || 'Unknown'),
    metrics: item.metrics && typeof item.metrics === 'object' ? { ...item.metrics } : {},
  }));
  return {
    id: `baseline-${Date.now()}`,
    ownerKey: String(ownerKey || ''),
    label: String(label || 'Pinned baseline').trim() || 'Pinned baseline',
    provenance: String(provenance || '').trim(),
    searchSource,
    searchType,
    capturedAt: new Date().toISOString(),
    count: bounded.length,
    items: bounded,
  };
}

/** Clamp requested chart axes to valid field IDs for the active table family/mode. */
export function resolveChartFieldIds(numericFields, { histogramFieldId, scatterXFieldId, scatterYFieldId } = {}) {
  if (!Array.isArray(numericFields) || numericFields.length === 0) {
    return { histogramFieldId: '', scatterXFieldId: '', scatterYFieldId: '' };
  }
  const allowed = new Set(numericFields.map((field) => field.id));
  const resolvedHistogram = allowed.has(histogramFieldId)
    ? histogramFieldId
    : (allowed.has('similarity') ? 'similarity' : numericFields[0].id);
  const resolvedX = allowed.has(scatterXFieldId)
    ? scatterXFieldId
    : (allowed.has('tpsa') ? 'tpsa' : numericFields[0].id);
  const fallbackY = allowed.has('clogp')
    ? 'clogp'
    : allowed.has('similarity')
      ? 'similarity'
      : (numericFields[1] || numericFields[0]).id;
  const resolvedY = allowed.has(scatterYFieldId) ? scatterYFieldId : fallbackY;
  return {
    histogramFieldId: resolvedHistogram,
    scatterXFieldId: resolvedX,
    scatterYFieldId: resolvedY,
  };
}

/**
 * Build comparison options, cohorts, and summary deltas on demand inside lazy
 * chart/report surfaces instead of running on every Table-only render.
 */
export function buildComparisonViewModel({
  topMolecules,
  filteredIndices,
  numericFields,
  descriptorsBySmiles,
  selectedMolecules,
  moleculeSelectionId,
  currency = 'usd',
  searchType = 'similarity',
  searchSource = 'stock',
  macrocycleLabel = '',
  smartsSnapshot = null,
  comparisonMode = 'none',
  activeBaseline = null,
}) {
  const filteredItems = buildChartItems(topMolecules, filteredIndices, {
    fields: numericFields,
    descriptorsBySmiles,
    selectedMolecules,
    moleculeSelectionId,
    currency,
    searchType,
    smartsSnapshot,
  });

  const collectionKeys = new Set();
  let selectedInFilteredCount = 0;
  for (let i = 0; i < filteredItems.length; i += 1) {
    collectionKeys.add(filteredItems[i].collection);
    if (filteredItems[i].selected) selectedInFilteredCount += 1;
  }

  const comparisonOptions = [
    { id: 'none', label: 'Single dataset (current filtered)', disabled: false },
    {
      id: 'filtered-vs-all',
      label: 'Filtered vs. All loaded',
      disabled: filteredIndices.length === topMolecules.length,
      hint: 'apply a filter first',
    },
    {
      id: 'selected-vs-unselected',
      label: 'Selected vs. Unselected',
      disabled: selectedInFilteredCount === 0 || selectedInFilteredCount === filteredIndices.length,
      hint: 'select a subset of rows',
    },
    {
      id: 'by-collection',
      label: 'Compare collections',
      disabled: collectionKeys.size < 2,
      hint: 'needs 2+ collections',
    },
    {
      id: 'vs-baseline',
      label: activeBaseline ? `Current vs. ${activeBaseline.label}` : 'Current vs. Pinned baseline',
      disabled: !activeBaseline,
      hint: 'pin a baseline first',
    },
  ];

  const requestedOption = comparisonOptions.find((option) => option.id === comparisonMode);
  const effectiveComparisonMode = requestedOption && !requestedOption.disabled ? comparisonMode : 'none';
  const currentProvenanceSummary = `${describeSearchSource(searchSource, macrocycleLabel)} · ${filteredIndices.length} rows`;

  let cohorts;
  if (effectiveComparisonMode === 'filtered-vs-all') {
    const allIndices = topMolecules.map((_, idx) => idx);
    const allLoadedItems = buildChartItems(topMolecules, allIndices, {
      fields: numericFields,
      descriptorsBySmiles,
      selectedMolecules,
      moleculeSelectionId,
      currency,
      searchType,
      smartsSnapshot,
    });
    cohorts = [
      { key: 'filtered', label: 'Filtered', color: COHORT_PALETTE[0], items: filteredItems, provenance: `${filteredItems.length} of ${allLoadedItems.length}` },
      { key: 'all', label: 'All loaded', color: COHORT_PALETTE[1], items: allLoadedItems, provenance: `${allLoadedItems.length} loaded` },
    ];
  } else if (effectiveComparisonMode === 'selected-vs-unselected') {
    const selected = filteredItems.filter((item) => item.selected);
    const unselected = filteredItems.filter((item) => !item.selected);
    cohorts = selected.length > 0 && unselected.length > 0
      ? [
          { key: 'selected', label: 'Selected', color: COHORT_PALETTE[0], items: selected, provenance: 'Selected for docking/order' },
          { key: 'unselected', label: 'Unselected', color: COHORT_PALETTE[1], items: unselected, provenance: 'Remaining filtered rows' },
        ]
      : [{ key: 'filtered', label: 'Filtered results', color: COHORT_PALETTE[0], items: filteredItems, provenance: currentProvenanceSummary }];
  } else if (effectiveComparisonMode === 'by-collection') {
    const groups = new Map();
    for (const item of filteredItems) {
      const list = groups.get(item.collection) || { label: item.collectionLabel, items: [] };
      list.items.push(item);
      groups.set(item.collection, list);
    }
    cohorts = groups.size >= 2
      ? [...groups.entries()].map(([key, group], idx) => ({
          key,
          label: group.label,
          color: COHORT_PALETTE[idx % COHORT_PALETTE.length],
          items: group.items,
          provenance: `${group.items.length} compounds`,
        }))
      : [{ key: 'filtered', label: 'Filtered results', color: COHORT_PALETTE[0], items: filteredItems, provenance: currentProvenanceSummary }];
  } else if (effectiveComparisonMode === 'vs-baseline' && activeBaseline) {
    cohorts = [
      { key: 'current', label: 'Current filtered', color: COHORT_PALETTE[0], items: filteredItems, provenance: currentProvenanceSummary },
      { key: 'baseline', label: activeBaseline.label, color: COHORT_PALETTE[1], items: activeBaseline.items || [], provenance: activeBaseline.provenance || '' },
    ];
  } else {
    cohorts = [
      { key: 'filtered', label: 'Filtered results', color: COHORT_PALETTE[0], items: filteredItems, provenance: currentProvenanceSummary },
    ];
  }

  return {
    comparisonOptions,
    effectiveComparisonMode,
    cohorts,
    comparisonSummary: buildComparisonSummary(cohorts, numericFields),
  };
}
