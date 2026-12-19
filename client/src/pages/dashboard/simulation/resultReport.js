// Pure printable/exportable annotated report builder & serializers
// (HTML with embedded SVG charts, Markdown, and JSON) for Pyxis Home results.
//
// Invariants:
// - Owned reports strictly omit Formula, MW, and SMILES columns (AGENTS).
// - All user-entered strings (title, notes, project, author) and compound data
//   are strictly HTML-escaped; generated HTML contains zero <script> tags.
// - Unparseable/missing descriptors stay blank/dash — never invented.

import { shopMoney, shopUnitCents } from '../../../utils/compoundShop.js';
import { OWNED_SEARCH_MODES, isMultiSource } from '../../../utils/ownedSearch.js';
import {
  OWNED_FORBIDDEN_COLUMN_IDS,
  TABLE_FAMILIES,
  columnsForFamily,
  formatNumericMetric,
  numericFieldById,
  numericFieldUnit,
  numericFieldsForFamily,
  resolveVisibleColumns,
} from './resultTableColumns.js';
import {
  computeMetricStats,
  describeSearchSource,
  extractNumericField,
  extractRowMinPackPrice,
  extractRowSnapshotMg,
  rowCollectionDisplay,
  rowCollectionKey,
  rowDisplayCode,
  rowSmiles,
} from './resultAnalytics.js';

export { describeSearchSource };

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeMarkdownCell(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function describeSearchMode(searchType, ownedSearchSummary) {
  const mode = ownedSearchSummary?.mode || searchType || 'similarity';
  return OWNED_SEARCH_MODES.find((entry) => entry.value === mode)?.label || String(mode);
}

function describeRankingMethod({ searchSource, searchType, ownedSearchSummary, macrocycleResultMethodLabel, snapFpLabel, snapMetricLabel }) {
  if (ownedSearchSummary?.mode && ownedSearchSummary.mode !== 'similarity') {
    return `${describeSearchMode(searchType, ownedSearchSummary)} (exact / graph matching)`;
  }
  if (searchSource === 'open') return 'Local RDKit Morgan (r=2, 2048-bit, chirality off) Tanimoto';
  if (isMultiSource(searchSource)) return 'Morgan (ECFP4) binary Tanimoto (per-collection engines)';
  if (macrocycleResultMethodLabel && ['both', 'real', 'virtual'].includes(searchSource)) {
    return `${macrocycleResultMethodLabel} over Morgan (ECFP4)`;
  }
  if (searchSource === 'stock') {
    return `${snapFpLabel || 'Morgan (ECFP4)'} · ${snapMetricLabel || 'Tanimoto (binary)'}`;
  }
  return searchType === 'similarity' ? 'Similarity ranking' : describeSearchMode(searchType, ownedSearchSummary);
}

function formatFilterSummary(activeNumericFilters, family, searchType, currency) {
  if (!activeNumericFilters?.length) return 'None';
  return activeNumericFilters
    .map((filter) => {
      const field = numericFieldById(family, filter.fieldId, { searchType });
      const label = field?.label || filter.fieldId;
      const unit = numericFieldUnit(field, currency);
      const suffix = unit ? ` ${unit}` : '';
      let range = '';
      if (filter.min !== null && filter.max !== null) range = `${filter.min}–${filter.max}${suffix}`;
      else if (filter.min !== null) range = `≥ ${filter.min}${suffix}`;
      else if (filter.max !== null) range = `≤ ${filter.max}${suffix}`;
      return `${label} ${range}${filter.includeMissing ? ' (incl. missing)' : ''}`;
    })
    .join('; ');
}

function formatCellForColumn(mol, idx, colId, descriptor, { searchType, currency, smartsSnapshot }) {
  const smiles = rowSmiles(mol);
  const collection = rowCollectionKey(mol);
  switch (colId) {
    case 'rank':
      return String(Number.isInteger(mol.rank) ? mol.rank : idx + 1);
    case 'id':
      return rowDisplayCode(mol, idx);
    case 'collection':
      return rowCollectionDisplay(collection);
    case 'leadTime':
      return mol.snapshotLeadTime || '';
    case 'snapshotMg': {
      const mg = extractRowSnapshotMg(mol);
      return mg === null ? '' : `${Number(mg.toFixed(2))} mg`;
    }
    case 'minPrice': {
      const price = extractRowMinPackPrice(mol, currency);
      return price === null ? '' : shopMoney(Math.round(price * 100), currency);
    }
    case 'packs': {
      const packs = mol.shopOffer?.packs;
      if (!Array.isArray(packs) || packs.length === 0) return '';
      return packs
        .slice(0, 3)
        .map((pack) => `${pack.mg} mg (${shopMoney(shopUnitCents(pack, currency), currency)})`)
        .join(', ');
    }
    case 'tpsa':
      return Number.isFinite(descriptor?.tpsa) ? descriptor.tpsa.toFixed(1) : '';
    case 'clogp':
      return Number.isFinite(descriptor?.clogp) ? descriptor.clogp.toFixed(2) : '';
    case 'hbd':
      return Number.isFinite(descriptor?.hbd) ? String(descriptor.hbd) : '';
    case 'hba':
      return Number.isFinite(descriptor?.hba) ? String(descriptor.hba) : '';
    case 'rotatableBonds':
      return Number.isFinite(descriptor?.rotatableBonds) ? String(descriptor.rotatableBonds) : '';
    case 'heavyAtoms':
      return Number.isFinite(descriptor?.heavyAtoms) ? String(descriptor.heavyAtoms) : '';
    case 'mw': {
      const mw = mol.MW_STRUCTURE !== undefined ? Number(mol.MW_STRUCTURE) : descriptor?.mw;
      return Number.isFinite(mw) ? mw.toFixed(2) : '';
    }
    case 'formula':
      return String(mol.BRUTTO_FORMULA || descriptor?.formula || '');
    case 'smiles':
      return smiles;
    case 'inchi':
      return String(mol.INCHI || '');
    case 'inchiKey':
      return String(mol.INCHIKEY || mol.inchiKey || '');
    case 'iupac':
      return String(mol.IUPAC_NAME || '');
    case 'source':
      return String(mol.sourceLabel || 'ChEMBL');
    case 'availableMg':
      return Number.isFinite(Number(mol.AVAILABLE_MG)) ? Number(mol.AVAILABLE_MG).toFixed(2) : '';
    case 'price1mg':
      return Number.isFinite(Number(mol.PRICE_1MG)) ? `$${Number(mol.PRICE_1MG).toFixed(2)}` : '';
    case 'price5mg':
      return Number.isFinite(Number(mol.PRICE_5MG)) ? `$${Number(mol.PRICE_5MG).toFixed(2)}` : '';
    case 'price10mg':
      return Number.isFinite(Number(mol.PRICE_10MG)) ? `$${Number(mol.PRICE_10MG).toFixed(2)}` : '';
    case 'smarts': {
      const entry = smartsSnapshot?.annotations?.[idx];
      if (!entry) return '';
      if (entry.state === 'unknown') return 'Unknown (unparseable)';
      if (entry.state === 'no-match') return 'No match';
      return entry.patternIndices.map((i) => smartsSnapshot.patterns[i]?.label || `Pattern ${i + 1}`).join(', ');
    }
    case 'similarity':
      if (searchType !== 'similarity') return 'Match';
      return mol.SIMILARITY !== null && mol.SIMILARITY !== undefined && Number.isFinite(Number(mol.SIMILARITY))
        ? Number(mol.SIMILARITY).toFixed(3)
        : '';
    default:
      return '';
  }
}

/**
 * Build a complete, serializable report model for the current filtered results.
 */
export function buildReportModel({
  title = '',
  notes = '',
  project = '',
  author = '',
  topMolecules = [],
  filteredIndices = [],
  visibleSmartsIndices = [],
  selectedMolecules = new Set(),
  moleculeSelectionId,
  descriptorsBySmiles = null,
  columnLayout = null,
  tableFamily = TABLE_FAMILIES.OWNED,
  searchSource = 'stock',
  searchType = 'similarity',
  macrocycleLabel = '',
  macrocycleResultMethodLabel = '',
  snapFpLabel = '',
  snapMetricLabel = '',
  ownedSearchSummary = null,
  smartsSnapshot = null,
  activeNumericFilters = [],
  codeFilter = '',
  collectionFilter = null,
  sort = null,
  currency = 'usd',
  rdkitVersion = '',
  provenanceExtras = null,
  comparison = null,
  comparisonModeLabel = '',
  histogram = null,
  histogramField = null,
  scatter = null,
  scatterXField = null,
  scatterYField = null,
  rowLimit = null,
  generatedAt = new Date().toISOString(),
}) {
  const safeColumns = resolveVisibleColumns(tableFamily, columnLayout, { searchType }).filter((col) => {
    if (tableFamily === TABLE_FAMILIES.OWNED && OWNED_FORBIDDEN_COLUMN_IDS.has(col.id)) return false;
    return true;
  });

  const descriptorFor = (mol) => {
    if (!descriptorsBySmiles) return null;
    const smiles = rowSmiles(mol);
    if (!smiles) return null;
    return descriptorsBySmiles instanceof Map
      ? descriptorsBySmiles.get(smiles) || null
      : descriptorsBySmiles[smiles] || null;
  };

  const fields = numericFieldsForFamily(tableFamily, { searchType });
  const extractOpts = { currency, searchType, smartsSnapshot };
  const summaryStats = fields.map((field) => {
    const values = filteredIndices.map((idx) => {
      const mol = topMolecules[idx];
      return extractNumericField(mol, idx, field.id, descriptorFor(mol), extractOpts);
    });
    return {
      fieldId: field.id,
      label: field.label,
      unit: numericFieldUnit(field, currency),
      decimals: field.decimals ?? 2,
      stats: computeMetricStats(values),
    };
  });

  const selectedInFiltered = filteredIndices.reduce((count, idx) => {
    const id = typeof moleculeSelectionId === 'function' ? moleculeSelectionId(topMolecules[idx], idx) : `row-${idx}`;
    return count + (selectedMolecules?.has?.(id) ? 1 : 0);
  }, 0);

  const queryInputs = [];
  if (Array.isArray(ownedSearchSummary?.queries) && ownedSearchSummary.queries.length > 0) {
    for (const q of ownedSearchSummary.queries) {
      const text = String(q.input || q.query || '').trim();
      if (text) queryInputs.push(text);
    }
  } else if (Array.isArray(provenanceExtras?.queries) && provenanceExtras.queries.length > 0) {
    for (const q of provenanceExtras.queries) {
      const text = String(q || '').trim();
      if (text) queryInputs.push(text);
    }
  } else if (provenanceExtras?.query) {
    queryInputs.push(String(provenanceExtras.query).trim());
  }

  const sourceLabel = describeSearchSource(searchSource, macrocycleLabel);
  const modeLabel = describeSearchMode(searchType, ownedSearchSummary);
  const methodLabel = describeRankingMethod({
    searchSource,
    searchType,
    ownedSearchSummary,
    macrocycleResultMethodLabel,
    snapFpLabel,
    snapMetricLabel,
  });

  const allFamilyColumns = columnsForFamily(tableFamily, { searchType });
  const sortLabel = sort?.field && sort.direction
    ? `${(allFamilyColumns.find((c) => c.sortField === sort.field)?.label) || sort.field} (${sort.direction === 'asc' ? 'ascending' : 'descending'})`
    : 'Original search ranking';

  const openRetrievalLabel = searchSource === 'open' && typeof provenanceExtras?.openUseAi === 'boolean'
    ? (provenanceExtras.openUseAi
      ? (provenanceExtras.openInstruction ? `AI-assisted ChEMBL (${provenanceExtras.openInstruction})` : 'AI-assisted ChEMBL')
      : 'Deterministic ChEMBL (without AI)')
    : '';

  const smartsSummary = smartsSnapshot
    ? `${smartsSnapshot.patterns?.length || 0} pattern(s) · mode: ${smartsSnapshot.mode || 'annotate'} · ${(smartsSnapshot.annotations || []).filter((a) => a?.state === 'unknown').length} unknown`
    : 'None';

  const collectionFilterSummary = collectionFilter && collectionFilter.size > 0
    ? [...collectionFilter].map(rowCollectionDisplay).join(', ')
    : 'All loaded collections';

  const caveats = [];
  if (tableFamily === TABLE_FAMILIES.OWNED) {
    caveats.push('Export amounts and lead times are dated supplier snapshots, not live availability.');
    caveats.push('Owned result tables omit Formula, MW, and SMILES columns; descriptors are calculated locally from exact SMILES with RDKit (TPSA uses Ertl N/O default).');
  } else if (tableFamily === TABLE_FAMILIES.OPEN) {
    caveats.push('Attribution: ChEMBL / EMBL-EBI. Open compounds are discovery-only (not stocked or priced).');
  }
  caveats.push('Unparseable or missing properties remain blank and are never estimated.');

  const provenance = [
    { label: 'Product', value: 'Pyxis Discovery' },
    { label: 'Generated', value: generatedAt },
    { label: 'Collection', value: sourceLabel },
    { label: 'Search mode', value: modeLabel },
    { label: 'Ranking / method', value: methodLabel },
    ...(openRetrievalLabel ? [{ label: 'Retrieval mode', value: openRetrievalLabel }] : []),
    ...(queryInputs.length > 0 ? [{ label: queryInputs.length > 1 ? `Queries (${queryInputs.length})` : 'Query', value: queryInputs.join('; ') }] : []),
    ...(provenanceExtras?.similarityThreshold !== undefined && provenanceExtras?.similarityThreshold !== null && searchType === 'similarity'
      ? [{ label: 'Min. similarity threshold', value: Number(provenanceExtras.similarityThreshold).toFixed(2) }]
      : []),
    { label: 'Row counts', value: `${filteredIndices.length} reported · ${visibleSmartsIndices.length} after SMARTS · ${topMolecules.length} loaded · ${selectedInFiltered} selected in filtered view (${selectedMolecules?.size || 0} selected total)` },
    { label: 'Active numeric filters', value: formatFilterSummary(activeNumericFilters, tableFamily, searchType, currency) },
    ...(codeFilter.trim() ? [{ label: 'Compound code filter', value: codeFilter.trim() }] : []),
    { label: 'Collection filter', value: collectionFilterSummary },
    { label: 'SMARTS filter', value: smartsSummary },
    { label: 'Sort order', value: sortLabel },
    { label: 'Currency', value: currency.toUpperCase() },
    ...(rdkitVersion ? [{ label: 'RDKit engine', value: `RDKit ${rdkitVersion} (browser WASM)` }] : []),
  ];

  const allRows = filteredIndices.map((idx) => {
    const mol = topMolecules[idx];
    const id = typeof moleculeSelectionId === 'function' ? moleculeSelectionId(mol, idx) : `row-${idx}`;
    const descriptor = descriptorFor(mol);
    const cells = {};
    for (const col of safeColumns) {
      cells[col.id] = formatCellForColumn(mol, idx, col.id, descriptor, { searchType, currency, smartsSnapshot });
    }
    return {
      originalIndex: idx,
      selectionId: id,
      selected: Boolean(selectedMolecules?.has?.(id)),
      cells,
    };
  });

  const effectiveLimit = Number.isInteger(rowLimit) && rowLimit > 0 ? rowLimit : allRows.length;
  const tableRows = allRows.slice(0, effectiveLimit);

  const defaultTitle = `Pyxis Discovery — ${sourceLabel} ${modeLabel} Report`;

  return {
    title: String(title || '').trim() || defaultTitle,
    project: String(project || '').trim(),
    author: String(author || '').trim(),
    notes: String(notes || '').trim(),
    generatedAt,
    tableFamily,
    searchSource,
    searchType,
    currency,
    provenance,
    caveats,
    summaryStats,
    comparison: comparison ? { modeLabel: comparisonModeLabel, ...comparison } : null,
    histogram: histogram && histogramField ? { data: histogram, field: histogramField } : null,
    scatter: scatter && scatterXField && scatterYField ? { data: scatter, xField: scatterXField, yField: scatterYField } : null,
    columns: safeColumns.map((col) => ({
      id: col.id,
      label: col.id === 'similarity' && searchType !== 'similarity' ? 'Match' : col.label,
      subLabel: col.subLabel || '',
      align: col.align || 'left',
    })),
    tableRows,
    allRows,
    totalFilteredRows: allRows.length,
    truncatedTable: tableRows.length < allRows.length,
  };
}

/** Generate a static, XSS-safe inline SVG histogram for HTML/Print reports. */
export function buildReportHistogramSvg(histogram, field, currency = 'usd') {
  if (!histogram?.bins?.length || !field) return '';
  const cohorts = histogram.cohorts || [];
  const legendRows = Math.max(1, Math.ceil(cohorts.length / 2));
  const width = 520;
  const padLeft = 46;
  const padRight = 16;
  const padTop = 10 + legendRows * 14;
  const padBottom = 38;
  const plotH = 144;
  const height = padTop + plotH + padBottom;
  const plotW = width - padLeft - padRight;
  const multi = cohorts.length > 1;
  const maxVal = multi ? Math.max(histogram.maxPct, 1) : Math.max(histogram.maxCount, 1);
  const groupW = plotW / histogram.bins.length;
  const barGap = 2;
  const barW = Math.max(3, (groupW - barGap * 2) / Math.max(1, cohorts.length));

  const bars = [];
  histogram.bins.forEach((bin, binIdx) => {
    const x0 = padLeft + binIdx * groupW + barGap;
    cohorts.forEach((cohort, cIdx) => {
      const value = multi ? (bin.pcts?.[cohort.key] || 0) : (bin.counts?.[cohort.key] || 0);
      const h = (value / maxVal) * plotH;
      const y = padTop + plotH - h;
      const x = x0 + cIdx * barW;
      const color = escapeHtml(cohort.color || '#0f766e');
      bars.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, barW - 1).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="${color}" fill-opacity="${multi ? '0.78' : '0.88'}" rx="1.5" />`);
    });
  });

  const unit = numericFieldUnit(field, currency);
  const title = `${field.label}${unit ? ` (${unit})` : ''} distribution`;
  const minLabel = formatNumericMetric(field, histogram.min, currency);
  const maxLabel = formatNumericMetric(field, histogram.max, currency);
  const yAxisLabel = multi ? '% of cohort' : 'Compounds';

  const legend = cohorts.map((cohort, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const lx = padLeft + col * 230;
    const ly = 12 + row * 14;
    return (
      `<g transform="translate(${lx}, ${ly})">`
      + `<rect x="0" y="-8" width="9" height="9" rx="2" fill="${escapeHtml(cohort.color || '#0f766e')}" />`
      + `<text x="13" y="0" font-size="10" fill="#325852">${escapeHtml(cohort.label)} (n=${cohort.stats?.count ?? 0})</text>`
      + '</g>'
    );
  }).join('');

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}" style="width:100%;max-width:${width}px;height:auto;display:block;">`
    + `<title>${escapeHtml(title)}</title>`
    + legend
    + `<line x1="${padLeft}" y1="${padTop + plotH}" x2="${width - padRight}" y2="${padTop + plotH}" stroke="#93aeaa" stroke-width="1" />`
    + `<line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="#93aeaa" stroke-width="1" />`
    + bars.join('')
    + `<text x="${padLeft - 6}" y="${padTop + 8}" text-anchor="end" font-size="9" fill="#456f68">${multi ? `${Math.round(maxVal)}%` : Math.round(maxVal)}</text>`
    + `<text x="${padLeft - 6}" y="${padTop + plotH}" text-anchor="end" font-size="9" fill="#456f68">0</text>`
    + `<text x="${padLeft}" y="${height - 18}" text-anchor="start" font-size="9" fill="#456f68">${escapeHtml(minLabel)}</text>`
    + `<text x="${width - padRight}" y="${height - 18}" text-anchor="end" font-size="9" fill="#456f68">${escapeHtml(maxLabel)}</text>`
    + `<text x="${padLeft + plotW / 2}" y="${height - 4}" text-anchor="middle" font-size="10" font-weight="600" fill="#072824">${escapeHtml(field.label)}${unit ? ` (${escapeHtml(unit)})` : ''} · ${escapeHtml(yAxisLabel)}</text>`
    + '</svg>'
  );
}

/** Generate a static, XSS-safe inline SVG scatter plot for HTML/Print reports. */
export function buildReportScatterSvg(scatter, xField, yField, currency = 'usd') {
  if (!scatter?.points?.length || !scatter.xDomain || !scatter.yDomain || !xField || !yField) return '';
  const uniqueCohorts = [];
  const seenCohorts = new Set();
  for (const pt of scatter.points) {
    if (!seenCohorts.has(pt.cohortKey)) {
      seenCohorts.add(pt.cohortKey);
      uniqueCohorts.push({ label: pt.cohortLabel, color: pt.color });
    }
  }
  const legendRows = uniqueCohorts.length > 1 ? Math.ceil(uniqueCohorts.length / 2) : 0;
  const width = 520;
  const padLeft = 50;
  const padRight = 18;
  const padTop = legendRows > 0 ? 10 + legendRows * 14 : 18;
  const padBottom = 38;
  const plotH = 164;
  const height = padTop + plotH + padBottom;
  const plotW = width - padLeft - padRight;
  const [xLo, xHi] = scatter.xDomain;
  const [yLo, yHi] = scatter.yDomain;
  const sx = (v) => padLeft + ((v - xLo) / (xHi - xLo || 1)) * plotW;
  const sy = (v) => padTop + plotH - ((v - yLo) / (yHi - yLo || 1)) * plotH;

  // Cap plotted dots in print SVG to keep printed documents crisp and responsive.
  const plotted = scatter.points.slice(0, 1200);
  const circles = plotted.map((pt) => (
    `<circle cx="${sx(pt.x).toFixed(1)}" cy="${sy(pt.y).toFixed(1)}" r="${pt.selected ? '4' : '3'}" fill="${escapeHtml(pt.color || '#0f766e')}" fill-opacity="0.72" stroke="${pt.selected ? '#072824' : 'none'}" stroke-width="${pt.selected ? '1.2' : '0'}" />`
  )).join('');

  const legend = legendRows > 0 ? uniqueCohorts.map((cohort, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    return (
      `<g transform="translate(${padLeft + col * 230}, ${12 + row * 14})">`
      + `<circle cx="4" cy="-3" r="4" fill="${escapeHtml(cohort.color || '#0f766e')}" />`
      + `<text x="13" y="0" font-size="10" fill="#325852">${escapeHtml(cohort.label)}</text>`
      + '</g>'
    );
  }).join('') : '';

  const xUnit = numericFieldUnit(xField, currency);
  const yUnit = numericFieldUnit(yField, currency);
  const title = `${xField.label} vs ${yField.label} scatter plot`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}" style="width:100%;max-width:${width}px;height:auto;display:block;">`
    + `<title>${escapeHtml(title)}</title>`
    + legend
    + `<rect x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="#f8fbfa" stroke="#d5e2e0" stroke-width="1" />`
    + circles
    + `<text x="${padLeft - 6}" y="${padTop + 9}" text-anchor="end" font-size="9" fill="#456f68">${escapeHtml(yHi.toFixed(yField.decimals ?? 1))}</text>`
    + `<text x="${padLeft - 6}" y="${padTop + plotH}" text-anchor="end" font-size="9" fill="#456f68">${escapeHtml(yLo.toFixed(yField.decimals ?? 1))}</text>`
    + `<text x="${padLeft}" y="${height - 18}" text-anchor="start" font-size="9" fill="#456f68">${escapeHtml(xLo.toFixed(xField.decimals ?? 1))}</text>`
    + `<text x="${width - padRight}" y="${height - 18}" text-anchor="end" font-size="9" fill="#456f68">${escapeHtml(xHi.toFixed(xField.decimals ?? 1))}</text>`
    + `<text x="${padLeft + plotW / 2}" y="${height - 4}" text-anchor="middle" font-size="10" font-weight="600" fill="#072824">${escapeHtml(xField.label)}${xUnit ? ` (${escapeHtml(xUnit)})` : ''} vs ${escapeHtml(yField.label)}${yUnit ? ` (${escapeHtml(yUnit)})` : ''}</text>`
    + '</svg>'
  );
}

function fmtStat(value, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return decimals === 0 ? String(Math.round(value)) : value.toFixed(decimals);
}

function fmtDelta(value, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${decimals === 0 ? value.toFixed(1) : value.toFixed(decimals)}`;
}

/** Render a standalone, print-optimized, script-free HTML report document. */
export function renderReportHtml(model, options = {}) {
  const {
    includeProvenance = true,
    includeStats = true,
    includeComparison = true,
    includeCharts = true,
    includeTable = true,
  } = options;

  const metaBits = [
    model.project && `Project: ${model.project}`,
    model.author && `Prepared by: ${model.author}`,
    `Generated: ${model.generatedAt}`,
  ].filter(Boolean);

  const provenanceHtml = includeProvenance ? `
    <section class="card">
      <h2>Provenance &amp; Search Context</h2>
      <dl class="meta-grid">
        ${model.provenance.map((entry) => `<div><dt>${escapeHtml(entry.label)}</dt><dd>${escapeHtml(entry.value)}</dd></div>`).join('')}
      </dl>
      ${model.caveats.length > 0 ? `<ul class="caveats">${model.caveats.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>` : ''}
    </section>
  ` : '';

  const notesHtml = model.notes ? `
    <section class="card notes-card">
      <h2>Annotations &amp; Notes</h2>
      <p class="notes-body">${escapeHtml(model.notes).replace(/\r?\n/g, '<br />')}</p>
    </section>
  ` : '';

  const statsRows = model.summaryStats.filter((entry) => entry.stats.count > 0);
  const statsHtml = includeStats && statsRows.length > 0 ? `
    <section class="card">
      <h2>Filtered Dataset Summary (${model.totalFilteredRows} compounds)</h2>
      <table>
        <thead>
          <tr><th>Property</th><th class="num">Valid n</th><th class="num">Missing</th><th class="num">Min</th><th class="num">Median</th><th class="num">Mean</th><th class="num">P90</th><th class="num">Max</th></tr>
        </thead>
        <tbody>
          ${statsRows.map((entry) => `
            <tr>
              <td>${escapeHtml(entry.label)}${entry.unit ? ` <span class="muted">(${escapeHtml(entry.unit)})</span>` : ''}</td>
              <td class="num">${entry.stats.count}</td>
              <td class="num">${entry.stats.missing}</td>
              <td class="num">${escapeHtml(fmtStat(entry.stats.min, entry.decimals))}</td>
              <td class="num">${escapeHtml(fmtStat(entry.stats.median, entry.decimals))}</td>
              <td class="num">${escapeHtml(fmtStat(entry.stats.mean, entry.decimals))}</td>
              <td class="num">${escapeHtml(fmtStat(entry.stats.p90, entry.decimals))}</td>
              <td class="num">${escapeHtml(fmtStat(entry.stats.max, entry.decimals))}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>
  ` : '';

  const hasComparison = includeComparison && model.comparison && model.comparison.cohorts?.length >= 2;
  const comparisonHtml = hasComparison ? `
    <section class="card">
      <h2>Comparison · ${escapeHtml(model.comparison.modeLabel || 'Cohort comparison')}</h2>
      <div class="cohort-badges">
        ${model.comparison.cohorts.map((cohort) => `
          <span class="cohort-pill"><span class="swatch" style="background:${escapeHtml(cohort.color || '#0f766e')}"></span>${escapeHtml(cohort.label)} (n=${cohort.count})${cohort.provenance ? ` · ${escapeHtml(cohort.provenance)}` : ''}</span>
        `).join('')}
      </div>
      <table>
        <thead>
          <tr>
            <th>Property</th>
            ${model.comparison.cohorts.map((cohort) => `<th class="num">${escapeHtml(cohort.label)} mean (median)</th>`).join('')}
            ${model.comparison.cohorts.length === 2 ? '<th class="num">Δ Mean</th><th class="num">Δ Median</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${model.comparison.metrics.filter((m) => m.byCohort.some((c) => c.stats.count > 0)).map((metric) => `
            <tr>
              <td>${escapeHtml(metric.label)}${metric.unit ? ` <span class="muted">(${escapeHtml(metric.unit === 'currency' ? model.currency.toUpperCase() : metric.unit)})</span>` : ''}</td>
              ${metric.byCohort.map((c) => `<td class="num">${escapeHtml(fmtStat(c.stats.mean, metric.decimals))} <span class="muted">(${escapeHtml(fmtStat(c.stats.median, metric.decimals))})</span></td>`).join('')}
              ${model.comparison.cohorts.length === 2 ? `<td class="num">${escapeHtml(fmtDelta(metric.meanDelta, metric.decimals))}</td><td class="num">${escapeHtml(fmtDelta(metric.medianDelta, metric.decimals))}</td>` : ''}
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>
  ` : '';

  const histSvg = includeCharts && model.histogram ? buildReportHistogramSvg(model.histogram.data, model.histogram.field, model.currency) : '';
  const scatterSvg = includeCharts && model.scatter ? buildReportScatterSvg(model.scatter.data, model.scatter.xField, model.scatter.yField, model.currency) : '';
  const chartsHtml = (histSvg || scatterSvg) ? `
    <section class="card">
      <h2>Dataset Charts</h2>
      <div class="charts-grid">
        ${histSvg ? `<figure>${histSvg}</figure>` : ''}
        ${scatterSvg ? `<figure>${scatterSvg}</figure>` : ''}
      </div>
    </section>
  ` : '';

  const tableHtml = includeTable ? `
    <section class="card">
      <h2>Filtered Results (${model.tableRows.length}${model.truncatedTable ? ` of ${model.totalFilteredRows}` : ''} compounds)</h2>
      ${model.truncatedTable ? `<p class="muted">Showing the first ${model.tableRows.length} of ${model.totalFilteredRows} filtered rows for concise printing. Use CSV or JSON export for the full filtered set.</p>` : ''}
      <table>
        <thead>
          <tr>
            ${model.columns.map((col) => `<th class="${col.align === 'right' ? 'num' : ''}">${escapeHtml(col.label)}${col.subLabel ? ` <span class="muted">${escapeHtml(col.subLabel)}</span>` : ''}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${model.tableRows.map((row) => `
            <tr class="${row.selected ? 'selected-row' : ''}">
              ${model.columns.map((col) => `<td class="${col.align === 'right' ? 'num' : ''} ${col.id === 'id' || col.id === 'smiles' ? 'mono' : ''}">${escapeHtml(row.cells[col.id] || '—')}</td>`).join('')}
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>
  ` : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(model.title)}</title>
  <style>
    @page { margin: 14mm; size: auto; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #072824; background: #ffffff; line-height: 1.45; font-size: 12px; }
    header.report-header { border-bottom: 3px solid #b4b239; padding-bottom: 12px; margin-bottom: 18px; }
    .brand { font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: #0f766e; margin-bottom: 4px; }
    h1 { margin: 0 0 6px 0; font-size: 20px; color: #072824; }
    .submeta { color: #456f68; font-size: 11px; display: flex; flex-wrap: wrap; gap: 12px; }
    h2 { margin: 0 0 10px 0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: #0f766e; }
    section.card { border: 1px solid #d5e2e0; border-radius: 8px; padding: 14px; margin-bottom: 14px; break-inside: avoid-page; }
    section.notes-card { background: #fbfbef; border-color: #e2e1a4; }
    .notes-body { margin: 0; font-size: 12px; color: #072824; }
    dl.meta-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px 16px; margin: 0; }
    dl.meta-grid dt { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: #456f68; font-weight: 600; }
    dl.meta-grid dd { margin: 2px 0 0 0; font-size: 11.5px; color: #072824; word-break: break-word; }
    ul.caveats { margin: 10px 0 0 0; padding-left: 18px; color: #456f68; font-size: 10.5px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    thead { display: table-header-group; }
    th, td { border-bottom: 1px solid #dde8e6; padding: 5px 7px; text-align: left; vertical-align: top; }
    th { background: #f0f5f4; color: #325852; font-weight: 600; font-size: 10px; text-transform: uppercase; letter-spacing: 0.03em; }
    th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
    td.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
    tr.selected-row td { background: #f2f7ed; }
    .muted { color: #456f68; font-weight: 400; }
    .cohort-badges { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
    .cohort-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border-radius: 999px; background: #f0f5f4; font-size: 11px; }
    .swatch { display: inline-block; width: 9px; height: 9px; border-radius: 2px; }
    .charts-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; }
    figure { margin: 0; }
    @media print {
      body { padding: 0; }
      section.card { break-inside: auto; }
      tr { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <header class="report-header">
    <div class="brand">Pyxis Discovery · Annotated Results Report</div>
    <h1>${escapeHtml(model.title)}</h1>
    <div class="submeta">${metaBits.map((bit) => `<span>${escapeHtml(bit)}</span>`).join('')}</div>
  </header>
  ${notesHtml}
  ${provenanceHtml}
  ${statsHtml}
  ${comparisonHtml}
  ${chartsHtml}
  ${tableHtml}
</body>
</html>`;
}

/** Render a clean Markdown report for ELNs, PRs, or research wikis. */
export function renderReportMarkdown(model) {
  const lines = [`# ${model.title}`, ''];
  if (model.project) lines.push(`- **Project / target:** ${model.project}`);
  if (model.author) lines.push(`- **Prepared by:** ${model.author}`);
  lines.push(`- **Generated:** ${model.generatedAt}`, '');

  if (model.notes) {
    lines.push('## Notes', '');
    for (const line of model.notes.split(/\r?\n/)) {
      lines.push(`> ${line}`);
    }
    lines.push('');
  }

  lines.push('## Provenance', '');
  for (const entry of model.provenance) {
    lines.push(`- **${entry.label}:** ${entry.value}`);
  }
  if (model.caveats.length > 0) {
    lines.push('', '### Caveats', '');
    for (const caveat of model.caveats) lines.push(`- ${caveat}`);
  }
  lines.push('');

  const statsRows = model.summaryStats.filter((entry) => entry.stats.count > 0);
  if (statsRows.length > 0) {
    lines.push(`## Summary Statistics (${model.totalFilteredRows} filtered rows)`, '');
    lines.push('| Property | Valid n | Missing | Min | Median | Mean | P90 | Max |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const entry of statsRows) {
      const name = entry.unit ? `${entry.label} (${entry.unit})` : entry.label;
      lines.push(`| ${escapeMarkdownCell(name)} | ${entry.stats.count} | ${entry.stats.missing} | ${fmtStat(entry.stats.min, entry.decimals)} | ${fmtStat(entry.stats.median, entry.decimals)} | ${fmtStat(entry.stats.mean, entry.decimals)} | ${fmtStat(entry.stats.p90, entry.decimals)} | ${fmtStat(entry.stats.max, entry.decimals)} |`);
    }
    lines.push('');
  }

  if (model.comparison && model.comparison.cohorts?.length >= 2) {
    lines.push(`## Comparison (${model.comparison.modeLabel || 'Cohorts'})`, '');
    for (const cohort of model.comparison.cohorts) {
      lines.push(`- **${cohort.label}:** n=${cohort.count}${cohort.provenance ? ` (${cohort.provenance})` : ''}`);
    }
    lines.push('');
    const header = ['Property', ...model.comparison.cohorts.map((c) => `${c.label} mean (median)`), ...(model.comparison.cohorts.length === 2 ? ['Δ Mean', 'Δ Median'] : [])];
    lines.push(`| ${header.map(escapeMarkdownCell).join(' | ')} |`);
    lines.push(`| ${header.map((_, i) => (i === 0 ? '---' : '---:')).join(' | ')} |`);
    for (const metric of model.comparison.metrics.filter((m) => m.byCohort.some((c) => c.stats.count > 0))) {
      const cells = [
        metric.unit ? `${metric.label} (${metric.unit === 'currency' ? model.currency.toUpperCase() : metric.unit})` : metric.label,
        ...metric.byCohort.map((c) => `${fmtStat(c.stats.mean, metric.decimals)} (${fmtStat(c.stats.median, metric.decimals)})`),
        ...(model.comparison.cohorts.length === 2 ? [fmtDelta(metric.meanDelta, metric.decimals), fmtDelta(metric.medianDelta, metric.decimals)] : []),
      ];
      lines.push(`| ${cells.map(escapeMarkdownCell).join(' | ')} |`);
    }
    lines.push('');
  }

  lines.push(`## Filtered Results (${model.allRows.length} compounds)`, '');
  lines.push(`| ${model.columns.map((c) => escapeMarkdownCell(c.label)).join(' | ')} |`);
  lines.push(`| ${model.columns.map((c) => (c.align === 'right' ? '---:' : '---')).join(' | ')} |`);
  for (const row of model.allRows) {
    lines.push(`| ${model.columns.map((c) => escapeMarkdownCell(row.cells[c.id] || '—')).join(' | ')} |`);
  }
  lines.push('');
  return lines.join('\n');
}

/** Render a structured machine-readable JSON export of the annotated report. */
export function renderReportJson(model) {
  return JSON.stringify({
    schema: 'pyxis.discovery.results-report.v1',
    title: model.title,
    project: model.project || null,
    author: model.author || null,
    notes: model.notes || '',
    generatedAt: model.generatedAt,
    tableFamily: model.tableFamily,
    searchSource: model.searchSource,
    searchType: model.searchType,
    currency: model.currency,
    provenance: model.provenance,
    caveats: model.caveats,
    summaryStats: model.summaryStats,
    comparison: model.comparison,
    columns: model.columns,
    totalFilteredRows: model.totalFilteredRows,
    rows: model.allRows,
  }, null, 2);
}
