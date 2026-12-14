import { useEffect, useState } from 'react';
import { loadCompoundDescriptors, peekCompoundDescriptors } from '@/utils/compoundDescriptors';

function knownResult(smiles) {
  const values = peekCompoundDescriptors(smiles);
  return values ? { smiles, state: 'ready', ...values } : { smiles, state: 'loading' };
}

// Aborting on unmount lets a replaced result list drop its queued calculations.
function useCompoundDescriptors(smiles, enabled = true) {
  const [result, setResult] = useState(() => knownResult(smiles));
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    const publish = (next) => {
      if (controller.signal.aborted) return;
      setResult(previous => (previous.smiles === smiles && previous.state === next.state ? previous : next));
    };
    loadCompoundDescriptors(smiles, undefined, { signal: controller.signal }).then(
      values => publish({ smiles, state: 'ready', ...values }),
      () => publish({ smiles, state: 'error' }),
    );
    return () => controller.abort();
  }, [smiles, enabled]);
  return result.smiles === smiles ? result : knownResult(smiles);
}

export function CompoundDescriptorCells({ smiles }) {
  const current = useCompoundDescriptors(smiles);
  const title = current.state === 'error' ? 'Could not calculate from this exact SMILES' : 'Calculated locally from exact SMILES with RDKit; formula uses element totals, MW includes isotopic masses';
  return (
    <>
      <td className="p-2 text-xs whitespace-nowrap" title={title}>{current.state === 'ready' ? current.formula : current.state === 'loading' ? '…' : '—'}</td>
      <td className="p-2 text-xs whitespace-nowrap" title={title}>{current.state === 'ready' ? current.mw.toFixed(2) : current.state === 'loading' ? '…' : '—'}</td>
    </>
  );
}

// One topological polar surface area readout, calculated locally from the exact
// SMILES with browser RDKit (loaded on demand, shared cache with other cells).
export function PolarSurfaceValue({ smiles }) {
  const result = useCompoundDescriptors(smiles, Boolean(smiles));
  const current = !smiles || (result.state === 'ready' && !Number.isFinite(result.tpsa)) ? { state: 'error' } : result;
  if (current.state === 'ready') {
    return <span className="font-mono text-sm tabular-nums" title="Topological polar surface area (Ertl, N and O contributions), calculated with RDKit from the exact SMILES">{current.tpsa.toFixed(1)}</span>;
  }
  return <span className="text-slate-400" title={current.state === 'error' ? 'Could not calculate from this structure' : 'Calculating…'}>{current.state === 'loading' ? '…' : '—'}</span>;
}
