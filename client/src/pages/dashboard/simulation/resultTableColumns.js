// Column registry, numeric field catalog, and safe column-layout persistence
// for Home result tables (owned, open, and legacy catalog).
//
// Invariant (AGENTS): owned result tables strictly omit Formula, MW, and SMILES
// columns while retaining exact structure previews on identifier triggers.

export const OWNED_FORBIDDEN_COLUMN_IDS = Object.freeze(new Set(['formula', 'mw', 'smiles']));

export const TABLE_FAMILIES = Object.freeze({
  OWNED: 'owned',
  OPEN: 'open',
  CATALOG: 'catalog',
});

export function tableFamilyForSource(searchSource) {
  if (searchSource === 'open') return TABLE_FAMILIES.OPEN;
  if (searchSource === 'asinex') return TABLE_FAMILIES.CATALOG;
  return TABLE_FAMILIES.OWNED;
}

const OWNED_COLUMNS = Object.freeze([
  { id: 'rank', label: '#', shortLabel: '#', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'rank', defaultSortDir: 'asc', align: 'left', widthClass: 'w-12' },
  { id: 'id', label: 'IDNUMBER', shortLabel: 'ID', group: 'Core', defaultVisible: true, locked: true, sortable: true, sortField: 'code', defaultSortDir: 'asc', align: 'left', widthClass: 'w-48' },
  { id: 'collection', label: 'Collection', shortLabel: 'Collection', group: 'Core', defaultVisible: false, locked: false, sortable: true, sortField: 'collection', defaultSortDir: 'asc', align: 'left', widthClass: 'w-32' },
  { id: 'leadTime', label: 'Lead time', shortLabel: 'Lead time', group: 'Purchasing', defaultVisible: true, locked: false, sortable: true, sortField: 'leadTimeDays', defaultSortDir: 'asc', align: 'left', widthClass: 'w-28' },
  { id: 'snapshotMg', label: 'Snapshot (mg)', shortLabel: 'Snapshot mg', group: 'Purchasing', defaultVisible: false, locked: false, sortable: true, sortField: 'snapshotMg', defaultSortDir: 'desc', align: 'right', widthClass: 'w-28', title: 'Dated snapshot quantity from the supplier export — not live availability' },
  { id: 'minPrice', label: 'Min. pack price', shortLabel: 'Min. price', group: 'Purchasing', defaultVisible: false, locked: false, sortable: true, sortField: 'minPrice', defaultSortDir: 'asc', align: 'right', widthClass: 'w-28', title: 'Lowest available pack price in the active shop currency' },
  { id: 'packs', label: 'Pack size · price', subLabel: 'EUR / USD', shortLabel: 'Packs', group: 'Purchasing', defaultVisible: true, locked: false, sortable: true, sortField: 'minPrice', defaultSortDir: 'asc', align: 'left', widthClass: 'w-52' },
  { id: 'tpsa', label: 'TPSA', subLabel: 'Å²', shortLabel: 'TPSA', group: 'RDKit properties', defaultVisible: true, locked: false, sortable: true, sortField: 'tpsa', defaultSortDir: 'asc', align: 'left', widthClass: 'w-20', requiresDescriptors: true, title: 'Topological polar surface area (Ertl N/O), Å², calculated with RDKit' },
  { id: 'clogp', label: 'cLogP', shortLabel: 'cLogP', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'clogp', defaultSortDir: 'asc', align: 'right', widthClass: 'w-20', requiresDescriptors: true, title: 'Crippen cLogP calculated locally with RDKit from exact SMILES' },
  { id: 'hbd', label: 'HBD', shortLabel: 'HBD', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'hbd', defaultSortDir: 'asc', align: 'right', widthClass: 'w-16', requiresDescriptors: true, title: 'Hydrogen-bond donors (RDKit)' },
  { id: 'hba', label: 'HBA', shortLabel: 'HBA', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'hba', defaultSortDir: 'asc', align: 'right', widthClass: 'w-16', requiresDescriptors: true, title: 'Hydrogen-bond acceptors (RDKit)' },
  { id: 'rotatableBonds', label: 'Rot. bonds', shortLabel: 'RotB', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'rotatableBonds', defaultSortDir: 'asc', align: 'right', widthClass: 'w-24', requiresDescriptors: true, title: 'Rotatable bonds (RDKit)' },
  { id: 'heavyAtoms', label: 'Heavy atoms', shortLabel: 'Heavy', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'heavyAtoms', defaultSortDir: 'asc', align: 'right', widthClass: 'w-24', requiresDescriptors: true, title: 'Heavy atom count (RDKit)' },
  { id: 'smarts', label: 'SMARTS', shortLabel: 'SMARTS', group: 'Annotation', defaultVisible: false, locked: false, sortable: true, sortField: 'smartsCount', defaultSortDir: 'desc', align: 'left', widthClass: 'w-36', title: 'Local multi-SMARTS matches on loaded rows' },
  { id: 'similarity', label: 'Similarity', shortLabel: 'Score', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'similarity', defaultSortDir: 'desc', align: 'left', widthClass: 'w-24' },
]);

const OPEN_COLUMNS = Object.freeze([
  { id: 'rank', label: '#', shortLabel: '#', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'rank', defaultSortDir: 'asc', align: 'left' },
  { id: 'similarity', label: 'Similarity', shortLabel: 'Score', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'similarity', defaultSortDir: 'desc', align: 'left' },
  { id: 'id', label: 'ChEMBL ID', shortLabel: 'ChEMBL ID', group: 'Core', defaultVisible: true, locked: true, sortable: true, sortField: 'code', defaultSortDir: 'asc', align: 'left' },
  { id: 'smiles', label: 'SMILES', shortLabel: 'SMILES', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'smiles', defaultSortDir: 'asc', align: 'left' },
  { id: 'tpsa', label: 'TPSA', subLabel: 'Å²', shortLabel: 'TPSA', group: 'RDKit properties', defaultVisible: true, locked: false, sortable: true, sortField: 'tpsa', defaultSortDir: 'asc', align: 'left', requiresDescriptors: true, title: 'Topological polar surface area, Å², calculated with RDKit' },
  { id: 'mw', label: 'MW', subLabel: 'Da', shortLabel: 'MW', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'mw', defaultSortDir: 'asc', align: 'right', requiresDescriptors: true, title: 'Average molecular weight (RDKit)' },
  { id: 'formula', label: 'Formula', shortLabel: 'Formula', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'formula', defaultSortDir: 'asc', align: 'left', requiresDescriptors: true, title: 'Molecular formula (RDKit)' },
  { id: 'clogp', label: 'cLogP', shortLabel: 'cLogP', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'clogp', defaultSortDir: 'asc', align: 'right', requiresDescriptors: true, title: 'Crippen cLogP (RDKit)' },
  { id: 'hbd', label: 'HBD', shortLabel: 'HBD', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'hbd', defaultSortDir: 'asc', align: 'right', requiresDescriptors: true },
  { id: 'hba', label: 'HBA', shortLabel: 'HBA', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'hba', defaultSortDir: 'asc', align: 'right', requiresDescriptors: true },
  { id: 'rotatableBonds', label: 'Rot. bonds', shortLabel: 'RotB', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'rotatableBonds', defaultSortDir: 'asc', align: 'right', requiresDescriptors: true },
  { id: 'heavyAtoms', label: 'Heavy atoms', shortLabel: 'Heavy', group: 'RDKit properties', defaultVisible: false, locked: false, sortable: true, sortField: 'heavyAtoms', defaultSortDir: 'asc', align: 'right', requiresDescriptors: true },
  { id: 'inchiKey', label: 'InChIKey', shortLabel: 'InChIKey', group: 'Core', defaultVisible: false, locked: false, sortable: true, sortField: 'inchiKey', defaultSortDir: 'asc', align: 'left' },
  { id: 'source', label: 'Source', shortLabel: 'Source', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'sourceLabel', defaultSortDir: 'asc', align: 'left' },
]);

const CATALOG_COLUMNS = Object.freeze([
  { id: 'rank', label: '#', shortLabel: '#', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'rank', defaultSortDir: 'asc', align: 'left' },
  { id: 'similarity', label: 'Similarity', shortLabel: 'Score', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'similarity', defaultSortDir: 'desc', align: 'left', similarityOnly: true },
  { id: 'id', label: 'ID', shortLabel: 'ID', group: 'Core', defaultVisible: true, locked: true, sortable: true, sortField: 'code', defaultSortDir: 'asc', align: 'left' },
  { id: 'iupac', label: 'IUPAC Name', shortLabel: 'IUPAC', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'iupac', defaultSortDir: 'asc', align: 'left' },
  { id: 'smiles', label: 'SMILES', shortLabel: 'SMILES', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'smiles', defaultSortDir: 'asc', align: 'left' },
  { id: 'inchi', label: 'InChI', shortLabel: 'InChI', group: 'Core', defaultVisible: true, locked: false, sortable: false, align: 'left' },
  { id: 'inchiKey', label: 'InChIKey', shortLabel: 'InChIKey', group: 'Core', defaultVisible: true, locked: false, sortable: true, sortField: 'inchiKey', defaultSortDir: 'asc', align: 'left' },
  { id: 'formula', label: 'Formula', shortLabel: 'Formula', group: 'Properties', defaultVisible: true, locked: false, sortable: true, sortField: 'formula', defaultSortDir: 'asc', align: 'left' },
  { id: 'mw', label: 'MW', shortLabel: 'MW', group: 'Properties', defaultVisible: true, locked: false, sortable: true, sortField: 'mw', defaultSortDir: 'asc', align: 'right' },
  { id: 'availableMg', label: 'Available (mg)', shortLabel: 'Avail. mg', group: 'Purchasing', defaultVisible: true, locked: false, sortable: true, sortField: 'availableMg', defaultSortDir: 'desc', align: 'right' },
  { id: 'price1mg', label: 'Price 1mg', shortLabel: '1 mg', group: 'Purchasing', defaultVisible: true, locked: false, sortable: true, sortField: 'price1mg', defaultSortDir: 'asc', align: 'right' },
  { id: 'price5mg', label: 'Price 5mg', shortLabel: '5 mg', group: 'Purchasing', defaultVisible: true, locked: false, sortable: true, sortField: 'price5mg', defaultSortDir: 'asc', align: 'right' },
  { id: 'price10mg', label: 'Price 10mg', shortLabel: '10 mg', group: 'Purchasing', defaultVisible: true, locked: false, sortable: true, sortField: 'price10mg', defaultSortDir: 'asc', align: 'right' },
]);

export function columnsForFamily(family, { searchType = 'similarity' } = {}) {
  const base = family === TABLE_FAMILIES.OPEN
    ? OPEN_COLUMNS
    : family === TABLE_FAMILIES.CATALOG
      ? CATALOG_COLUMNS
      : OWNED_COLUMNS;
  return base.filter((col) => {
    if (family === TABLE_FAMILIES.OWNED && OWNED_FORBIDDEN_COLUMN_IDS.has(col.id)) return false;
    if (col.similarityOnly && searchType !== 'similarity') return false;
    return true;
  });
}

export function defaultColumnLayout(family, options) {
  const defs = columnsForFamily(family, options);
  return {
    order: defs.map((col) => col.id),
    visible: defs.filter((col) => col.defaultVisible || col.locked).map((col) => col.id),
  };
}

export function columnPresetsForFamily(family) {
  if (family === TABLE_FAMILIES.OWNED) {
    return [
      { id: 'default', label: 'Default', visible: ['rank', 'id', 'leadTime', 'packs', 'tpsa', 'similarity'] },
      { id: 'rdkit', label: 'RDKit profile', visible: ['rank', 'id', 'tpsa', 'clogp', 'hbd', 'hba', 'rotatableBonds', 'heavyAtoms', 'similarity'] },
      { id: 'purchasing', label: 'Purchasing', visible: ['rank', 'id', 'collection', 'leadTime', 'snapshotMg', 'minPrice', 'packs', 'similarity'] },
      { id: 'compact', label: 'Compact', visible: ['rank', 'id', 'tpsa', 'similarity'] },
    ];
  }
  if (family === TABLE_FAMILIES.OPEN) {
    return [
      { id: 'default', label: 'Default', visible: ['rank', 'similarity', 'id', 'smiles', 'tpsa', 'source'] },
      { id: 'rdkit', label: 'RDKit profile', visible: ['rank', 'similarity', 'id', 'tpsa', 'mw', 'formula', 'clogp', 'hbd', 'hba', 'rotatableBonds'] },
      { id: 'compact', label: 'Compact', visible: ['rank', 'similarity', 'id', 'tpsa', 'source'] },
    ];
  }
  return [
    { id: 'default', label: 'Default', visible: CATALOG_COLUMNS.map((col) => col.id) },
    { id: 'compact', label: 'Compact', visible: ['rank', 'similarity', 'id', 'formula', 'mw', 'availableMg', 'price1mg'] },
  ];
}

/**
 * Normalize a persisted or user-supplied layout against the family's allowed
 * columns. Locked columns stay visible; forbidden owned columns are stripped.
 */
export function sanitizeColumnLayout(family, rawLayout, options) {
  const defs = columnsForFamily(family, options);
  const allowedIds = new Set(defs.map((col) => col.id));
  const lockedIds = new Set(defs.filter((col) => col.locked).map((col) => col.id));
  const fallback = defaultColumnLayout(family, options);

  const rawOrder = Array.isArray(rawLayout?.order) ? rawLayout.order : [];
  const seenOrder = new Set();
  const order = [];
  for (const id of rawOrder) {
    if (typeof id === 'string' && allowedIds.has(id) && !seenOrder.has(id)) {
      seenOrder.add(id);
      order.push(id);
    }
  }
  for (const col of defs) {
    if (!seenOrder.has(col.id)) order.push(col.id);
  }

  const rawVisible = Array.isArray(rawLayout?.visible) ? rawLayout.visible : fallback.visible;
  const visibleSet = new Set();
  for (const id of rawVisible) {
    if (typeof id === 'string' && allowedIds.has(id)) visibleSet.add(id);
  }
  for (const id of lockedIds) visibleSet.add(id);

  // Maintain visibility order aligned with column order.
  const visible = order.filter((id) => visibleSet.has(id));
  return { order, visible };
}

export function resolveVisibleColumns(family, layout, options) {
  const defs = columnsForFamily(family, options);
  const byId = new Map(defs.map((col) => [col.id, col]));
  const safe = sanitizeColumnLayout(family, layout, options);
  return safe.visible.map((id) => byId.get(id)).filter(Boolean);
}

export function toggleColumnVisibility(family, layout, columnId, options) {
  const defs = columnsForFamily(family, options);
  const target = defs.find((col) => col.id === columnId);
  if (!target || target.locked) return sanitizeColumnLayout(family, layout, options);
  const safe = sanitizeColumnLayout(family, layout, options);
  const nextVisible = safe.visible.includes(columnId)
    ? safe.visible.filter((id) => id !== columnId)
    : [...safe.visible, columnId];
  return sanitizeColumnLayout(family, { ...safe, visible: nextVisible }, options);
}

export function moveColumnInLayout(family, layout, columnId, delta, options) {
  const safe = sanitizeColumnLayout(family, layout, options);
  const index = safe.order.indexOf(columnId);
  const nextIndex = index + delta;
  if (index < 0 || nextIndex < 0 || nextIndex >= safe.order.length) return safe;
  const order = [...safe.order];
  const [moved] = order.splice(index, 1);
  order.splice(nextIndex, 0, moved);
  return sanitizeColumnLayout(family, { order, visible: safe.visible }, options);
}

const STORAGE_PREFIX = 'pyxis.home.resultColumns.v1.';

export function readColumnLayout(family, options, storage) {
  const targetStorage = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  if (!targetStorage || typeof targetStorage.getItem !== 'function') {
    return defaultColumnLayout(family, options);
  }
  try {
    const raw = targetStorage.getItem(`${STORAGE_PREFIX}${family}`);
    if (!raw) return defaultColumnLayout(family, options);
    return sanitizeColumnLayout(family, JSON.parse(raw), options);
  } catch {
    return defaultColumnLayout(family, options);
  }
}

export function writeColumnLayout(family, layout, options, storage) {
  const safe = sanitizeColumnLayout(family, layout, options);
  const targetStorage = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  if (!targetStorage || typeof targetStorage.setItem !== 'function') return safe;
  try {
    targetStorage.setItem(`${STORAGE_PREFIX}${family}`, JSON.stringify(safe));
  } catch {
    // Storage quota or restricted browser context — keep working in memory.
  }
  return safe;
}

/**
 * Numeric fields available for filtering, sorting, summary stats, and charts.
 * Owned tables keep Formula/MW/SMILES out of the table and report columns.
 */
const NUMERIC_FIELDS_BY_FAMILY = Object.freeze({
  [TABLE_FAMILIES.OWNED]: Object.freeze([
    { id: 'similarity', label: 'Similarity', unit: '', step: 0.05, decimals: 3, similarityOnly: true, requiresDescriptors: false },
    { id: 'tpsa', label: 'TPSA', unit: 'Å²', step: 5, decimals: 1, requiresDescriptors: true },
    { id: 'clogp', label: 'cLogP', unit: '', step: 0.5, decimals: 2, requiresDescriptors: true },
    { id: 'hbd', label: 'HBD', unit: '', step: 1, decimals: 0, integer: true, requiresDescriptors: true },
    { id: 'hba', label: 'HBA', unit: '', step: 1, decimals: 0, integer: true, requiresDescriptors: true },
    { id: 'rotatableBonds', label: 'Rotatable bonds', unit: '', step: 1, decimals: 0, integer: true, requiresDescriptors: true },
    { id: 'heavyAtoms', label: 'Heavy atoms', unit: '', step: 1, decimals: 0, integer: true, requiresDescriptors: true },
    { id: 'minPrice', label: 'Min. pack price', unit: 'currency', step: 25, decimals: 2, requiresDescriptors: false },
    { id: 'snapshotMg', label: 'Snapshot amount', unit: 'mg', step: 1, decimals: 2, requiresDescriptors: false },
    { id: 'leadTimeDays', label: 'Lead time', unit: 'days', step: 1, decimals: 0, requiresDescriptors: false },
  ]),
  [TABLE_FAMILIES.OPEN]: Object.freeze([
    { id: 'similarity', label: 'Similarity', unit: '', step: 0.05, decimals: 3, similarityOnly: true, requiresDescriptors: false },
    { id: 'tpsa', label: 'TPSA', unit: 'Å²', step: 5, decimals: 1, requiresDescriptors: true },
    { id: 'mw', label: 'MW', unit: 'Da', step: 10, decimals: 2, requiresDescriptors: true },
    { id: 'clogp', label: 'cLogP', unit: '', step: 0.5, decimals: 2, requiresDescriptors: true },
    { id: 'hbd', label: 'HBD', unit: '', step: 1, decimals: 0, integer: true, requiresDescriptors: true },
    { id: 'hba', label: 'HBA', unit: '', step: 1, decimals: 0, integer: true, requiresDescriptors: true },
    { id: 'rotatableBonds', label: 'Rotatable bonds', unit: '', step: 1, decimals: 0, integer: true, requiresDescriptors: true },
    { id: 'heavyAtoms', label: 'Heavy atoms', unit: '', step: 1, decimals: 0, integer: true, requiresDescriptors: true },
  ]),
  [TABLE_FAMILIES.CATALOG]: Object.freeze([
    { id: 'similarity', label: 'Similarity', unit: '', step: 0.05, decimals: 3, similarityOnly: true, requiresDescriptors: false },
    { id: 'mw', label: 'MW', unit: 'Da', step: 10, decimals: 2, requiresDescriptors: false },
    { id: 'availableMg', label: 'Available', unit: 'mg', step: 5, decimals: 2, requiresDescriptors: false },
    { id: 'price1mg', label: 'Price 1 mg', unit: 'USD', step: 10, decimals: 2, requiresDescriptors: false },
    { id: 'price5mg', label: 'Price 5 mg', unit: 'USD', step: 10, decimals: 2, requiresDescriptors: false },
    { id: 'price10mg', label: 'Price 10 mg', unit: 'USD', step: 10, decimals: 2, requiresDescriptors: false },
  ]),
});

export function numericFieldsForFamily(family, { searchType = 'similarity' } = {}) {
  const list = NUMERIC_FIELDS_BY_FAMILY[family] || NUMERIC_FIELDS_BY_FAMILY[TABLE_FAMILIES.OWNED];
  return list.filter((field) => !field.similarityOnly || searchType === 'similarity');
}

export function numericFieldById(family, fieldId, options) {
  return numericFieldsForFamily(family, options).find((field) => field.id === fieldId) || null;
}

export function numericFieldUnit(field, currency = 'usd') {
  if (!field || !field.unit) return '';
  if (field.unit === 'currency') return currency === 'eur' ? 'EUR' : 'USD';
  return field.unit;
}

export function formatNumericMetric(field, value, currency = 'usd') {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (!field) return Number(value.toFixed(2)).toString();
  if (field.unit === 'currency') {
    const symbol = currency === 'eur' ? '€' : '$';
    return `${symbol}${value.toFixed(2)}`;
  }
  const formatted = field.decimals === 0 ? String(Math.round(value)) : value.toFixed(field.decimals);
  return field.unit ? `${formatted} ${field.unit}` : formatted;
}

export function quickFilterPresets(family, { searchType = 'similarity' } = {}) {
  const presets = [];
  if (searchType === 'similarity') {
    presets.push({ id: 'high-sim', label: 'Similarity ≥ 0.80', field: 'similarity', min: '0.8', max: '' });
  }
  if (family === TABLE_FAMILIES.OWNED || family === TABLE_FAMILIES.OPEN) {
    presets.push(
      { id: 'cns-tpsa', label: 'TPSA ≤ 90 Å²', field: 'tpsa', min: '', max: '90' },
      { id: 'oral-tpsa', label: 'TPSA ≤ 140 Å²', field: 'tpsa', min: '', max: '140' },
      { id: 'clogp-5', label: 'cLogP ≤ 5', field: 'clogp', min: '', max: '5' },
    );
  }
  if (family === TABLE_FAMILIES.OWNED) {
    presets.push({ id: 'mg-5', label: 'Snapshot ≥ 5 mg', field: 'snapshotMg', min: '5', max: '' });
  }
  if (family === TABLE_FAMILIES.OPEN || family === TABLE_FAMILIES.CATALOG) {
    presets.push({ id: 'mw-500', label: 'MW ≤ 500 Da', field: 'mw', min: '', max: '500' });
  }
  return presets;
}
