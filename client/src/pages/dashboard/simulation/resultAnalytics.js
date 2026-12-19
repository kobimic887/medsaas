// Pure sorting, numeric/collection filtering, descriptive statistics, chart
// series, and cross-cohort comparison helpers for Home result tables.
//
// Scientific invariants:
// - Missing or unparseable values stay null — never coerced to 0 or guessed.
// - Missing values always sort after finite values (ascending and descending).
// - Original server row indices (idx) are preserved everywhere so selection,
//   SMARTS annotations, docking handoff, and pack offers stay aligned.

import { shopUnitCents } from '../../../utils/compoundShop.js';
import { collectionLabel, collectionsForSource, isMultiSource } from '../../../utils/ownedSearch.js';
import { RESULT_BASELINE_STORAGE_KEY } from '../../../utils/resultViewStorage.js';

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function describeSearchSource(searchSource, macrocycleLabel) {
  if (searchSource === 'open') return 'ChEMBL open compounds';
  if (searchSource === 'asinex') return 'Legacy catalog';
  if (isMultiSource(searchSource)) {
    return collectionsForSource(searchSource).map(collectionLabel).join(' + ');
  }
  if (macrocycleLabel) return macrocycleLabel;
  if (searchSource === 'stock') return 'Small molecules · Stock';
  return String(searchSource || 'Pyxis collection');
}

export function rowCollectionKey(mol) {
  if (!mol || typeof mol !== 'object') return 'unknown';
  if (mol.isStockRow) return 'stock';
  if (mol.macrocycleSource) return mol.macrocycleSource;
  if (mol.isOpenRow || mol.chemblId) return 'open';
  return 'catalog';
}

export function rowCollectionDisplay(key) {
  if (key === 'open') return 'ChEMBL';
  if (key === 'catalog') return 'Catalog';
  if (key === 'unknown') return 'Unknown';
  return collectionLabel(key);
}

export function rowDisplayCode(mol, idx = 0) {
  if (!mol || typeof mol !== 'object') return `Row ${idx + 1}`;
  if (mol.isStockRow) return String(mol.stockCode || mol.ASINEX_ID || `Row ${idx + 1}`);
  if (mol.macrocycleCode) return String(mol.macrocycleCode);
  if (mol.chemblId) return String(mol.chemblId);
  if (mol.ASINEX_ID) return String(mol.ASINEX_ID).replace(/^ASN/i, '');
  return String(mol.id || `Row ${idx + 1}`);
}

export function rowSmiles(mol) {
  if (!mol || typeof mol !== 'object') return '';
  return String(mol.SMILES_STRING || mol.SMILES || mol.smiles || '').trim();
}

/**
 * Parse unambiguous supplier export lead-time strings into days.
 * Examples: "14 days" -> 14, "2 weeks" -> 14, "7-14 days" -> 7 (lower bound),
 * "1 month" -> 30. Empty or ambiguous text returns null (never guessed).
 */
export function parseLeadTimeDays(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim().toLowerCase();
  if (!text || text === '—' || text === '-' || text === 'n/a') return null;
  const match = text.match(/^(\d+(?:\.\d+)?)(?:\s*[-–to]+\s*(\d+(?:\.\d+)?))?\s*(d|day|days|w|wk|wks|week|weeks|m|mo|mos|month|months)\b/);
  if (!match) return null;
  const first = Number(match[1]);
  if (!Number.isFinite(first) || first < 0) return null;
  const unit = match[3];
  const multiplier = unit.startsWith('w') ? 7 : unit.startsWith('m') ? 30 : 1;
  return first * multiplier;
}

/** Lowest available pack unit price in major currency units (e.g. 132.00). */
export function extractRowMinPackPrice(mol, currency = 'usd') {
  const packs = mol?.shopOffer?.packs;
  if (!Array.isArray(packs) || packs.length === 0) return null;
  let minCents = Infinity;
  for (const pack of packs) {
    const cents = shopUnitCents(pack, currency);
    if (Number.isFinite(cents) && cents > 0 && cents < minCents) {
      minCents = cents;
    }
  }
  return Number.isFinite(minCents) ? minCents / 100 : null;
}

/** Dated snapshot amount in mg, or null if absent/unparseable. */
export function extractRowSnapshotMg(mol) {
  if (!mol || typeof mol !== 'object') return null;
  const raw = mol.isStockRow ? mol.STOCK_MG : mol.snapshotMg;
  if (raw === null || raw === undefined || raw === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseFiniteNumber(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Extract a numeric value for filtering, sorting, stats, or charting. */
export function extractNumericField(mol, idx, fieldId, descriptor, options = {}) {
  const { currency = 'usd', searchType = 'similarity', smartsSnapshot = null } = options;
  if (!mol || typeof mol !== 'object') return null;
  switch (fieldId) {
    case 'rank':
      return Number.isInteger(mol.rank) ? mol.rank : idx + 1;
    case 'similarity':
      if (searchType !== 'similarity') return null;
      return parseFiniteNumber(mol.SIMILARITY);
    case 'tpsa':
      return parseFiniteNumber(descriptor?.tpsa);
    case 'mw':
      return mol.MW_STRUCTURE !== undefined ? parseFiniteNumber(mol.MW_STRUCTURE) : parseFiniteNumber(descriptor?.mw);
    case 'clogp':
      return parseFiniteNumber(descriptor?.clogp);
    case 'hbd':
      return parseFiniteNumber(descriptor?.hbd);
    case 'hba':
      return parseFiniteNumber(descriptor?.hba);
    case 'rotatableBonds':
      return parseFiniteNumber(descriptor?.rotatableBonds);
    case 'heavyAtoms':
      return parseFiniteNumber(descriptor?.heavyAtoms);
    case 'minPrice':
      return extractRowMinPackPrice(mol, currency);
    case 'snapshotMg':
      return extractRowSnapshotMg(mol);
    case 'leadTimeDays':
      return parseLeadTimeDays(mol.snapshotLeadTime);
    case 'availableMg':
      return parseFiniteNumber(mol.AVAILABLE_MG);
    case 'price1mg':
      return parseFiniteNumber(mol.PRICE_1MG);
    case 'price5mg':
      return parseFiniteNumber(mol.PRICE_5MG);
    case 'price10mg':
      return parseFiniteNumber(mol.PRICE_10MG);
    case 'smartsCount': {
      const entry = smartsSnapshot?.annotations?.[idx];
      if (!entry || entry.state === 'unknown') return null;
      return entry.patternIndices?.length ?? 0;
    }
    default:
      return null;
  }
}

/** Extract a sortable scalar (number or string) for any table column sortField. */
export function extractSortValue(mol, idx, sortField, descriptor, options = {}) {
  switch (sortField) {
    case 'code':
      return rowDisplayCode(mol, idx);
    case 'collection':
      return rowCollectionDisplay(rowCollectionKey(mol));
    case 'smiles':
      return rowSmiles(mol) || null;
    case 'formula':
      return String(mol.BRUTTO_FORMULA || descriptor?.formula || '').trim() || null;
    case 'iupac':
      return String(mol.IUPAC_NAME || '').trim() || null;
    case 'inchiKey':
      return String(mol.INCHIKEY || mol.inchiKey || '').trim() || null;
    case 'sourceLabel':
      return String(mol.sourceLabel || '').trim() || null;
    default:
      return extractNumericField(mol, idx, sortField, descriptor, options);
  }
}

/** Parse one user-entered min/max numeric filter entry. */
export function parseNumericFilterBound(filter) {
  if (!filter) return { active: false, min: null, max: null, error: '' };
  const minText = String(filter.min ?? '').trim();
  const maxText = String(filter.max ?? '').trim();
  if (!minText && !maxText) return { active: false, min: null, max: null, error: '' };
  const min = minText === '' ? null : Number(minText);
  const max = maxText === '' ? null : Number(maxText);
  if (minText !== '' && !Number.isFinite(min)) {
    return { active: false, min: null, max: null, error: 'Minimum must be a valid number.' };
  }
  if (maxText !== '' && !Number.isFinite(max)) {
    return { active: false, min: null, max: null, error: 'Maximum must be a valid number.' };
  }
  if (min !== null && max !== null && min > max) {
    return { active: false, min, max, error: 'Minimum cannot exceed maximum.' };
  }
  return {
    active: true,
    min,
    max,
    includeMissing: Boolean(filter.includeMissing),
    error: '',
  };
}

export function listActiveNumericFilters(numericFilters, allowedFieldIds) {
  const active = [];
  const errors = {};
  if (!numericFilters || typeof numericFilters !== 'object') return { active, errors };
  for (const [fieldId, raw] of Object.entries(numericFilters)) {
    if (allowedFieldIds && !allowedFieldIds.has(fieldId)) continue;
    const parsed = parseNumericFilterBound(raw);
    if (parsed.error) errors[fieldId] = parsed.error;
    else if (parsed.active) active.push({ fieldId, ...parsed });
  }
  return { active, errors };
}

/**
 * Filter and sort server-result indices without mutating rows or losing
 * original index alignment.
 */
export function filterAndSortIndices(topMolecules, baseIndices, options = {}) {
  const {
    descriptorsBySmiles = null,
    numericFilters = null,
    allowedFieldIds = null,
    collectionFilter = null,
    sort = null,
    searchType = 'similarity',
    currency = 'usd',
    smartsSnapshot = null,
  } = options;

  const descriptorFor = (mol) => {
    if (!descriptorsBySmiles) return null;
    const smiles = rowSmiles(mol);
    if (!smiles) return null;
    return descriptorsBySmiles instanceof Map
      ? descriptorsBySmiles.get(smiles) || null
      : descriptorsBySmiles[smiles] || null;
  };

  const collectionCounts = new Map();
  for (const idx of baseIndices) {
    const key = rowCollectionKey(topMolecules[idx]);
    collectionCounts.set(key, (collectionCounts.get(key) || 0) + 1);
  }
  const availableCollections = [...collectionCounts.entries()].map(([key, count]) => ({
    key,
    label: rowCollectionDisplay(key),
    count,
  }));

  const { active: activeNumeric, errors: filterErrors } = listActiveNumericFilters(numericFilters, allowedFieldIds);
  const activeCollections = collectionFilter && collectionFilter.size > 0 ? collectionFilter : null;
  const excludedMissingByField = {};
  const extractOpts = { currency, searchType, smartsSnapshot };

  let filtered = baseIndices;
  if (activeCollections || activeNumeric.length > 0) {
    filtered = [];
    for (const idx of baseIndices) {
      const mol = topMolecules[idx];
      if (!mol) continue;
      if (activeCollections && !activeCollections.has(rowCollectionKey(mol))) continue;
      const descriptor = descriptorFor(mol);
      let keep = true;
      for (const filter of activeNumeric) {
        const value = extractNumericField(mol, idx, filter.fieldId, descriptor, extractOpts);
        if (value === null) {
          if (!filter.includeMissing) {
            excludedMissingByField[filter.fieldId] = (excludedMissingByField[filter.fieldId] || 0) + 1;
            keep = false;
            break;
          }
          continue;
        }
        if (filter.min !== null && value < filter.min) {
          keep = false;
          break;
        }
        if (filter.max !== null && value > filter.max) {
          keep = false;
          break;
        }
      }
      if (keep) filtered.push(idx);
    }
  }

  let resultIndices = filtered;
  const hasSort = Boolean(sort?.field && (sort.direction === 'asc' || sort.direction === 'desc'));
  if (hasSort && filtered.length > 1) {
    const dir = sort.direction === 'desc' ? -1 : 1;
    const decorated = filtered.map((idx) => {
      const mol = topMolecules[idx];
      const descriptor = descriptorFor(mol);
      return {
        idx,
        value: extractSortValue(mol, idx, sort.field, descriptor, extractOpts),
      };
    });
    decorated.sort((left, right) => {
      const leftMissing = left.value === null || left.value === undefined || left.value === '';
      const rightMissing = right.value === null || right.value === undefined || right.value === '';
      if (leftMissing && rightMissing) return left.idx - right.idx;
      if (leftMissing) return 1;
      if (rightMissing) return -1;
      let cmp = 0;
      if (typeof left.value === 'number' && typeof right.value === 'number') {
        cmp = left.value - right.value;
      } else {
        cmp = COLLATOR.compare(String(left.value), String(right.value));
      }
      return cmp !== 0 ? cmp * dir : left.idx - right.idx;
    });
    resultIndices = decorated.map((entry) => entry.idx);
  }

  return {
    indices: resultIndices,
    activeNumericFilters: activeNumeric,
    filterErrors,
    excludedMissingByField,
    availableCollections,
    hasActiveFilter: Boolean(activeCollections || activeNumeric.length > 0),
    hasActiveSort: hasSort,
  };
}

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

export function baselineOwnerKey(user) {
  if (!user || typeof user !== 'object') return '';
  const username = String(user.username || user.email || '').trim();
  const companyId = String(user.companyId || '').trim();
  if (!username && !companyId) return '';
  return `${companyId}::${username}`;
}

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

export function readPinnedBaseline(storage, expectedOwnerKey) {
  const targetStorage = storage ?? (typeof globalThis.sessionStorage !== 'undefined' ? globalThis.sessionStorage : null);
  if (!targetStorage || typeof targetStorage.getItem !== 'function') return null;
  if (expectedOwnerKey !== undefined && !expectedOwnerKey) return null;
  try {
    const raw = targetStorage.getItem(RESULT_BASELINE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    if (expectedOwnerKey !== undefined && parsed.ownerKey !== expectedOwnerKey) {
      if (typeof targetStorage.removeItem === 'function') {
        targetStorage.removeItem(RESULT_BASELINE_STORAGE_KEY);
      }
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writePinnedBaseline(snapshot, storage) {
  const targetStorage = storage ?? (typeof globalThis.sessionStorage !== 'undefined' ? globalThis.sessionStorage : null);
  if (!targetStorage || typeof targetStorage.setItem !== 'function') return;
  try {
    if (!snapshot) {
      if (typeof targetStorage.removeItem === 'function') targetStorage.removeItem(RESULT_BASELINE_STORAGE_KEY);
    } else {
      targetStorage.setItem(RESULT_BASELINE_STORAGE_KEY, JSON.stringify(snapshot));
    }
  } catch {
    // Ignore storage quota issues; baseline remains available in component state.
  }
}
