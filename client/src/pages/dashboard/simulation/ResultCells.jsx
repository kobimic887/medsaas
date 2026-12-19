import { useEffect, useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon, ArrowsUpDownIcon } from '@heroicons/react/24/outline';
import { loadCompoundDescriptors, peekCompoundDescriptors } from '@/utils/compoundDescriptors';
import { shopMoney } from '@/utils/compoundShop';
import { extractRowMinPackPrice, extractRowSnapshotMg, rowCollectionDisplay, rowCollectionKey } from './resultTableCore';

/**
 * Accessible table header row supporting configurable columns and 3-state sort
 * cycling (none -> defaultDir -> oppositeDir -> none).
 */
export function ConfigurableTableHead({
  columns,
  searchType,
  mixed = false,
  selectAllState,
  onSelectAll,
  selectAllLabel = 'Select all compounds',
  sort,
  onToggleSort,
}) {
  return (
    <tr>
      <th className="w-10 bg-white px-3 py-2.5 font-semibold dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            className="h-4 w-4 cursor-pointer accent-teal-700"
            aria-label={selectAllLabel}
            checked={selectAllState.checked}
            ref={(el) => {
              if (el) el.indeterminate = selectAllState.indeterminate;
            }}
            onChange={(e) => onSelectAll(e.target.checked)}
          />
        </div>
      </th>
      {columns.map((col) => {
        const label = col.id === 'id' && mixed
          ? 'IDNUMBER · collection'
          : col.id === 'similarity' && searchType !== 'similarity'
            ? 'Match'
            : col.label;
        const canSort = Boolean(col.sortable && col.sortField && !(col.id === 'similarity' && searchType !== 'similarity') && onToggleSort);
        const isActive = canSort && sort?.field === col.sortField && (sort.direction === 'asc' || sort.direction === 'desc');
        const ariaSort = !canSort ? undefined : isActive ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none';
        const alignClass = col.align === 'right' ? 'text-right' : 'text-left';

        return (
          <th
            key={col.id}
            scope="col"
            aria-sort={ariaSort}
            title={col.title}
            className={`${col.widthClass || ''} ${alignClass} bg-white px-3 py-2.5 font-semibold dark:bg-slate-900`}
          >
            {canSort ? (
              <button
                type="button"
                onClick={() => onToggleSort(col.sortField, col.defaultSortDir || 'asc')}
                className={`group inline-flex max-w-full items-center gap-1 rounded px-0.5 py-0.5 text-left uppercase tracking-wide transition-colors hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:hover:text-slate-50 ${col.align === 'right' ? 'flex-row-reverse' : ''} ${isActive ? 'text-teal-800 dark:text-brand-300' : 'text-slate-500 dark:text-slate-400'}`}
                aria-label={`Sort by ${label}${isActive ? ` (currently ${sort.direction === 'asc' ? 'ascending' : 'descending'})` : ''}`}
              >
                <span className="leading-tight">
                  {label}
                  {col.subLabel && (
                    <span className={`block text-[11px] font-normal ${col.subLabel === 'Å²' || col.subLabel === 'Da' ? 'normal-case' : ''}`}>
                      {col.subLabel}
                    </span>
                  )}
                </span>
                {isActive ? (
                  sort.direction === 'asc' ? (
                    <ArrowUpIcon className="h-3.5 w-3.5 shrink-0 text-teal-700 dark:text-brand-400" aria-hidden="true" />
                  ) : (
                    <ArrowDownIcon className="h-3.5 w-3.5 shrink-0 text-teal-700 dark:text-brand-400" aria-hidden="true" />
                  )
                ) : (
                  <ArrowsUpDownIcon className="h-3.5 w-3.5 shrink-0 opacity-40 transition-opacity group-hover:opacity-90" aria-hidden="true" />
                )}
              </button>
            ) : (
              <span>
                {label}
                {col.subLabel && (
                  <span className={`block text-xs font-normal ${col.subLabel === 'Å²' || col.subLabel === 'Da' ? 'normal-case' : ''}`}>
                    {col.subLabel}
                  </span>
                )}
              </span>
            )}
          </th>
        );
      })}
    </tr>
  );
}

function useCellDescriptor(smiles, preloaded, retryGeneration = 0) {
  const [state, setState] = useState(() => {
    const cached = preloaded || (smiles ? peekCompoundDescriptors(smiles) : null);
    return cached
      ? { smiles, retryGeneration, status: 'ready', values: cached }
      : { smiles, retryGeneration, status: smiles ? 'loading' : 'error', values: null };
  });

  useEffect(() => {
    if (!smiles) {
      setState({ smiles: '', retryGeneration, status: 'error', values: null });
      return undefined;
    }
    const known = preloaded || peekCompoundDescriptors(smiles);
    if (known) {
      setState({ smiles, retryGeneration, status: 'ready', values: known });
      return undefined;
    }
    setState((prev) => (
      prev.smiles === smiles && prev.retryGeneration === retryGeneration && prev.status === 'loading'
        ? prev
        : { smiles, retryGeneration, status: 'loading', values: null }
    ));
    const controller = new AbortController();
    loadCompoundDescriptors(smiles, undefined, { signal: controller.signal }).then(
      (values) => {
        if (!controller.signal.aborted) setState({ smiles, retryGeneration, status: 'ready', values });
      },
      () => {
        if (!controller.signal.aborted) setState({ smiles, retryGeneration, status: 'error', values: null });
      },
    );
    return () => controller.abort();
  }, [smiles, preloaded, retryGeneration]);

  if (preloaded) return { status: 'ready', values: preloaded };
  if (state.smiles === smiles && state.retryGeneration === retryGeneration) return state;
  const cached = smiles ? peekCompoundDescriptors(smiles) : null;
  return cached ? { status: 'ready', values: cached } : { status: smiles ? 'loading' : 'error', values: null };
}

/** Single locally computed RDKit descriptor readout (leaves unparseable blank/em-dash). */
export function DescriptorCellValue({ smiles, field, decimals = 2, descriptor, retryGeneration = 0 }) {
  const current = useCellDescriptor(smiles, descriptor, retryGeneration);
  if (current.status === 'loading') {
    return <span className="text-slate-400" title="Calculating locally with RDKit…">…</span>;
  }
  const value = current.values?.[field];
  if (field === 'formula') {
    return value
      ? <span className="font-mono text-xs text-slate-800 dark:text-slate-100">{value}</span>
      : <span className="text-slate-400" title="Unavailable for this structure">—</span>;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return <span className="text-slate-400" title="Unavailable for this structure">—</span>;
  }
  const text = decimals === 0 ? String(Math.round(value)) : value.toFixed(decimals);
  return <span className="font-mono text-xs tabular-nums text-slate-800 dark:text-slate-100">{text}</span>;
}

/** Renders optional configurable columns for Owned rows (never Formula/MW/SMILES). */
export function OwnedOptionalCell({ colId, mol, idx, currency, descriptor, smartsSnapshot, retryGeneration = 0 }) {
  switch (colId) {
    case 'collection': {
      const key = rowCollectionKey(mol);
      return (
        <td className="px-3 py-2.5 text-xs">
          <span className="inline-flex rounded-full bg-teal-50 px-2 py-0.5 font-medium text-teal-800 dark:bg-slate-800 dark:text-teal-300">
            {rowCollectionDisplay(key)}
          </span>
        </td>
      );
    }
    case 'snapshotMg': {
      const mg = extractRowSnapshotMg(mol);
      return (
        <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums" title="Dated snapshot quantity from the supplier export — not live availability">
          {mg === null ? <span className="text-slate-400">—</span> : `${Number(mg.toFixed(2))} mg`}
        </td>
      );
    }
    case 'minPrice': {
      const price = extractRowMinPackPrice(mol, currency);
      return (
        <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">
          {price === null ? <span className="text-slate-400">—</span> : shopMoney(Math.round(price * 100), currency)}
        </td>
      );
    }
    case 'clogp':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={mol.SMILES_STRING} field="clogp" decimals={2} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'hbd':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={mol.SMILES_STRING} field="hbd" decimals={0} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'hba':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={mol.SMILES_STRING} field="hba" decimals={0} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'rotatableBonds':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={mol.SMILES_STRING} field="rotatableBonds" decimals={0} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'heavyAtoms':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={mol.SMILES_STRING} field="heavyAtoms" decimals={0} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'smarts': {
      const entry = smartsSnapshot?.annotations?.[idx];
      if (!entry) return <td className="px-3 py-2.5 text-xs text-slate-400">—</td>;
      if (entry.state === 'unknown') {
        return <td className="px-3 py-2.5 text-xs text-amber-700 dark:text-amber-300">Unknown</td>;
      }
      if (entry.state === 'no-match') {
        return <td className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">0 matches</td>;
      }
      const labels = entry.patternIndices.map((i) => smartsSnapshot.patterns[i]?.label || `P${i + 1}`);
      return (
        <td className="px-3 py-2.5 text-xs text-violet-800 dark:text-violet-300" title={labels.join(', ')}>
          <span className="font-semibold">{labels.length}</span>
          <span className="ml-1 text-slate-600 dark:text-slate-300">{labels.slice(0, 2).join(', ')}{labels.length > 2 ? ` +${labels.length - 2}` : ''}</span>
        </td>
      );
    }
    default:
      return null;
  }
}

/** Renders optional configurable columns for ChEMBL Open rows. */
export function OpenOptionalCell({ colId, mol, descriptor, retryGeneration = 0 }) {
  const smiles = mol.SMILES_STRING || '';
  switch (colId) {
    case 'mw':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={smiles} field="mw" decimals={2} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'formula':
      return <td className="px-3 py-2.5"><DescriptorCellValue smiles={smiles} field="formula" descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'clogp':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={smiles} field="clogp" decimals={2} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'hbd':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={smiles} field="hbd" decimals={0} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'hba':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={smiles} field="hba" decimals={0} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'rotatableBonds':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={smiles} field="rotatableBonds" decimals={0} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'heavyAtoms':
      return <td className="px-3 py-2.5 text-right"><DescriptorCellValue smiles={smiles} field="heavyAtoms" decimals={0} descriptor={descriptor} retryGeneration={retryGeneration} /></td>;
    case 'inchiKey':
      return <td className="px-3 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-300">{mol.inchiKey || '—'}</td>;
    default:
      return null;
  }
}
