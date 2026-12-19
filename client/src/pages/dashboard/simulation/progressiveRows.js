// Pure helpers for progressive batch rendering of large owned result lists.
// Rendering all rows at once creates thousands of DOM nodes and eager TPSA
// descriptor parses; rendering in batches keeps initial paint and scroll smooth
// while preserving the full list for selection, SMARTS, CSV export and order.

export const OWNED_RENDER_INITIAL_BATCH = 50;
export const OWNED_RENDER_STEP = 50;

/** Initial rendered count when a result list opens or resets. */
export function initialRenderedCount(total, batchSize = OWNED_RENDER_INITIAL_BATCH) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safeBatch = Math.max(1, Number(batchSize) || OWNED_RENDER_INITIAL_BATCH);
  return Math.min(safeTotal, safeBatch);
}

/** Reveal the next batch of rows, clamped to the total available rows. */
export function nextRenderedCount(current, total, step = OWNED_RENDER_STEP) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safeCurrent = Math.max(0, Number(current) || 0);
  const safeStep = Math.max(1, Number(step) || OWNED_RENDER_STEP);
  if (safeCurrent >= safeTotal) return safeTotal;
  return Math.min(safeTotal, safeCurrent + safeStep);
}

/** Keep the rendered count bounded after filtering or list replacement.
 * - Shrinks if total dropped below current.
 * - Restores at least one initial batch if total grew from 0 or current is
 *   below the initial batch (e.g. a small list became larger via Load more,
 *   or clearing a strict SMARTS filter).
 */
export function clampRenderedCount(current, total, batchSize = OWNED_RENDER_INITIAL_BATCH) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safeCurrent = Math.max(0, Number(current) || 0);
  const safeBatch = Math.max(1, Number(batchSize) || OWNED_RENDER_INITIAL_BATCH);
  if (safeTotal === 0) return 0;
  if (safeCurrent > safeTotal) return safeTotal;
  if (safeCurrent < Math.min(safeTotal, safeBatch)) return Math.min(safeTotal, safeBatch);
  return safeCurrent;
}

/** Decide whether a progressive scroll container is close enough to its bottom
 * to reveal the next batch of rows automatically.
 */
export function shouldRevealMoreOnScroll({ scrollTop, clientHeight, scrollHeight }, thresholdPx = 320) {
  if (!Number.isFinite(scrollTop) || !Number.isFinite(clientHeight) || !Number.isFinite(scrollHeight)) return false;
  if (clientHeight <= 0 || scrollHeight <= clientHeight) return false;
  return scrollTop + clientHeight >= scrollHeight - Math.max(0, thresholdPx);
}

/** Determine whether `previousRows` is an exact prefix of `nextRows`
 * (same length or appended pagination), preserving row identities and order.
 */
export function isPrefixOfResultList(previousRows, nextRows, identity) {
  if (!Array.isArray(previousRows) || !Array.isArray(nextRows)) return false;
  if (previousRows.length === 0 || nextRows.length < previousRows.length) return false;
  const lastIdx = previousRows.length - 1;
  const midIdx = lastIdx >> 1;
  return (
    identity(previousRows[0], 0) === identity(nextRows[0], 0)
    && identity(previousRows[midIdx], midIdx) === identity(nextRows[midIdx], midIdx)
    && identity(previousRows[lastIdx], lastIdx) === identity(nextRows[lastIdx], lastIdx)
  );
}

/** Determine whether a newly received result array is an append onto the
 * previous list (pagination) versus a fresh list (new search, reset, source
 * switch or filter/page-size change).
 */
export function isAppendedResultList(previousRows, nextRows, identity) {
  if (!Array.isArray(previousRows) || !Array.isArray(nextRows)) return false;
  if (previousRows.length === 0 || nextRows.length <= previousRows.length) return false;
  return isPrefixOfResultList(previousRows, nextRows, identity);
}

/**
 * Reconcile parent-cached ResultTables filter/sort state with the current
 * (topMolecules, visibleSmartsIndices) snapshot so Load more (append) or
 * SMARTS updates never briefly expose unfiltered/unsorted parent counts or CSV.
 */
export function resolveDisplayedResultView({
  resultViewState,
  topMolecules,
  visibleSmartsIndices,
  visibleSmartsIndexSet,
  searchSource,
  moleculeSelectionId,
}) {
  if (!Array.isArray(topMolecules) || topMolecules.length === 0) {
    return {
      indices: [],
      hasActiveFilter: false,
      hasActiveSort: false,
      syncing: false,
    };
  }
  if (
    resultViewState
    && resultViewState.rows === topMolecules
    && resultViewState.baseIndices === visibleSmartsIndices
  ) {
    return {
      indices: resultViewState.indices,
      hasActiveFilter: Boolean(resultViewState.hasActiveFilter),
      hasActiveSort: Boolean(resultViewState.hasActiveSort),
      syncing: Boolean(resultViewState.descriptorsLoading),
    };
  }
  const sameSource = !resultViewState?.searchSource || !searchSource || resultViewState.searchSource === searchSource;
  const hadActiveTransform = Boolean(
    resultViewState
    && sameSource
    && (resultViewState.hasActiveFilter || resultViewState.hasActiveSort),
  );
  if (hadActiveTransform) {
    const sameRows = resultViewState.rows === topMolecules;
    const prefixRows = !sameRows && isPrefixOfResultList(resultViewState.rows, topMolecules, moleculeSelectionId);
    if (sameRows || prefixRows) {
      const carried = [];
      const visibleSet = visibleSmartsIndexSet instanceof Set ? visibleSmartsIndexSet : new Set(visibleSmartsIndices);
      for (let i = 0; i < resultViewState.indices.length; i += 1) {
        const idx = resultViewState.indices[i];
        if (visibleSet.has(idx) && topMolecules[idx]) carried.push(idx);
      }
      return {
        indices: carried,
        hasActiveFilter: Boolean(resultViewState.hasActiveFilter),
        hasActiveSort: Boolean(resultViewState.hasActiveSort),
        syncing: true,
      };
    }
    return {
      indices: [],
      hasActiveFilter: Boolean(resultViewState.hasActiveFilter),
      hasActiveSort: Boolean(resultViewState.hasActiveSort),
      syncing: true,
    };
  }
  return {
    indices: visibleSmartsIndices,
    hasActiveFilter: false,
    hasActiveSort: false,
    syncing: false,
  };
}
