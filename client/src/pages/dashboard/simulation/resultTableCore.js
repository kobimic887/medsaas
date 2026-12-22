// Table-core sorting, numeric/collection filtering, row value extraction, and
// baseline storage helpers for Pyxis Home result tables.
//
// Kept separate from chart/comparison/stats code (resultChartData.js) so table-
// only views never load or parse chart-only code until Charts/Report/Pin runs.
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

/** Codes from a pasted list that match no loaded row, as the user typed them. */
export function codesNotLoaded(codeFilter, topMolecules) {
  if (!codeFilter.includes(',')) return [];
  const normalize = (code) => code.replace(/\s+/g, '').toLowerCase();
  const loaded = new Set(topMolecules.map((mol, index) => normalize(rowDisplayCode(mol, index))));
  const missing = new Map();
  for (const code of codeFilter.split(',')) {
    const key = normalize(code);
    if (key && !loaded.has(key) && !missing.has(key)) missing.set(key, code.trim());
  }
  return [...missing.values()];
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
    codeFilter = '',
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

  const codeTerm = codeFilter.replace(/\s+/g, '').toLowerCase();
  let filtered = baseIndices;
  const exactCodes = codeTerm.includes(',') ? new Set(codeTerm.split(',').filter(Boolean)) : null;
  if (codeTerm || activeCollections || activeNumeric.length > 0) {
    filtered = [];
    for (const idx of baseIndices) {
      const mol = topMolecules[idx];
      if (!mol) continue;
      if (activeCollections && !activeCollections.has(rowCollectionKey(mol))) continue;
      if (codeTerm) {
        const code = rowDisplayCode(mol, idx).replace(/\s+/g, '').toLowerCase();
        if (exactCodes ? !exactCodes.has(code) : !code.includes(codeTerm)) continue;
      }
      const descriptor = activeNumeric.length ? descriptorFor(mol) : null;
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
    hasActiveFilter: Boolean(codeTerm || activeCollections || activeNumeric.length > 0),
    hasActiveSort: hasSort,
  };
}

export function baselineOwnerKey(user) {
  if (!user || typeof user !== 'object') return '';
  const username = String(user.username || user.email || '').trim();
  const companyId = String(user.companyId || '').trim();
  if (!username && !companyId) return '';
  return `${companyId}::${username}`;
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
