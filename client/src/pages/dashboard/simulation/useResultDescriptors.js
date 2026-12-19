import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DESCRIPTOR_ERROR_KINDS,
  classifyDescriptorError,
  clearDescriptorRuntimeError,
  getDescriptorCacheVersion,
  getDescriptorRuntimeError,
  loadCompoundDescriptors,
  peekCompoundDescriptors,
  subscribeDescriptorRuntimeStatus,
} from '../../../utils/compoundDescriptors.js';
import { rowSmiles } from './resultTableCore.js';

const EMPTY_DESCRIPTOR_MAP = new Map();
const EMPTY_STRING_SET = new Set();

// Hydrate RDKit descriptors across all loaded rows on demand (only when a user
// sorts/filters by a descriptor, enables a descriptor column, or opens charts or
// reports). Shares the global compoundDescriptors LRU cache and yields in short
// slices without inventing values when a structure fails to parse.
export function useResultDescriptors(topMolecules, indices, enabled, options = {}) {
  const loadRdkit = options?.loadRdkit;
  const [revision, setRevision] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  const [runtimeError, setRuntimeError] = useState(() => getDescriptorRuntimeError(loadRdkit));
  const failureStateRef = useRef({
    rows: topMolecules,
    invalid: new Set(),
    transientFailed: new Set(),
  });
  const renderedPendingRef = useRef(0);
  const syncedCacheVersionRef = useRef(0);

  const uniqueSmiles = useMemo(() => {
    const list = [];
    const seen = new Set();
    for (const idx of indices) {
      const smiles = rowSmiles(topMolecules[idx]);
      if (smiles && !seen.has(smiles)) {
        seen.add(smiles);
        list.push(smiles);
      }
    }
    return list;
  }, [topMolecules, indices]);

  // Mirror shared RDKit runtime-load status so even Table-only TPSA cell
  // failures surface a visible retry action and clear once RDKit recovers.
  useEffect(() => {
    setRuntimeError(getDescriptorRuntimeError(loadRdkit));
    return subscribeDescriptorRuntimeStatus((message) => {
      setRuntimeError(message);
    }, loadRdkit);
  }, [loadRdkit]);

  useEffect(() => {
    if (failureStateRef.current.rows !== topMolecules) {
      failureStateRef.current = {
        rows: topMolecules,
        invalid: new Set(),
        transientFailed: new Set(),
      };
    }

    if (!enabled || uniqueSmiles.length === 0) {
      return undefined;
    }

    const { invalid: invalidSet, transientFailed: transientFailedSet } = failureStateRef.current;
    const missing = [];
    for (const smiles of uniqueSmiles) {
      if (peekCompoundDescriptors(smiles)) continue;
      if (invalidSet.has(smiles)) continue;
      if (transientFailedSet.has(smiles)) continue;
      missing.push(smiles);
    }

    if (missing.length === 0) {
      if (renderedPendingRef.current > 0 || syncedCacheVersionRef.current !== getDescriptorCacheVersion()) {
        setRevision((count) => count + 1);
      }
      return undefined;
    }

    const controller = new AbortController();
    let cancelled = false;
    let flushTimer = null;
    let dirty = false;
    let remaining = missing.length;

    const flush = () => {
      flushTimer = null;
      if (cancelled || !dirty) return;
      dirty = false;
      setRevision((count) => count + 1);
    };

    const scheduleFlush = (immediate = false) => {
      dirty = true;
      if (immediate) {
        if (flushTimer !== null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        flush();
        return;
      }
      if (flushTimer === null) {
        flushTimer = setTimeout(flush, 60);
      }
    };

    for (const smiles of missing) {
      loadCompoundDescriptors(smiles, loadRdkit, { signal: controller.signal }).then(
        () => {
          if (cancelled) return;
          invalidSet.delete(smiles);
          transientFailedSet.delete(smiles);
          remaining -= 1;
          scheduleFlush(remaining <= 0);
        },
        (error) => {
          if (cancelled || error?.name === 'AbortError') return;
          if (classifyDescriptorError(error) === DESCRIPTOR_ERROR_KINDS.INVALID_STRUCTURE) {
            invalidSet.add(smiles);
          } else {
            transientFailedSet.add(smiles);
            setRuntimeError(error?.message || 'RDKit descriptor runtime could not be loaded.');
          }
          remaining -= 1;
          scheduleFlush(remaining <= 0);
        },
      );
    }

    return () => {
      cancelled = true;
      if (flushTimer !== null) clearTimeout(flushTimer);
      controller.abort();
    };
  }, [enabled, topMolecules, uniqueSmiles, retryToken, loadRdkit]);

  // Explicit user retry for transient RDKit runtime failures. Never auto-loops.
  const retry = useMemo(() => () => {
    failureStateRef.current = {
      rows: failureStateRef.current.rows,
      invalid: failureStateRef.current.invalid,
      transientFailed: new Set(),
    };
    clearDescriptorRuntimeError(loadRdkit);
    setRuntimeError('');
    setRetryToken((count) => count + 1);
  }, [loadRdkit]);

  // Synchronously derive resolved, failed, and pending state from the shared cache
  // and per-list failure sets. This keeps `loading` synchronously true on initial
  // enable and Load-more appends (before useEffect runs) so ResultTables' layout
  // effect never briefly reports `descriptorsLoading: false` and re-enables CSV.
  const isCurrentRows = failureStateRef.current.rows === topMolecules;
  const invalidSet = isCurrentRows ? failureStateRef.current.invalid : EMPTY_STRING_SET;
  const transientFailedSet = isCurrentRows ? failureStateRef.current.transientFailed : EMPTY_STRING_SET;
  const cacheVersion = enabled ? getDescriptorCacheVersion() : 0;

  const snapshot = useMemo(() => {
    void revision;
    void cacheVersion;
    void retryToken;
    if (!enabled || uniqueSmiles.length === 0) {
      return {
        bySmiles: EMPTY_DESCRIPTOR_MAP,
        totalCount: 0,
        resolvedCount: 0,
        invalidCount: 0,
        transientFailedCount: 0,
        pendingCount: 0,
      };
    }
    const bySmiles = new Map();
    let resolvedCount = 0;
    let invalidCount = 0;
    let transientFailedCount = 0;
    let pendingCount = 0;
    for (const smiles of uniqueSmiles) {
      const value = peekCompoundDescriptors(smiles);
      if (value) {
        bySmiles.set(smiles, value);
        resolvedCount += 1;
      } else if (invalidSet.has(smiles)) {
        invalidCount += 1;
      } else if (transientFailedSet.has(smiles)) {
        transientFailedCount += 1;
      } else {
        pendingCount += 1;
      }
    }
    syncedCacheVersionRef.current = getDescriptorCacheVersion();
    return {
      bySmiles,
      totalCount: uniqueSmiles.length,
      resolvedCount,
      invalidCount,
      transientFailedCount,
      pendingCount,
    };
  }, [enabled, uniqueSmiles, revision, cacheVersion, retryToken, invalidSet, transientFailedSet]);

  renderedPendingRef.current = snapshot.pendingCount;
  const loading = snapshot.pendingCount > 0;
  const failedCount = snapshot.invalidCount + snapshot.transientFailedCount;
  const hasRows = uniqueSmiles.length > 0;
  const effectiveRuntimeError = hasRows ? runtimeError : '';
  const canRetry = hasRows && !loading && (snapshot.transientFailedCount > 0 || Boolean(effectiveRuntimeError));

  return {
    bySmiles: snapshot.bySmiles,
    failedCount,
    invalidCount: snapshot.invalidCount,
    transientFailedCount: snapshot.transientFailedCount,
    pendingCount: snapshot.pendingCount,
    resolvedCount: snapshot.resolvedCount,
    totalCount: snapshot.totalCount,
    loading,
    runtimeError: effectiveRuntimeError,
    canRetry,
    retry,
    retryGeneration: retryToken,
  };
}
