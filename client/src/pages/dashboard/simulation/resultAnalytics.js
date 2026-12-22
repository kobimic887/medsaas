// Compatibility barrel re-exporting table-core helpers (resultTableCore.js) and
// lazy chart/comparison/stats helpers (resultChartData.js). Table-only modules
// import directly from ./resultTableCore.js so chart-only code stays deferred.

export {
  baselineOwnerKey,
  describeSearchSource,
  extractNumericField,
  extractRowMinPackPrice,
  extractRowSnapshotMg,
  extractSortValue,
  codesNotLoaded,
  filterAndSortIndices,
  listActiveNumericFilters,
  parseLeadTimeDays,
  parseNumericFilterBound,
  readPinnedBaseline,
  rowCollectionDisplay,
  rowCollectionKey,
  rowDisplayCode,
  rowSmiles,
  writePinnedBaseline,
} from './resultTableCore.js';

export {
  COHORT_PALETTE,
  buildChartItems,
  buildComparisonSummary,
  buildComparisonViewModel,
  buildMultiCohortHistogram,
  buildScatterDataset,
  computeMetricStats,
  createBaselineSnapshot,
  resolveChartFieldIds,
} from './resultChartData.js';
