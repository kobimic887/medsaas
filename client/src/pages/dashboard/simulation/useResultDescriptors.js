import { useEffect, useMemo, useRef, useState } from 'react';
import { loadCompoundDescriptors, peekCompoundDescriptors } from '@/utils/compoundDescriptors';
import { rowSmiles } from './resultAnalytics';

// Hydrate RDKit descriptors across all loaded rows on demand (only when a user
// sorts/filters by a descriptor, enables a descriptor column, or opens charts or
// reports). Shares the global compoundDescriptors LRU cache and yields in short
// slices without inventing values when a structure fails to parse.
export function useResultDescriptors(topMolecules, indices, enabled) {
  const [revision, setRevision] = useState(0);
  const [progress, setProgress] = useState({ total: 0, resolved: 0, failed: 0, loading: false });
  const failedRef = useRef(new Set());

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

  // Reset failed-SMILES tracking when the result list changes so retries work cleanly.
  useEffect(() => {
    failedRef.current = new Set();
  }, [topMolecules]);

  useEffect(() => {
    if (!enabled || uniqueSmiles.length === 0) {
      setProgress((prev) => (prev.total === 0 && prev.resolved === 0 && prev.failed === 0 && !prev.loading
        ? prev
        : { total: 0, resolved: 0, failed: 0, loading: false }));
      return undefined;
    }

    const missing = [];
    let resolved = 0;
    let failed = 0;
    for (const smiles of uniqueSmiles) {
      if (peekCompoundDescriptors(smiles)) {
        resolved += 1;
      } else if (failedRef.current.has(smiles)) {
        failed += 1;
      } else {
        missing.push(smiles);
      }
    }

    const total = uniqueSmiles.length;
    if (missing.length === 0) {
      setProgress((prev) => (prev.total === total && prev.resolved === resolved && prev.failed === failed && !prev.loading
        ? prev
        : { total, resolved, failed, loading: false }));
      return undefined;
    }

    const controller = new AbortController();
    let cancelled = false;
    let flushTimer = null;
    let dirty = false;

    const flush = () => {
      flushTimer = null;
      if (cancelled || !dirty) return;
      dirty = false;
      setProgress({
        total,
        resolved,
        failed,
        loading: resolved + failed < total,
      });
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

    setProgress({ total, resolved, failed, loading: true });

    for (const smiles of missing) {
      loadCompoundDescriptors(smiles, undefined, { signal: controller.signal }).then(
        () => {
          if (cancelled) return;
          resolved += 1;
          scheduleFlush(resolved + failed >= total);
        },
        (error) => {
          if (cancelled || error?.name === 'AbortError') return;
          failedRef.current.add(smiles);
          failed += 1;
          scheduleFlush(resolved + failed >= total);
        },
      );
    }

    return () => {
      cancelled = true;
      if (flushTimer !== null) clearTimeout(flushTimer);
      controller.abort();
    };
  }, [enabled, uniqueSmiles]);

  // Build an immutable lookup Map from the shared cache for the current rows.
  // `revision` triggers a refresh after batched descriptor calculations finish.
  const bySmiles = useMemo(() => {
    void revision;
    const map = new Map();
    for (const smiles of uniqueSmiles) {
      const value = peekCompoundDescriptors(smiles);
      if (value) map.set(smiles, value);
    }
    return map;
  }, [uniqueSmiles, revision]);

  return {
    bySmiles,
    failedCount: progress.failed,
    pendingCount: Math.max(0, progress.total - progress.resolved - progress.failed),
    resolvedCount: progress.resolved,
    totalCount: progress.total,
    loading: progress.loading,
  };
}
