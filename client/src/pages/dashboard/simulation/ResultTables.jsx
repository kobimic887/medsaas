import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EyeIcon } from '@heroicons/react/24/outline';
import { ShoppingCartIcon } from '@heroicons/react/24/solid';
import { PolarSurfaceValue } from '@/components/CompoundDescriptorCells';
import { MoleculePreviewTooltip, useStructurePreview } from '@/components/MoleculePreview';
import { SmartsAnnotation } from '@/components/MultiSmartsFilter';
import { copyToClipboard } from '@/utils/copyToClipboard';
import { OWNED_SEARCH_MODES, collectionLabel, collectionsForSource, isMultiSource } from '@/utils/ownedSearch';
import { offerSelectionKey } from '@/utils/compoundSelection';
import { addShopPack, cartLineKey, isOwnedCartItem, readShopCart, shopCurrency, shopMoney, shopUnitCents, writeShopCart } from '@/utils/compoundShop';
import {
  OWNED_RENDER_INITIAL_BATCH,
  OWNED_RENDER_STEP,
  clampRenderedCount,
  initialRenderedCount,
  nextRenderedCount,
  shouldRevealMoreOnScroll,
} from './progressiveRows';
import {
  COHORT_PALETTE,
  buildChartItems,
  buildComparisonSummary,
  buildMultiCohortHistogram,
  buildScatterDataset,
  createBaselineSnapshot,
  describeSearchSource,
  filterAndSortIndices,
  readPinnedBaseline,
  rowSmiles,
  writePinnedBaseline,
} from './resultAnalytics';
import {
  TABLE_FAMILIES,
  defaultColumnLayout,
  moveColumnInLayout,
  numericFieldById,
  numericFieldUnit,
  numericFieldsForFamily,
  readColumnLayout,
  resolveVisibleColumns,
  sanitizeColumnLayout,
  tableFamilyForSource,
  toggleColumnVisibility,
  writeColumnLayout,
} from './resultTableColumns';
import { useResultDescriptors } from './useResultDescriptors';
import { ConfigurableTableHead, OpenOptionalCell, OwnedOptionalCell } from './ResultCells';
import { ResultToolbar } from './ResultToolbar';
import './resultViews.css';

const LazyResultCharts = lazy(() => import('./ResultCharts'));
const LazyResultReportModal = lazy(() => import('./ResultReportModal'));

const DEFAULT_OWNED_COLUMN_IDS = Object.freeze(['rank', 'id', 'leadTime', 'packs', 'tpsa', 'similarity']);
const DEFAULT_OPEN_COLUMN_IDS = Object.freeze(['rank', 'similarity', 'id', 'smiles', 'tpsa', 'source']);
const DEFAULT_CATALOG_COLUMN_IDS = Object.freeze([
  'rank', 'similarity', 'id', 'iupac', 'smiles', 'inchi', 'inchiKey',
  'formula', 'mw', 'availableMg', 'price1mg', 'price5mg', 'price10mg',
]);
const DESCRIPTOR_SORT_FIELDS = new Set(['tpsa', 'clogp', 'hbd', 'hba', 'rotatableBonds', 'heavyAtoms', 'mw', 'formula']);
const OPTIONAL_DESCRIPTOR_COLUMNS = new Set(['clogp', 'hbd', 'hba', 'rotatableBonds', 'heavyAtoms', 'mw', 'formula']);

function EmptyFilteredBanner({ message, onClearFilters }) {
  if (!message) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/90 px-4 py-6 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
      <span>{message}</span>
      {typeof onClearFilters === 'function' && (
        <button
          type="button"
          onClick={onClearFilters}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        >
          Clear numeric filters
        </button>
      )}
    </div>
  );
}

// Small score readout with a proportional bar, so a ranked column reads at a glance.
function SimilarityScore({ value }) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return <span className="text-slate-400">—</span>;
  const score = Number(value);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-50">{score.toFixed(3)}</span>
      <span aria-hidden="true" className="block h-1 w-12 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
        <span className="block h-full rounded-full bg-brand-500" style={{ width: `${Math.max(0, Math.min(1, score)) * 100}%` }} />
      </span>
    </span>
  );
}

function CompoundShopPacks({ offer, onAdded, amountMg, onPackChange }) {
  const [error, setError] = useState('');
  const [addCount, setAddCount] = useState(0);
  const [justAdded, setJustAdded] = useState(false);
  const packs = offer?.packs || [];
  const selected = packs.find((pack) => pack.mg === amountMg) || packs[0];
  const currency = shopCurrency();
  // Flash the button after each successful add; re-adding restarts the flash.
  useEffect(() => {
    if (!addCount) return undefined;
    setJustAdded(true);
    const timer = setTimeout(() => setJustAdded(false), 2200);
    return () => clearTimeout(timer);
  }, [addCount]);
  if (!offer?.token || !selected) return <span className="text-xs text-slate-500 dark:text-slate-400">No purchase offer available</span>;
  return (
    <div className="min-w-[14rem] space-y-1 text-xs tabular-nums">
      <div className="flex items-center gap-2">
        <label className="min-w-0 flex-1">
          <span className="sr-only">Pack size for {offer.code}</span>
          <select aria-label={`Pack size for ${offer.code}`} value={selected.mg} onChange={(event) => { onPackChange(Number(event.target.value)); setError(''); }} className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:text-slate-50">
            {packs.map((pack) => <option key={pack.mg} value={pack.mg}>{pack.mg} mg · {shopMoney(shopUnitCents(pack, currency), currency)}</option>)}
          </select>
        </label>
        <button type="button" className={`h-8 shrink-0 rounded-lg px-3 font-semibold text-white transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 ${justAdded ? 'bg-green-600' : 'bg-teal-700 hover:bg-teal-800'}`} onClick={() => {
          try {
            const nextItems = addShopPack(readShopCart(localStorage), offer, selected.mg);
            writeShopCart(localStorage, nextItems);
            window.dispatchEvent(new Event('cartUpdated'));
            setError('');
            setAddCount((count) => count + 1);
            const line = nextItems.find((item) => isOwnedCartItem(item) && cartLineKey(item) === `${offer.source}:${offer.rowId}:${selected.mg}`);
            const quantity = line?.quantity || 1;
            onAdded(quantity > 1 ? `Added another ${selected.mg} mg pack of ${offer.code} — ${quantity} in cart` : `Added ${selected.mg} mg of ${offer.code} to cart`);
          } catch (error) { setError(error.message); }
        }}>{justAdded ? '✓ Added to cart' : 'Add to cart'}</button>
      </div>
      {currency === 'usd' && <div className="text-slate-500 dark:text-slate-400">{shopMoney(shopUnitCents(selected, 'eur'), 'eur')} · shipping included</div>}
      {error && <p role="alert" className="max-w-xs text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}

// Snapshot quantities arrive as float32 (92.099998); show them to 0.01 mg.
const formatSnapshotMg = (value) => {
  const amount = parseFloat(value);
  return Number.isFinite(amount) ? `${parseFloat(amount.toFixed(2))} mg` : 'N/A';
};

// Keep the row's inputs local to that compound. Passing the whole selection,
// pack map or preview would invalidate every row on each interaction.
export const OwnedResultRow = memo(function OwnedResultRow({
  mol, idx, code, mixed, checked, expanded, amountMg, searchType, smartsSnapshot,
  handleCheckboxChange, structurePreviewTrigger, showMessage, onSelectPack,
  visibleColumns, currency, descriptor,
}) {
  const collection = mol.isStockRow ? 'stock' : mol.macrocycleSource;
  const madeToOrder = collection === 'virtual' || collection === 'smallvirtual';
  const amount = mol.isStockRow
    ? (mol.STOCK_MG === null ? '—' : formatSnapshotMg(mol.STOCK_MG))
    : [mol.snapshotMg && `${mol.snapshotMg} mg`, mol.snapshotUm && `${mol.snapshotUm} µmol`].filter(Boolean).join(' · ');
  const label = mixed ? collectionLabel(collection) : collection === 'real' ? 'Real RPX' : 'Virtual VPX';
  const note = mixed || mol.isStockRow ? 'snapshot' : collection === 'real' ? 'stock unverified' : 'virtual';
  const packOfferKey = mol.shopOffer ? offerSelectionKey(mol.shopOffer) : '';
  const handlePackChange = useCallback((mg) => {
    if (packOfferKey) onSelectPack(packOfferKey, mg);
  }, [onSelectPack, packOfferKey]);
  const columnIds = visibleColumns ? visibleColumns.map((col) => col.id) : DEFAULT_OWNED_COLUMN_IDS;
  const activeCurrency = currency || shopCurrency();

  const renderCell = (colId) => {
    switch (colId) {
      case 'rank':
        return <td key="rank" className="px-3 py-2.5 tabular-nums">{idx + 1}</td>;
      case 'id':
        return (
          <td key="id" className="px-3 py-2.5 text-xs">
            <button type="button" className="font-mono text-sm font-semibold break-all text-slate-900 underline decoration-slate-300 decoration-dotted underline-offset-4 hover:decoration-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-slate-50 dark:decoration-slate-500 dark:hover:decoration-slate-50"
              title={code} aria-label={`Preview ${code}`} {...structurePreviewTrigger(mol.SMILES_STRING, code, { expanded })}>
              {code}
            </button>
            {mol.matchedQueryIndices?.length > 0 && <div className="mt-1 text-xs text-teal-700 dark:text-teal-300">Queries {mol.matchedQueryIndices.map((index) => index + 1).join(', ')}</div>}
            <SmartsAnnotation result={smartsSnapshot} index={idx} />
            {(mixed || !mol.isStockRow) && <div className="mt-1 text-xs font-medium text-teal-700 dark:text-teal-300">{label}</div>}
            <div className="mt-0.5 text-slate-500 dark:text-slate-400" title={mol.isStockRow ? "Dated snapshot quantity from the supplier export — not live availability" : "Dated supplier export; amount and lead time are unverified now"}>
              {mixed && madeToOrder ? 'made to order' : `${amount || 'No export amount'} · ${note}`}
            </div>
          </td>
        );
      case 'leadTime':
        return <td key="leadTime" className="px-3 py-2.5 text-xs" title="Dated supplier export lead time; unverified now">{mol.snapshotLeadTime || '—'}</td>;
      case 'packs':
        return (
          <td key="packs" className="px-3 py-2.5">
            <CompoundShopPacks offer={mol.shopOffer} onAdded={showMessage} amountMg={amountMg}
              onPackChange={handlePackChange} />
          </td>
        );
      case 'tpsa':
        return <td key="tpsa" className="px-3 py-2.5"><PolarSurfaceValue smiles={mol.SMILES_STRING} /></td>;
      case 'similarity':
        return (
          <td key="similarity" className="px-3 py-2.5" title={mol.SIMILARITY == null ? undefined : `Similarity: ${mol.SIMILARITY}`}>
            {searchType !== 'similarity' ? <span className="font-semibold text-green-600 dark:text-green-400">✓</span> : <SimilarityScore value={mol.SIMILARITY} />}
          </td>
        );
      default:
        return (
          <OwnedOptionalCell
            key={colId}
            colId={colId}
            mol={mol}
            idx={idx}
            currency={activeCurrency}
            descriptor={descriptor}
            smartsSnapshot={smartsSnapshot}
          />
        );
    }
  };

  return (
    <tr className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
      <td className="px-3 py-2.5">
        <input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label={`Select ${code}`}
          checked={checked} onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)} />
      </td>
      {columnIds.map(renderCell)}
    </tr>
  );
});

function ResultsFrame({ children, frameRef, onScroll }) {
  return (
    <div
      ref={frameRef}
      onScroll={onScroll}
      className="mb-4 max-h-[min(70vh,44rem)] overflow-auto rounded-xl border border-slate-200 bg-white text-blue-gray-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
    >
      {children}
    </div>
  );
}

// Quiet bottom sentinel for progressive row rendering: reveals the next batch
// automatically when scrolled near the bottom, and offers an accessible
// keyboard button when rows remain. Never rendered for small lists.
function ProgressiveRowsFooter({ renderedCount, totalCount, onRevealMore, sentinelRef }) {
  const remaining = Math.max(0, totalCount - renderedCount);
  if (remaining === 0) return null;
  const nextStep = Math.min(remaining, OWNED_RENDER_STEP);
  return (
    <div
      ref={sentinelRef}
      className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/80 px-4 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/80 dark:text-slate-300"
    >
      <span>Showing {renderedCount} of {totalCount} loaded rows</span>
      <button
        type="button"
        onClick={onRevealMore}
        className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 transition-colors hover:border-slate-400 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:border-slate-500"
      >
        Show {nextStep} more rows
      </button>
    </div>
  );
}

export function OwnedResults({
  getSelectAllState, handleSelectAll, searchType, searchSource, ownedSearchSummary,
  macrocycleResultMethodLabel, snapFpLabel, snapMetricLabel, renderOwnedRows, macrocycleLabel,
  renderedCount = 0, totalCount = 0, onRevealMore, active = true, scrollResetKey = 0,
  visibleColumns = null, sort = null, onToggleSort = null, emptyFilteredMessage = '', onClearFilters = null,
}) {
  const selectAllState = getSelectAllState();
  const frameRef = useRef(null);
  const sentinelRef = useRef(null);
  const hasMoreToRender = totalCount > renderedCount && typeof onRevealMore === 'function';

  // Reset internal table scroll position when a brand-new list starts.
  useEffect(() => {
    if (frameRef.current) frameRef.current.scrollTop = 0;
  }, [scrollResetKey]);

  // Auto-reveal the next batch when the scroll frame reaches near the bottom.
  // Use IntersectionObserver with a scroll fallback so both smooth scrolling
  // and programmatic scroll jumps work, while staying inert when Home is hidden.
  useEffect(() => {
    if (!active || !hasMoreToRender) return undefined;
    const root = frameRef.current;
    const sentinel = sentinelRef.current;
    if (!root || !sentinel || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onRevealMore();
      },
      { root, rootMargin: '0px 0px 320px 0px', threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, hasMoreToRender, onRevealMore, renderedCount]);

  // Fallback scroll check for environments without IntersectionObserver or fast
  // programmatic scroll jumps inside the results frame.
  const handleFrameScroll = useCallback((event) => {
    if (!active || !hasMoreToRender) return;
    if (shouldRevealMoreOnScroll(event.currentTarget)) onRevealMore();
  }, [active, hasMoreToRender, onRevealMore]);

  const footer = hasMoreToRender ? (
    <ProgressiveRowsFooter
      renderedCount={renderedCount}
      totalCount={totalCount}
      onRevealMore={onRevealMore}
      sentinelRef={sentinelRef}
    />
  ) : null;

  const emptyBanner = totalCount === 0 && emptyFilteredMessage ? (
    <EmptyFilteredBanner message={emptyFilteredMessage} onClearFilters={onClearFilters} />
  ) : null;

  const multiTableHead = visibleColumns ? (
    <ConfigurableTableHead
      columns={visibleColumns}
      searchType={searchType}
      mixed
      selectAllState={selectAllState}
      onSelectAll={handleSelectAll}
      selectAllLabel="Select all compounds"
      sort={sort}
      onToggleSort={onToggleSort}
    />
  ) : (
    <tr>
      <th className="w-10 px-3 py-2.5 font-semibold"><input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label="Select all compounds" checked={selectAllState.checked} ref={(el) => { if (el) el.indeterminate = selectAllState.indeterminate; }} onChange={(e) => handleSelectAll(e.target.checked)} /></th>
      <th className="w-10 px-3 py-2.5 font-semibold">#</th>
      <th className="w-48 px-3 py-2.5 font-semibold">IDNUMBER · collection</th>
      <th className="w-28 px-3 py-2.5 font-semibold">Lead time</th>
      <th className="w-48 px-3 py-2.5 font-semibold">Pack size · price <span className="block text-xs font-normal">EUR / USD</span></th>
      <th className="w-20 px-3 py-2.5 font-semibold" title="Topological polar surface area, Å², calculated with RDKit">TPSA <span className="block text-xs font-normal normal-case">Å²</span></th>
      <th className="w-20 px-3 py-2.5 font-semibold">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>
    </tr>
  );

  const macroTableHead = visibleColumns ? (
    <ConfigurableTableHead
      columns={visibleColumns}
      searchType={searchType}
      selectAllState={selectAllState}
      onSelectAll={handleSelectAll}
      selectAllLabel="Select all macrocycles"
      sort={sort}
      onToggleSort={onToggleSort}
    />
  ) : (
    <tr>
      <th className="w-10 px-3 py-2.5 font-semibold"><input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label="Select all macrocycles" checked={selectAllState.checked} ref={(el) => { if (el) el.indeterminate = selectAllState.indeterminate; }} onChange={(e) => handleSelectAll(e.target.checked)} /></th>
      <th className="w-10 px-3 py-2.5 font-semibold">#</th>
      <th className="w-44 px-3 py-2.5 font-semibold">IDNUMBER</th>
      <th className="w-28 px-3 py-2.5 font-semibold">Lead time</th>
      <th className="w-48 px-3 py-2.5 font-semibold">Pack size · price <span className="block text-xs font-normal">EUR / USD</span></th>
      <th className="w-20 px-3 py-2.5 font-semibold" title="Topological polar surface area, Å², calculated with RDKit">TPSA <span className="block text-xs font-normal normal-case">Å²</span></th>
      <th className="w-20 px-3 py-2.5 font-semibold">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>
    </tr>
  );

  const stockTableHead = visibleColumns ? (
    <ConfigurableTableHead
      columns={visibleColumns}
      searchType={searchType}
      selectAllState={selectAllState}
      onSelectAll={handleSelectAll}
      selectAllLabel="Select all stock compounds"
      sort={sort}
      onToggleSort={onToggleSort}
    />
  ) : (
    <tr>
      <th className="px-3 py-2.5 font-semibold bg-white">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            aria-label="Select all stock compounds"
            checked={selectAllState.checked}
            ref={(el) => {
              if (el) el.indeterminate = selectAllState.indeterminate;
            }}
            onChange={(e) => handleSelectAll(e.target.checked)}
            className="h-4 w-4 cursor-pointer accent-teal-700"
          />
        </div>
      </th>
      <th className="px-3 py-2.5 font-semibold bg-white">#</th>
      <th className="px-3 py-2.5 font-semibold bg-white">IDNUMBER</th>
      <th className="px-3 py-2.5 font-semibold bg-white">Lead time</th>
      <th className="px-3 py-2.5 font-semibold bg-white">Pack size · price <span className="block text-xs font-normal">EUR / USD</span></th>
      <th className="px-3 py-2.5 font-semibold bg-white" title="Topological polar surface area, Å², calculated with RDKit">TPSA <span className="block text-xs font-normal normal-case">Å²</span></th>
      <th className="px-3 py-2.5 font-semibold bg-white">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>
    </tr>
  );

  const hasExtraColumns = Boolean(visibleColumns && visibleColumns.length > 6);

  return (
    isMultiSource(searchSource) ? (
      <ResultsFrame frameRef={frameRef} onScroll={handleFrameScroll}>
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {collectionsForSource(searchSource).map(collectionLabel).join(' + ')} · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : 'Similarity'}{searchType === 'similarity' ? ' · one list ranked by Morgan (ECFP4) binary Tanimoto, each score from its collection\'s engine' : ''} · every row keeps its collection · amounts and lead times are dated. Select rows for docking or ordering.
        </div>
        <table className={`w-full ${hasExtraColumns ? 'min-w-[920px]' : 'min-w-[760px] table-fixed'} text-left text-sm`}>
          <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:bg-slate-900 dark:text-slate-400">
            {multiTableHead}
          </thead>
          <tbody>{renderOwnedRows()}</tbody>
        </table>
        {emptyBanner}
        {footer}
      </ResultsFrame>
    ) : macrocycleLabel ? (
      <ResultsFrame frameRef={frameRef} onScroll={handleFrameScroll}>
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {macrocycleLabel} · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : `globally ranked by ${macrocycleResultMethodLabel} over Morgan (ECFP4)`} · RPX/VPX rows keep their source · export amounts and lead times are dated. Select rows for docking or ordering.
        </div>
        <table className={`w-full ${hasExtraColumns ? 'min-w-[920px]' : 'min-w-[760px] table-fixed'} text-left text-sm`}>
          <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:bg-slate-900 dark:text-slate-400">
            {macroTableHead}
          </thead>
          <tbody>{renderOwnedRows()}</tbody>
        </table>
        {emptyBanner}
        {footer}
      </ResultsFrame>
    ) : (
      <ResultsFrame frameRef={frameRef} onScroll={handleFrameScroll}>
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
          Stock compounds · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : `ranked by ${snapFpLabel} ${snapMetricLabel} similarity`} · quantities and lead times are dated snapshots. Select rows for docking or ordering.
        </div>
        <table className={`w-full ${hasExtraColumns ? 'min-w-[900px]' : 'min-w-[680px]'} text-left text-sm`}>
          <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:bg-slate-900 dark:text-slate-400">
            {stockTableHead}
          </thead>
          <tbody>{renderOwnedRows()}</tbody>
        </table>
        {emptyBanner}
        {footer}
      </ResultsFrame>
    )
  );
}

export function OpenResults({
  getSelectAllState, handleSelectAll, searchType, topMolecules, isSmartsRowVisible,
  selectedMolecules, handleCheckboxChange, setSearchCode, handleMouseEnter, handleMouseLeave,
  moleculeLimit, showClipboardConfirmation, showMessage, ownedSearchSummary, openExportKind,
  downloadOpenExport, structurePreviewTrigger, previewExpanded, smartsSnapshot,
  moleculeSelectionId, visibleColumns = null, sort = null, onToggleSort = null,
  orderedIndices = null, descriptorsBySmiles = null,
  renderedCount = null, totalCount = null, onRevealMore = null, active = true, scrollResetKey = 0,
  emptyFilteredMessage = '', onClearFilters = null,
}) {
  const selectAllState = getSelectAllState();
  const frameRef = useRef(null);
  const sentinelRef = useRef(null);
  const columnIds = visibleColumns ? visibleColumns.map((col) => col.id) : DEFAULT_OPEN_COLUMN_IDS;
  const indices = orderedIndices || topMolecules.map((_, idx) => idx).filter((idx) => isSmartsRowVisible(idx));
  const resolvedTotal = totalCount ?? indices.length;
  const resolvedRendered = renderedCount ?? indices.length;
  const hasMoreToRender = resolvedTotal > resolvedRendered && typeof onRevealMore === 'function';

  useEffect(() => {
    if (frameRef.current) frameRef.current.scrollTop = 0;
  }, [scrollResetKey]);

  useEffect(() => {
    if (!active || !hasMoreToRender) return undefined;
    const root = frameRef.current;
    const sentinel = sentinelRef.current;
    if (!root || !sentinel || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onRevealMore();
      },
      { root, rootMargin: '0px 0px 320px 0px', threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, hasMoreToRender, onRevealMore, resolvedRendered]);

  const handleFrameScroll = useCallback((event) => {
    if (!active || !hasMoreToRender) return;
    if (shouldRevealMoreOnScroll(event.currentTarget)) onRevealMore();
  }, [active, hasMoreToRender, onRevealMore]);

  const visibleIndices = hasMoreToRender ? indices.slice(0, resolvedRendered) : indices;

  return (
    <ResultsFrame frameRef={frameRef} onScroll={handleFrameScroll}>
      <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <span>
          ChEMBL open compounds · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : 'local RDKit Morgan (r=2, 2048-bit, chirality off) Tanimoto'} · not stocked or priced. Select rows for docking handoff. Attribution: ChEMBL / EMBL-EBI.
        </span>
        {!ownedSearchSummary && <div className="flex gap-2 shrink-0">
          <button
            type="button"
            className="text-sm font-semibold underline disabled:opacity-50"
            disabled={Boolean(openExportKind)}
            onClick={() => downloadOpenExport('csv')}
          >
            {openExportKind === 'csv' ? 'Exporting CSV…' : 'Download CSV'}
          </button>
          <button
            type="button"
            className="text-sm font-semibold underline disabled:opacity-50"
            disabled={Boolean(openExportKind)}
            onClick={() => downloadOpenExport('sdf')}
          >
            {openExportKind === 'sdf' ? 'Exporting SDF…' : 'Download SDF'}
          </button>
        </div>}
      </div>
      <table className="w-full text-left">
        <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:bg-slate-900 dark:text-slate-400">
          {visibleColumns ? (
            <ConfigurableTableHead
              columns={visibleColumns}
              searchType={searchType}
              selectAllState={selectAllState}
              onSelectAll={handleSelectAll}
              selectAllLabel="Select all open compounds"
              sort={sort}
              onToggleSort={onToggleSort}
            />
          ) : (
            <tr>
              <th className="px-3 py-2.5 font-semibold bg-white">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label="Select all open compounds"
                    checked={selectAllState.checked}
                    ref={(el) => {
                      if (el) el.indeterminate = selectAllState.indeterminate;
                    }}
                    onChange={(e) => handleSelectAll(e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-teal-700"
                  />
                </div>
              </th>
              <th className="px-3 py-2.5 font-semibold bg-white">#</th>
              <th className="px-3 py-2.5 font-semibold bg-white">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>
              <th className="px-3 py-2.5 font-semibold bg-white">ChEMBL ID</th>
              <th className="px-3 py-2.5 font-semibold bg-white">SMILES</th>
              <th className="px-3 py-2.5 font-semibold bg-white" title="Topological polar surface area, Å², calculated with RDKit">TPSA <span className="block text-xs font-normal normal-case">Å²</span></th>
              <th className="px-3 py-2.5 font-semibold bg-white">Source</th>
            </tr>
          )}
        </thead>
        <tbody>
          {visibleIndices.map((idx) => {
            const mol = topMolecules[idx];
            if (!mol) return null;
            const openMoleculeId = moleculeSelectionId(mol, idx);
            const isChecked = selectedMolecules.has(openMoleculeId);
            const openSmiles = mol.SMILES_STRING || "";
            const descriptor = openSmiles && descriptorsBySmiles ? descriptorsBySmiles.get(openSmiles) || null : null;

            const renderOpenCell = (colId) => {
              switch (colId) {
                case 'rank':
                  return <td key="rank" className="px-3 py-2.5 tabular-nums">{mol.rank || (idx + 1)}</td>;
                case 'similarity':
                  return (
                    <td key="similarity" className="px-3 py-2.5" title={mol.SIMILARITY !== null && mol.SIMILARITY !== undefined ? `Morgan Tanimoto: ${mol.SIMILARITY}` : "N/A"}>
                      {searchType !== 'similarity' ? <span className="font-semibold text-green-600 dark:text-green-400">✓</span> : <SimilarityScore value={mol.SIMILARITY} />}
                    </td>
                  );
                case 'id':
                  return (
                    <td
                      key="id"
                      className="p-2 font-mono text-xs whitespace-nowrap"
                      title={mol.chemblId}
                      onMouseEnter={(e) => handleMouseEnter(openSmiles, e, "Open compound")}
                      onMouseLeave={handleMouseLeave}
                    >
                      {mol.sourceUrl ? (
                        <a
                          href={mol.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-slate-900 underline decoration-slate-300 underline-offset-4 dark:text-slate-50"
                        >
                          {mol.chemblId}
                        </a>
                      ) : mol.chemblId}
                      <button
                        type="button"
                        className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded align-middle text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
                        aria-label={`Preview ${mol.chemblId} structure`}
                        {...structurePreviewTrigger(openSmiles, mol.chemblId, { hover: false, expanded: previewExpanded(openSmiles, mol.chemblId) })}
                      >
                        <EyeIcon className="h-4 w-4" aria-hidden="true" />
                      </button>
                      {mol.matchedQueryIndices?.length > 0 && <div className="mt-1 text-xs text-teal-700 dark:text-teal-300">Queries {mol.matchedQueryIndices.map((index) => index + 1).join(', ')}</div>}
                      <SmartsAnnotation result={smartsSnapshot} index={idx} />
                    </td>
                  );
                case 'smiles':
                  return (
                    <td key="smiles" className="p-0 font-mono text-xs">
                      <button
                        type="button"
                        className="w-full px-3 py-2.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
                        title={openSmiles || "N/A"}
                        onClick={async () => {
                          setSearchCode(openSmiles);
                          if (!openSmiles) return;
                          try {
                            await copyToClipboard(openSmiles);
                            showClipboardConfirmation();
                          } catch (err) {
                            console.error("Failed to copy SMILES:", err);
                            showMessage("SMILES could not be copied.", "error");
                          }
                        }}
                        onMouseEnter={(e) => handleMouseEnter(openSmiles, e, "SMILES")}
                        onMouseLeave={handleMouseLeave}
                        onFocus={(e) => handleMouseEnter(openSmiles, e, "SMILES")}
                        onBlur={handleMouseLeave}
                      >
                        {(openSmiles || "N/A").toString().slice(0, moleculeLimit)}{(openSmiles || "N/A").toString().length > moleculeLimit ? "..." : ""}
                      </button>
                    </td>
                  );
                case 'tpsa':
                  return <td key="tpsa" className="px-3 py-2.5"><PolarSurfaceValue smiles={openSmiles} /></td>;
                case 'source':
                  return <td key="source" className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">{mol.sourceLabel || "ChEMBL"}</td>;
                default:
                  return <OpenOptionalCell key={colId} colId={colId} mol={mol} descriptor={descriptor} />;
              }
            };

            return (
              <tr key={`${openMoleculeId}-${idx}`} className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
                <td className="px-3 py-2.5">
                  <input
                    type="checkbox"
                    aria-label={`Select ${mol.chemblId || openMoleculeId}`}
                    checked={isChecked}
                    onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-teal-700"
                  />
                </td>
                {columnIds.map(renderOpenCell)}
              </tr>
            );
          })}
        </tbody>
      </table>
      {resolvedTotal === 0 && emptyFilteredMessage && (
        <EmptyFilteredBanner message={emptyFilteredMessage} onClearFilters={onClearFilters} />
      )}
      {hasMoreToRender && (
        <ProgressiveRowsFooter
          renderedCount={resolvedRendered}
          totalCount={resolvedTotal}
          onRevealMore={onRevealMore}
          sentinelRef={sentinelRef}
        />
      )}
    </ResultsFrame>
  );
}

export function CatalogResults({
  getSelectAllState, handleSelectAll, searchType, topMolecules, isSmartsRowVisible,
  selectedMolecules, handleCheckboxChange, setSearchCode, handleMouseEnter, handleMouseLeave,
  moleculeLimit, showClipboardConfirmation, showMessage, extractSmiles, formatNumericValue,
  formatPriceWithCurrency, addToCart, visibleColumns = null, sort = null, onToggleSort = null,
  orderedIndices = null, emptyFilteredMessage = '', onClearFilters = null,
}) {
  const selectAllState = getSelectAllState();
  const columnIds = visibleColumns
    ? visibleColumns.map((col) => col.id)
    : DEFAULT_CATALOG_COLUMN_IDS.filter((id) => id !== 'similarity' || searchType === 'similarity');
  const indices = orderedIndices || topMolecules.map((_, idx) => idx).filter((idx) => isSmartsRowVisible(idx));

  return (
    <ResultsFrame>
      <table className="w-full text-left">
        <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:bg-slate-900 dark:text-slate-400">
          {visibleColumns ? (
            <ConfigurableTableHead
              columns={visibleColumns}
              searchType={searchType}
              selectAllState={selectAllState}
              onSelectAll={handleSelectAll}
              selectAllLabel="Select all catalog compounds"
              sort={sort}
              onToggleSort={onToggleSort}
            />
          ) : (
            <tr>
              <th className="px-3 py-2.5 font-semibold bg-white">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label="Select all catalog compounds"
                    checked={selectAllState.checked}
                    ref={(el) => {
                      if (el) el.indeterminate = selectAllState.indeterminate;
                    }}
                    onChange={(e) => handleSelectAll(e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-teal-700"
                  />
                </div>
              </th>
              <th className="px-3 py-2.5 font-semibold bg-white">#</th>
              {searchType === "similarity" && <th className="px-3 py-2.5 font-semibold bg-white">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>}
              <th className="px-3 py-2.5 font-semibold bg-white">ID</th>
              <th className="px-3 py-2.5 font-semibold bg-white">IUPAC Name</th>
              <th className="px-3 py-2.5 font-semibold bg-white">SMILES</th>
              <th className="px-3 py-2.5 font-semibold bg-white">InChI</th>
              <th className="px-3 py-2.5 font-semibold bg-white">InChIKey</th>
              <th className="px-3 py-2.5 font-semibold bg-white">Formula</th>
              <th className="px-3 py-2.5 font-semibold bg-white">MW</th>
              <th className="px-3 py-2.5 font-semibold bg-white">Available (mg)</th>
              <th className="px-3 py-2.5 font-semibold bg-white">Price 1mg</th>
              <th className="px-3 py-2.5 font-semibold bg-white">Price 5mg</th>
              <th className="px-3 py-2.5 font-semibold bg-white">Price 10mg</th>
            </tr>
          )}
        </thead>
        <tbody>
          {indices.map((idx) => {
            const mol = topMolecules[idx];
            if (!mol) return null;
            const moleculeId = mol.ASINEX_ID || mol.id || `molecule-${idx}`;
            const uniqueKey = `${moleculeId}-${idx}`;
            const isChecked = selectedMolecules.has(moleculeId);

            const renderCatalogCell = (colId) => {
              switch (colId) {
                case 'rank':
                  return <td key="rank" className="px-3 py-2.5">{idx + 1}</td>;
                case 'similarity':
                  return (
                    <td key="similarity" className="px-3 py-2.5 font-mono font-semibold tabular-nums" title={mol.SIMILARITY ? `Similarity: ${mol.SIMILARITY}` : "N/A"}>
                      {searchType !== 'similarity' ? '✓' : mol.SIMILARITY !== null && mol.SIMILARITY !== undefined ? parseFloat(mol.SIMILARITY).toFixed(3) : 'N/A'}
                    </td>
                  );
                case 'id':
                  return (
                    <td key="id" className="p-0">
                      <button
                        type="button"
                        className="w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800"
                        title={mol.ASINEX_ID ? String(mol.ASINEX_ID).replace(/^ASN/i, "") : "N/A"}
                        onClick={() => setSearchCode(mol.ASINEX_ID ? String(mol.ASINEX_ID).replace(/^ASN/i, "") : "")}
                        onMouseEnter={(e) => handleMouseEnter(extractSmiles(mol), e, "mcule ID")}
                        onMouseLeave={handleMouseLeave}
                        onFocus={(e) => handleMouseEnter(extractSmiles(mol), e, "mcule ID")}
                        onBlur={handleMouseLeave}
                      >
                        {(mol.ASINEX_ID ? String(mol.ASINEX_ID).replace(/^ASN/i, "") : "N/A").toString().slice(0, moleculeLimit)}{(mol.ASINEX_ID ? String(mol.ASINEX_ID).replace(/^ASN/i, "") : "N/A").toString().length > moleculeLimit ? '...' : ''}
                      </button>
                    </td>
                  );
                case 'iupac':
                  return (
                    <td key="iupac" className="p-0">
                      <button
                        type="button"
                        className="w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800"
                        title={mol.IUPAC_NAME || "N/A"}
                        onClick={() => setSearchCode(mol.IUPAC_NAME || "")}
                        onMouseEnter={(e) => handleMouseEnter(extractSmiles(mol), e, "IUPAC Name")}
                        onMouseLeave={handleMouseLeave}
                        onFocus={(e) => handleMouseEnter(extractSmiles(mol), e, "IUPAC Name")}
                        onBlur={handleMouseLeave}
                      >
                        {(mol.IUPAC_NAME || "N/A").toString().slice(0, moleculeLimit)}{(mol.IUPAC_NAME || "N/A").toString().length > moleculeLimit ? '...' : ''}
                      </button>
                    </td>
                  );
                case 'smiles':
                  return (
                    <td key="smiles" className="p-0 font-mono text-xs">
                      <button
                        type="button"
                        className="w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800"
                        title={mol.SMILES_STRING || mol.SMILES || mol.smiles || "N/A"}
                        onClick={async () => {
                          const smiles = mol.SMILES_STRING || mol.SMILES || mol.smiles || "";
                          setSearchCode(smiles);
                          if (!smiles) return;
                          try {
                            await copyToClipboard(smiles);
                            showClipboardConfirmation();
                          } catch (err) {
                            console.error("Failed to copy SMILES:", err);
                            showMessage("SMILES could not be copied.", "error");
                          }
                        }}
                        onMouseEnter={(e) => handleMouseEnter(extractSmiles(mol), e, "SMILES")}
                        onMouseLeave={handleMouseLeave}
                        onFocus={(e) => handleMouseEnter(extractSmiles(mol), e, "SMILES")}
                        onBlur={handleMouseLeave}
                      >
                        {(mol.SMILES_STRING || mol.SMILES || mol.smiles || "N/A").toString().slice(0, moleculeLimit)}{(mol.SMILES_STRING || mol.SMILES || mol.smiles || "N/A").toString().length > moleculeLimit ? '...' : ''}
                      </button>
                    </td>
                  );
                case 'inchi':
                  return (
                    <td key="inchi" className="p-0 font-mono text-xs">
                      <button
                        type="button"
                        className="w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800"
                        title={mol.INCHI || "N/A"}
                        onClick={async () => {
                          const inchi = mol.INCHI || "";
                          setSearchCode(inchi);
                          if (!inchi || inchi === "N/A") return;
                          try {
                            await copyToClipboard(inchi);
                            showClipboardConfirmation();
                          } catch (err) {
                            console.error("Failed to copy InChI:", err);
                            showMessage("InChI could not be copied.", "error");
                          }
                        }}
                        onMouseEnter={(e) => handleMouseEnter(extractSmiles(mol), e, "InChI")}
                        onMouseLeave={handleMouseLeave}
                        onFocus={(e) => handleMouseEnter(extractSmiles(mol), e, "InChI")}
                        onBlur={handleMouseLeave}
                      >
                        {(mol.INCHI || "N/A").toString().slice(0, moleculeLimit)}{(mol.INCHI || "N/A").toString().length > moleculeLimit ? '...' : ''}
                      </button>
                    </td>
                  );
                case 'inchiKey':
                  return (
                    <td key="inchiKey" className="p-0 font-mono text-xs">
                      <button
                        type="button"
                        className="w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800"
                        title={mol.INCHIKEY || "N/A"}
                        onClick={() => setSearchCode(mol.INCHIKEY || "")}
                        onMouseEnter={(e) => handleMouseEnter(extractSmiles(mol), e, "InChIKey")}
                        onMouseLeave={handleMouseLeave}
                        onFocus={(e) => handleMouseEnter(extractSmiles(mol), e, "InChIKey")}
                        onBlur={handleMouseLeave}
                      >
                        {(mol.INCHIKEY || "N/A").toString().slice(0, moleculeLimit)}{(mol.INCHIKEY || "N/A").toString().length > moleculeLimit ? '...' : ''}
                      </button>
                    </td>
                  );
                case 'formula':
                  return <td key="formula" className="px-3 py-2.5" title={mol.BRUTTO_FORMULA || "N/A"}>{(mol.BRUTTO_FORMULA || "N/A").toString().slice(0, moleculeLimit)}{(mol.BRUTTO_FORMULA || "N/A").toString().length > moleculeLimit ? '...' : ''}</td>;
                case 'mw':
                  return <td key="mw" className="px-3 py-2.5" title={formatNumericValue(mol.MW_STRUCTURE)}>{formatNumericValue(mol.MW_STRUCTURE).toString().slice(0, moleculeLimit)}{formatNumericValue(mol.MW_STRUCTURE).toString().length > moleculeLimit ? '...' : ''}</td>;
                case 'availableMg':
                  return <td key="availableMg" className="px-3 py-2.5" title={formatNumericValue(mol.AVAILABLE_MG)}>{formatNumericValue(mol.AVAILABLE_MG).toString().slice(0, moleculeLimit)}{formatNumericValue(mol.AVAILABLE_MG).toString().length > moleculeLimit ? '...' : ''}</td>;
                case 'price1mg':
                  return (
                    <td key="price1mg" className="p-0" title={mol.PRICE_1MG ? formatPriceWithCurrency(mol.PRICE_1MG) : "-"}>
                      <button type="button" disabled={!mol.PRICE_1MG} className="group w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-default dark:hover:bg-slate-800" onClick={() => addToCart(mol, 1, mol.PRICE_1MG)} aria-label={mol.PRICE_1MG ? `Add 1 mg to cart for ${formatPriceWithCurrency(mol.PRICE_1MG)}` : "1 mg unavailable"}>
                        <span>{(mol.PRICE_1MG ? formatPriceWithCurrency(mol.PRICE_1MG) : "-").toString().slice(0, moleculeLimit)}{(mol.PRICE_1MG ? formatPriceWithCurrency(mol.PRICE_1MG) : "-").toString().length > moleculeLimit ? '...' : ''}</span>
                        {mol.PRICE_1MG && <ShoppingCartIcon className="ml-2 inline-block h-5 w-5 text-brand-600 opacity-70 group-hover:opacity-100" aria-hidden="true" />}
                      </button>
                    </td>
                  );
                case 'price5mg':
                  return (
                    <td key="price5mg" className="p-0" title={mol.PRICE_5MG ? formatPriceWithCurrency(mol.PRICE_5MG) : "-"}>
                      <button type="button" disabled={!mol.PRICE_5MG} className="group w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-default dark:hover:bg-slate-800" onClick={() => addToCart(mol, 5, mol.PRICE_5MG)} aria-label={mol.PRICE_5MG ? `Add 5 mg to cart for ${formatPriceWithCurrency(mol.PRICE_5MG)}` : "5 mg unavailable"}>
                        <span>{(mol.PRICE_5MG ? formatPriceWithCurrency(mol.PRICE_5MG) : "-").toString().slice(0, moleculeLimit)}{(mol.PRICE_5MG ? formatPriceWithCurrency(mol.PRICE_5MG) : "-").toString().length > moleculeLimit ? '...' : ''}</span>
                        {mol.PRICE_5MG && <ShoppingCartIcon className="ml-2 inline-block h-5 w-5 text-brand-600 opacity-70 group-hover:opacity-100" aria-hidden="true" />}
                      </button>
                    </td>
                  );
                case 'price10mg':
                  return (
                    <td key="price10mg" className="p-0" title={mol.PRICE_10MG ? formatPriceWithCurrency(mol.PRICE_10MG) : "-"}>
                      <button type="button" disabled={!mol.PRICE_10MG} className="group w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-default dark:hover:bg-slate-800" onClick={() => addToCart(mol, 10, mol.PRICE_10MG)} aria-label={mol.PRICE_10MG ? `Add 10 mg to cart for ${formatPriceWithCurrency(mol.PRICE_10MG)}` : "10 mg unavailable"}>
                        <span>{(mol.PRICE_10MG ? formatPriceWithCurrency(mol.PRICE_10MG) : "-").toString().slice(0, moleculeLimit)}{(mol.PRICE_10MG ? formatPriceWithCurrency(mol.PRICE_10MG) : "-").toString().length > moleculeLimit ? '...' : ''}</span>
                        {mol.PRICE_10MG && <ShoppingCartIcon className="ml-2 inline-block h-5 w-5 text-brand-600 opacity-70 group-hover:opacity-100" aria-hidden="true" />}
                      </button>
                    </td>
                  );
                default:
                  return null;
              }
            };

            return (
              <tr key={uniqueKey} className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
                <td className="px-3 py-2.5">
                  <input
                    type="checkbox"
                    aria-label={`Select ${moleculeId}`}
                    checked={isChecked}
                    onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-teal-700"
                  />
                </td>
                {columnIds.map(renderCatalogCell)}
              </tr>
            );
          })}
        </tbody>
      </table>
      {indices.length === 0 && emptyFilteredMessage && (
        <EmptyFilteredBanner message={emptyFilteredMessage} onClearFilters={onClearFilters} />
      )}
    </ResultsFrame>
  );
}

// Lazy-loaded results surface for Home. Keeps structure previews, descriptor
// cells, SMARTS row annotations, interactive charts, and reports out of initial load.
export default function SimulationResultTables({
  active, searchSource, searchType, topMolecules, visibleSmartsIndices,
  effectiveRenderedOwnedCount, selectedMolecules, selectedPacks,
  getSelectAllState, handleSelectAll, handleCheckboxChange, handleSelectPack,
  isSmartsRowVisible, setSearchCode, moleculeLimit, showClipboardConfirmation,
  showMessage, ownedSearchSummary, openExportKind, downloadOpenExport,
  smartsSnapshot, extractSmiles, formatNumericValue, formatPriceWithCurrency,
  addToCart, macrocycleResultMethodLabel, snapFpLabel, snapMetricLabel,
  macrocycleLabel, onRevealMore, scrollResetKey, moleculeSelectionId,
  // Optional parent integration props (all gracefully optional):
  ownerKey = undefined,
  searchQuery = '',
  similarityThreshold = null,
  provenance = null,
  comparisonBaseline = null,
  onFilteredIndicesChange = null,
  onSelectIndices = null,
  onExportCsv = null,
  exportingCsv: parentExportingCsv = false,
}) {
  const {
    preview: structurePreview,
    tooltipId: structurePreviewId,
    show: handleMouseEnter,
    hide: handleMouseLeave,
    close: closeStructurePreview,
    triggerProps: structurePreviewTrigger,
    isExpanded: previewExpanded,
  } = useStructurePreview();

  const tableFamily = tableFamilyForSource(searchSource);
  const currency = shopCurrency();

  const [viewMode, setViewMode] = useState('table');
  const [sort, setSort] = useState(null);
  const [numericFilters, setNumericFilters] = useState({});
  const [collectionFilter, setCollectionFilter] = useState(() => new Set());
  const [columnLayout, setColumnLayout] = useState(() => readColumnLayout(tableFamily, { searchType }));
  const [comparisonMode, setComparisonMode] = useState('none');
  const [pinnedBaseline, setPinnedBaseline] = useState(() => readPinnedBaseline(undefined, ownerKey));
  const [reportOpen, setReportOpen] = useState(false);
  const [reportDraft, setReportDraft] = useState({ title: null, project: '', author: '', notes: '' });
  const [exportingCsv, setExportingCsv] = useState(false);

  const numericFields = useMemo(
    () => numericFieldsForFamily(tableFamily, { searchType }),
    [tableFamily, searchType],
  );
  const allowedFieldIds = useMemo(() => new Set(numericFields.map((f) => f.id)), [numericFields]);

  const [histogramFieldId, setHistogramFieldId] = useState(() => (searchType === 'similarity' ? 'similarity' : 'tpsa'));
  const [scatterXFieldId, setScatterXFieldId] = useState('tpsa');
  const [scatterYFieldId, setScatterYFieldId] = useState(() => (searchType === 'similarity' ? 'similarity' : 'clogp'));

  // Reload and sanitize column layout whenever table family or search mode changes.
  useEffect(() => {
    setColumnLayout(readColumnLayout(tableFamily, { searchType }));
  }, [tableFamily, searchType]);

  // Clear table-family-specific filters and sort when switching between owned/open/catalog.
  useEffect(() => {
    setSort(null);
    setNumericFilters({});
    setCollectionFilter(new Set());
  }, [tableFamily]);

  // Drop similarity-only sort/filters when switching to non-similarity search modes.
  useEffect(() => {
    if (searchType === 'similarity') return;
    setSort((prev) => (prev?.field === 'similarity' ? null : prev));
    setNumericFilters((prev) => {
      if (!prev.similarity) return prev;
      const next = { ...prev };
      delete next.similarity;
      return next;
    });
  }, [searchType]);

  // Keep chart axis picks valid for the current table family / search mode.
  useEffect(() => {
    if (!numericFields.length) return;
    if (!allowedFieldIds.has(histogramFieldId)) {
      setHistogramFieldId(allowedFieldIds.has('similarity') ? 'similarity' : numericFields[0].id);
    }
    if (!allowedFieldIds.has(scatterXFieldId)) {
      setScatterXFieldId(allowedFieldIds.has('tpsa') ? 'tpsa' : numericFields[0].id);
    }
    if (!allowedFieldIds.has(scatterYFieldId)) {
      const fallbackY = allowedFieldIds.has('clogp')
        ? 'clogp'
        : allowedFieldIds.has('similarity')
          ? 'similarity'
          : (numericFields[1] || numericFields[0]).id;
      setScatterYFieldId(fallbackY);
    }
  }, [numericFields, allowedFieldIds, histogramFieldId, scatterXFieldId, scatterYFieldId]);

  useEffect(() => {
    if (!active) {
      closeStructurePreview();
      setReportOpen(false);
    }
  }, [active, closeStructurePreview]);

  const provenanceExtras = useMemo(() => ({
    query: searchQuery || provenance?.query || '',
    similarityThreshold: similarityThreshold ?? provenance?.similarityThreshold ?? null,
    ...(provenance || {}),
  }), [searchQuery, similarityThreshold, provenance]);

  // Reload owner-scoped baseline and clear in-memory draft if the account changes.
  const prevOwnerKeyRef = useRef(ownerKey);
  useEffect(() => {
    if (prevOwnerKeyRef.current !== ownerKey) {
      prevOwnerKeyRef.current = ownerKey;
      setPinnedBaseline(readPinnedBaseline(undefined, ownerKey));
      setReportDraft({ title: null, project: '', author: '', notes: '' });
      setReportOpen(false);
    }
  }, [ownerKey]);

  // Reset in-memory report draft when a new search or collection replaces the view
  // (Load more on the same search preserves the draft).
  const reportScopeKey = `${ownerKey ?? ''}::${searchSource}::${searchType}::${provenanceExtras.query || ''}`;
  const prevReportScopeRef = useRef(reportScopeKey);
  useEffect(() => {
    if (prevReportScopeRef.current !== reportScopeKey) {
      prevReportScopeRef.current = reportScopeKey;
      setReportDraft({ title: null, project: '', author: '', notes: '' });
      setReportOpen(false);
    }
  }, [reportScopeKey]);

  const visibleColumns = useMemo(
    () => resolveVisibleColumns(tableFamily, columnLayout, { searchType }),
    [tableFamily, columnLayout, searchType],
  );

  // Hydrate RDKit descriptors across all loaded rows only when an active feature
  // needs them (charts, report, descriptor sort/filter, or optional descriptor column).
  const needsFullDescriptors = useMemo(() => {
    if (tableFamily === TABLE_FAMILIES.CATALOG) return false;
    if (viewMode !== 'table' || reportOpen) return true;
    if (sort?.field && DESCRIPTOR_SORT_FIELDS.has(sort.field)) return true;
    if (visibleColumns.some((col) => OPTIONAL_DESCRIPTOR_COLUMNS.has(col.id))) return true;
    return numericFields.some((field) => {
      if (!field.requiresDescriptors) return false;
      const raw = numericFilters[field.id];
      return Boolean(raw && (String(raw.min ?? '').trim() !== '' || String(raw.max ?? '').trim() !== ''));
    });
  }, [tableFamily, viewMode, reportOpen, sort, visibleColumns, numericFields, numericFilters]);

  const allLoadedIndices = useMemo(() => topMolecules.map((_, idx) => idx), [topMolecules]);
  const baseIndices = useMemo(
    () => (Array.isArray(visibleSmartsIndices) ? visibleSmartsIndices : allLoadedIndices),
    [visibleSmartsIndices, allLoadedIndices],
  );
  const descriptorIndices = useMemo(
    () => (comparisonMode === 'filtered-vs-all' ? allLoadedIndices : baseIndices),
    [comparisonMode, allLoadedIndices, baseIndices],
  );
  const descriptorStatus = useResultDescriptors(topMolecules, descriptorIndices, needsFullDescriptors);

  // Filter + sort over ALL baseIndices (never truncated to progressive batch).
  const viewResult = useMemo(
    () => filterAndSortIndices(topMolecules, baseIndices, {
      descriptorsBySmiles: descriptorStatus.bySmiles,
      numericFilters,
      allowedFieldIds,
      collectionFilter,
      sort,
      searchType,
      currency,
      smartsSnapshot,
    }),
    [
      topMolecules, baseIndices, descriptorStatus.bySmiles,
      numericFilters, allowedFieldIds, collectionFilter, sort, searchType, currency, smartsSnapshot,
    ],
  );

  const filteredIndices = viewResult.indices;
  const hasLocalViewTransform = viewResult.hasActiveFilter || viewResult.hasActiveSort;

  // Notify optional parent listener when filtered/sorted indices change.
  // Bind to exact (topMolecules, baseIndices) so the parent can reject stale snapshots.
  useEffect(() => {
    if (typeof onFilteredIndicesChange === 'function') {
      onFilteredIndicesChange(filteredIndices, {
        rows: topMolecules,
        baseIndices,
        hasActiveFilter: viewResult.hasActiveFilter,
        hasActiveSort: viewResult.hasActiveSort,
        sort,
        activeNumericFilters: viewResult.activeNumericFilters,
      });
    }
  }, [onFilteredIndicesChange, topMolecules, baseIndices, filteredIndices, viewResult.hasActiveFilter, viewResult.hasActiveSort, sort, viewResult.activeNumericFilters]);

  // Local progressive rendering state when sorting/filtering locally (or on Open tables).
  const [localRenderedCount, setLocalRenderedCount] = useState(() => initialRenderedCount(filteredIndices.length, OWNED_RENDER_INITIAL_BATCH));
  const [localScrollResetKey, setLocalScrollResetKey] = useState(0);
  const prevTransformSigRef = useRef('');
  const transformSig = JSON.stringify({
    sort,
    filters: viewResult.activeNumericFilters,
    collections: [...collectionFilter].sort(),
  });

  useEffect(() => {
    const changed = prevTransformSigRef.current !== transformSig;
    prevTransformSigRef.current = transformSig;
    if (changed) {
      setLocalRenderedCount(initialRenderedCount(filteredIndices.length, OWNED_RENDER_INITIAL_BATCH));
      setLocalScrollResetKey((key) => key + 1);
      return;
    }
    setLocalRenderedCount((current) => clampRenderedCount(current, filteredIndices.length, OWNED_RENDER_INITIAL_BATCH));
  }, [filteredIndices.length, transformSig]);

  const revealMoreLocalRows = useCallback(() => {
    setLocalRenderedCount((current) => nextRenderedCount(current, filteredIndices.length, OWNED_RENDER_STEP));
  }, [filteredIndices.length]);

  // Accurate select-all state across ALL currently filtered rows (including beyond progressive batch).
  const filteredSelectAllState = useMemo(() => {
    if (!viewResult.hasActiveFilter) return null;
    if (filteredIndices.length === 0) return { checked: false, indeterminate: false };
    let selectedCount = 0;
    for (let i = 0; i < filteredIndices.length; i += 1) {
      const idx = filteredIndices[i];
      const id = moleculeSelectionId(topMolecules[idx], idx);
      if (selectedMolecules.has(id)) selectedCount += 1;
    }
    if (selectedCount === 0) return { checked: false, indeterminate: false };
    if (selectedCount === filteredIndices.length) return { checked: true, indeterminate: false };
    return { checked: false, indeterminate: true };
  }, [viewResult.hasActiveFilter, filteredIndices, topMolecules, selectedMolecules, moleculeSelectionId]);

  const effectiveGetSelectAllState = useCallback(
    () => (filteredSelectAllState || getSelectAllState()),
    [filteredSelectAllState, getSelectAllState],
  );

  const effectiveHandleSelectAll = useCallback((isChecked) => {
    if (!viewResult.hasActiveFilter) {
      handleSelectAll(isChecked);
      return;
    }
    if (typeof onSelectIndices === 'function') {
      onSelectIndices(filteredIndices, isChecked);
      return;
    }
    for (let i = 0; i < filteredIndices.length; i += 1) {
      const idx = filteredIndices[i];
      const mol = topMolecules[idx];
      const id = moleculeSelectionId(mol, idx);
      const currentlySelected = selectedMolecules.has(id);
      if (currentlySelected !== isChecked) {
        handleCheckboxChange(mol, idx, isChecked);
      }
    }
  }, [viewResult.hasActiveFilter, handleSelectAll, onSelectIndices, filteredIndices, topMolecules, moleculeSelectionId, selectedMolecules, handleCheckboxChange]);

  const hiddenByLocalFilterCount = useMemo(() => {
    if (!viewResult.hasActiveFilter || selectedMolecules.size === 0) return 0;
    const filteredSet = new Set(filteredIndices);
    let hidden = 0;
    for (const idx of baseIndices) {
      if (!filteredSet.has(idx) && selectedMolecules.has(moleculeSelectionId(topMolecules[idx], idx))) {
        hidden += 1;
      }
    }
    return hidden;
  }, [viewResult.hasActiveFilter, selectedMolecules, filteredIndices, baseIndices, topMolecules, moleculeSelectionId]);

  // Handlers for sort, columns, and filters.
  const handleToggleSort = useCallback((field, defaultDir = 'asc') => {
    setSort((prev) => {
      if (!prev || prev.field !== field) return { field, direction: defaultDir };
      if (prev.direction === defaultDir) return { field, direction: defaultDir === 'asc' ? 'desc' : 'asc' };
      return null;
    });
  }, []);

  const handleToggleColumn = useCallback((columnId) => {
    setColumnLayout((prev) => writeColumnLayout(tableFamily, toggleColumnVisibility(tableFamily, prev, columnId, { searchType }), { searchType }));
  }, [tableFamily, searchType]);

  const handleMoveColumn = useCallback((columnId, delta) => {
    setColumnLayout((prev) => writeColumnLayout(tableFamily, moveColumnInLayout(tableFamily, prev, columnId, delta, { searchType }), { searchType }));
  }, [tableFamily, searchType]);

  const handleApplyColumnPreset = useCallback((visibleIds) => {
    setColumnLayout((prev) => writeColumnLayout(
      tableFamily,
      sanitizeColumnLayout(tableFamily, { order: prev.order, visible: visibleIds }, { searchType }),
      { searchType },
    ));
  }, [tableFamily, searchType]);

  const handleResetColumns = useCallback(() => {
    setColumnLayout(writeColumnLayout(tableFamily, defaultColumnLayout(tableFamily, { searchType }), { searchType }));
  }, [tableFamily, searchType]);

  const handleNumericFilterChange = useCallback((fieldId, nextValue) => {
    setNumericFilters((prev) => ({ ...prev, [fieldId]: nextValue }));
  }, []);

  const handleClearNumericFilter = useCallback((fieldId) => {
    setNumericFilters((prev) => {
      if (!prev[fieldId]) return prev;
      const next = { ...prev };
      delete next[fieldId];
      return next;
    });
  }, []);

  const handleToggleCollection = useCallback((key) => {
    setCollectionFilter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleClearAllFilters = useCallback(() => {
    setNumericFilters({});
    setCollectionFilter(new Set());
    setSort(null);
  }, []);

  const handleApplyBinFilter = useCallback((fieldId, minVal, maxVal, decimals = 2) => {
    const precision = decimals === 0 ? 0 : Math.min(4, Math.max(2, decimals));
    const factor = 10 ** precision;
    const minStr = precision === 0
      ? String(Math.floor(minVal))
      : String(Number((Math.floor(minVal * factor) / factor).toFixed(precision)));
    const maxStr = precision === 0
      ? String(Math.ceil(maxVal))
      : String(Number((Math.ceil(maxVal * factor) / factor).toFixed(precision)));
    setNumericFilters((prev) => ({
      ...prev,
      [fieldId]: { min: minStr, max: maxStr, includeMissing: false },
    }));
    const field = numericFieldById(tableFamily, fieldId, { searchType });
    const unit = numericFieldUnit(field, currency);
    showMessage?.(`Filtered ${field?.label || fieldId} to ${minStr}–${maxStr}${unit ? ` ${unit}` : ''}.`);
  }, [tableFamily, searchType, currency, showMessage]);

  // Build chart & comparison cohorts only when Charts, Split, Report, or Pin Baseline needs them.
  const activeBaseline = comparisonBaseline || pinnedBaseline;
  const chartDataNeeded = viewMode !== 'table' || reportOpen;

  const filteredItems = useMemo(() => {
    if (!chartDataNeeded) return [];
    return buildChartItems(topMolecules, filteredIndices, {
      fields: numericFields,
      descriptorsBySmiles: descriptorStatus.bySmiles,
      selectedMolecules,
      moleculeSelectionId,
      currency,
      searchType,
      smartsSnapshot,
    });
  }, [
    chartDataNeeded, topMolecules, filteredIndices, numericFields,
    descriptorStatus.bySmiles, selectedMolecules, moleculeSelectionId, currency, searchType, smartsSnapshot,
  ]);

  const allLoadedItems = useMemo(() => {
    if (!chartDataNeeded || comparisonMode !== 'filtered-vs-all') return [];
    return buildChartItems(topMolecules, allLoadedIndices, {
      fields: numericFields,
      descriptorsBySmiles: descriptorStatus.bySmiles,
      selectedMolecules,
      moleculeSelectionId,
      currency,
      searchType,
      smartsSnapshot,
    });
  }, [
    chartDataNeeded, comparisonMode, topMolecules, allLoadedIndices, numericFields,
    descriptorStatus.bySmiles, selectedMolecules, moleculeSelectionId, currency, searchType, smartsSnapshot,
  ]);

  const distinctFilteredCollections = useMemo(() => {
    const keys = new Set();
    for (const idx of filteredIndices) {
      const mol = topMolecules[idx];
      if (!mol) continue;
      keys.add(mol.isStockRow ? 'stock' : mol.macrocycleSource || (mol.isOpenRow ? 'open' : 'catalog'));
    }
    return [...keys];
  }, [filteredIndices, topMolecules]);

  const selectedInFilteredCount = useMemo(() => {
    let count = 0;
    for (const idx of filteredIndices) {
      if (selectedMolecules.has(moleculeSelectionId(topMolecules[idx], idx))) count += 1;
    }
    return count;
  }, [filteredIndices, topMolecules, selectedMolecules, moleculeSelectionId]);

  const comparisonOptions = useMemo(() => [
    { id: 'none', label: 'Single dataset (current filtered)', disabled: false },
    {
      id: 'filtered-vs-all',
      label: 'Filtered vs. All loaded',
      disabled: filteredIndices.length === topMolecules.length,
      hint: 'apply a filter first',
    },
    {
      id: 'selected-vs-unselected',
      label: 'Selected vs. Unselected',
      disabled: selectedInFilteredCount === 0 || selectedInFilteredCount === filteredIndices.length,
      hint: 'select a subset of rows',
    },
    {
      id: 'by-collection',
      label: 'Compare collections',
      disabled: distinctFilteredCollections.length < 2,
      hint: 'needs 2+ collections',
    },
    {
      id: 'vs-baseline',
      label: activeBaseline ? `Current vs. ${activeBaseline.label}` : 'Current vs. Pinned baseline',
      disabled: !activeBaseline,
      hint: 'pin a baseline first',
    },
  ], [filteredIndices.length, topMolecules.length, selectedInFilteredCount, distinctFilteredCollections.length, activeBaseline]);

  // Fall back cleanly if the active comparison mode becomes unavailable.
  useEffect(() => {
    const current = comparisonOptions.find((o) => o.id === comparisonMode);
    if (current?.disabled) setComparisonMode('none');
  }, [comparisonOptions, comparisonMode]);

  const currentProvenanceSummary = `${describeSearchSource(searchSource, macrocycleLabel)} · ${filteredIndices.length} rows`;

  const comparisonCohorts = useMemo(() => {
    if (!chartDataNeeded) return [];
    if (comparisonMode === 'filtered-vs-all' && allLoadedItems.length > 0) {
      return [
        { key: 'filtered', label: 'Filtered', color: COHORT_PALETTE[0], items: filteredItems, provenance: `${filteredItems.length} of ${allLoadedItems.length}` },
        { key: 'all', label: 'All loaded', color: COHORT_PALETTE[1], items: allLoadedItems, provenance: `${allLoadedItems.length} loaded` },
      ];
    }
    if (comparisonMode === 'selected-vs-unselected') {
      const selected = filteredItems.filter((item) => item.selected);
      const unselected = filteredItems.filter((item) => !item.selected);
      if (selected.length > 0 && unselected.length > 0) {
        return [
          { key: 'selected', label: 'Selected', color: COHORT_PALETTE[0], items: selected, provenance: 'Selected for docking/order' },
          { key: 'unselected', label: 'Unselected', color: COHORT_PALETTE[1], items: unselected, provenance: 'Remaining filtered rows' },
        ];
      }
    }
    if (comparisonMode === 'by-collection') {
      const groups = new Map();
      for (const item of filteredItems) {
        const list = groups.get(item.collection) || { label: item.collectionLabel, items: [] };
        list.items.push(item);
        groups.set(item.collection, list);
      }
      if (groups.size >= 2) {
        return [...groups.entries()].map(([key, group], idx) => ({
          key,
          label: group.label,
          color: COHORT_PALETTE[idx % COHORT_PALETTE.length],
          items: group.items,
          provenance: `${group.items.length} compounds`,
        }));
      }
    }
    if (comparisonMode === 'vs-baseline' && activeBaseline) {
      return [
        { key: 'current', label: 'Current filtered', color: COHORT_PALETTE[0], items: filteredItems, provenance: currentProvenanceSummary },
        { key: 'baseline', label: activeBaseline.label, color: COHORT_PALETTE[1], items: activeBaseline.items || [], provenance: activeBaseline.provenance || '' },
      ];
    }
    return [
      { key: 'filtered', label: 'Filtered results', color: COHORT_PALETTE[0], items: filteredItems, provenance: currentProvenanceSummary },
    ];
  }, [chartDataNeeded, comparisonMode, filteredItems, allLoadedItems, activeBaseline, currentProvenanceSummary]);

  const comparisonSummary = useMemo(() => {
    if (!chartDataNeeded) return { cohorts: [], metrics: [] };
    return buildComparisonSummary(comparisonCohorts, numericFields);
  }, [chartDataNeeded, comparisonCohorts, numericFields]);

  const reportHistogramField = numericFields.find((f) => f.id === histogramFieldId) || numericFields[0] || null;
  const reportScatterXField = numericFields.find((f) => f.id === scatterXFieldId) || numericFields[0] || null;
  const reportScatterYField = numericFields.find((f) => f.id === scatterYFieldId) || numericFields[Math.min(1, numericFields.length - 1)] || null;

  const reportHistogram = useMemo(() => {
    if (!reportOpen || !reportHistogramField) return null;
    return buildMultiCohortHistogram(
      comparisonCohorts.map((c) => ({
        key: c.key,
        label: c.label,
        color: c.color,
        values: c.items.map((item) => item.metrics?.[reportHistogramField.id] ?? null),
      })),
      { binCount: 12 },
    );
  }, [reportOpen, reportHistogramField, comparisonCohorts]);

  const reportScatter = useMemo(() => {
    if (!reportOpen || !reportScatterXField || !reportScatterYField) return null;
    return buildScatterDataset(comparisonCohorts, reportScatterXField.id, reportScatterYField.id);
  }, [reportOpen, reportScatterXField, reportScatterYField, comparisonCohorts]);

  // Pin current filtered results as a comparison baseline (hydrating descriptors first when needed).
  const handlePinBaseline = useCallback(async () => {
    if (filteredIndices.length === 0) return;
    let map = descriptorStatus.bySmiles;
    if (tableFamily !== TABLE_FAMILIES.CATALOG) {
      try {
        const { loadCompoundDescriptors } = await import('@/utils/compoundDescriptors');
        const populated = new Map(map);
        await Promise.all(filteredIndices.map(async (idx) => {
          const smiles = rowSmiles(topMolecules[idx]);
          if (!smiles || populated.has(smiles)) return;
          const desc = await loadCompoundDescriptors(smiles).catch(() => null);
          if (desc) populated.set(smiles, desc);
        }));
        map = populated;
      } catch {
        // Keep whatever descriptors are already available.
      }
    }
    const items = buildChartItems(topMolecules, filteredIndices, {
      fields: numericFields,
      descriptorsBySmiles: map,
      selectedMolecules,
      moleculeSelectionId,
      currency,
      searchType,
      smartsSnapshot,
    });
    const sourceText = describeSearchSource(searchSource, macrocycleLabel);
    const queryNote = provenanceExtras.query ? ` · ${provenanceExtras.query.slice(0, 48)}` : '';
    const snapshot = createBaselineSnapshot({
      label: `Baseline · ${sourceText}`,
      provenance: `${filteredIndices.length} rows${queryNote} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
      items,
      searchSource,
      searchType,
      ownerKey: ownerKey || '',
    });
    setPinnedBaseline(snapshot);
    // Persist only when owner-scoped (or in standalone callers without ownerKey).
    if (ownerKey === undefined || ownerKey) writePinnedBaseline(snapshot);
    showMessage?.(`Pinned ${snapshot.count} filtered rows as comparison baseline.`);
  }, [
    filteredIndices, descriptorStatus.bySmiles, tableFamily, topMolecules, numericFields,
    selectedMolecules, moleculeSelectionId, currency, searchType, smartsSnapshot,
    searchSource, macrocycleLabel, provenanceExtras.query, ownerKey, showMessage,
  ]);

  const handleClearBaseline = useCallback(() => {
    setPinnedBaseline(null);
    writePinnedBaseline(null);
    if (comparisonMode === 'vs-baseline' && !comparisonBaseline) setComparisonMode('none');
    showMessage?.('Cleared pinned comparison baseline.');
  }, [comparisonMode, comparisonBaseline, showMessage]);

  // Self-contained CSV export over ALL currently filtered & sorted rows (not truncated to progressive batch).
  const handleExportFilteredCsv = useCallback(async () => {
    if (filteredIndices.length === 0 || exportingCsv) return;
    setExportingCsv(true);
    try {
      const [{ loadCompoundDescriptors }, { buildResultsCsv }] = await Promise.all([
        import('@/utils/compoundDescriptors'),
        import('@/utils/resultsExport'),
      ]);
      const rows = filteredIndices.map((idx) => topMolecules[idx]);
      const descriptors = await Promise.all(rows.map((mol) => (mol?.SMILES_STRING
        ? loadCompoundDescriptors(mol.SMILES_STRING).catch(() => null)
        : Promise.resolve(null))));
      const csv = buildResultsCsv(rows, descriptors, {
        similarity: searchType === 'similarity',
        ranks: filteredIndices.map((idx) => topMolecules[idx]?.rank || idx + 1),
      });
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
      const source = isMultiSource(searchSource) ? collectionsForSource(searchSource).join('+') : searchSource;
      const rdkitVersion = typeof window.rdkitModule?.version === 'function' ? window.rdkitModule.version() : '';
      const suffix = hasLocalViewTransform ? '-filtered' : '';
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `pyxis-${source}${suffix}-results-${stamp}${rdkitVersion ? `-rdkit${rdkitVersion}` : ''}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      showMessage?.(`Filtered CSV could not be exported: ${error.message}`, 'error');
    } finally {
      setExportingCsv(false);
    }
  }, [filteredIndices, exportingCsv, topMolecules, searchType, searchSource, hasLocalViewTransform, showMessage]);

  const renderOwnedRowByIndex = (idx) => {
    const mol = topMolecules[idx];
    const id = moleculeSelectionId(mol, idx);
    const code = mol.isStockRow ? mol.stockCode : mol.macrocycleCode;
    const smiles = rowSmiles(mol);
    return (
      <OwnedResultRow key={`${id}-${idx}`} mol={mol} idx={idx} code={code} mixed={isMultiSource(searchSource)}
        checked={selectedMolecules.has(id)} expanded={previewExpanded(mol.SMILES_STRING, code)}
        amountMg={mol.shopOffer ? selectedPacks[offerSelectionKey(mol.shopOffer)] : undefined}
        searchType={searchType} smartsSnapshot={smartsSnapshot} handleCheckboxChange={handleCheckboxChange}
        structurePreviewTrigger={structurePreviewTrigger} showMessage={showMessage} onSelectPack={handleSelectPack}
        visibleColumns={visibleColumns} currency={currency}
        descriptor={smiles ? descriptorStatus.bySmiles.get(smiles) || null : null} />
    );
  };

  // Preserve the exact fast path when no local sort or numeric filter is active.
  const renderOwnedRows = () => (
    hasLocalViewTransform
      ? filteredIndices.slice(0, localRenderedCount).map(renderOwnedRowByIndex)
      : visibleSmartsIndices.slice(0, effectiveRenderedOwnedCount).map(renderOwnedRowByIndex)
  );

  const activeRenderedCount = hasLocalViewTransform ? localRenderedCount : effectiveRenderedOwnedCount;
  const activeTotalCount = hasLocalViewTransform ? filteredIndices.length : baseIndices.length;
  const activeRevealMore = hasLocalViewTransform ? revealMoreLocalRows : onRevealMore;
  const activeScrollResetKey = hasLocalViewTransform ? `${scrollResetKey}-${localScrollResetKey}` : scrollResetKey;
  const emptyFilteredMessage = viewResult.hasActiveFilter && filteredIndices.length === 0 && baseIndices.length > 0
    ? 'No loaded rows match the active numeric or collection filters. Missing/unparseable structures are excluded unless “Include missing” is enabled.'
    : '';

  const effectiveExportCsv = onExportCsv || handleExportFilteredCsv;
  const effectiveExportingCsv = onExportCsv ? parentExportingCsv : exportingCsv;
  const showTable = viewMode === 'table' || viewMode === 'split';
  const showCharts = viewMode === 'charts' || viewMode === 'split';

  return (
    <>
      {active && <MoleculePreviewTooltip preview={structurePreview} id={structurePreviewId} />}
      <ResultToolbar
        tableFamily={tableFamily}
        searchType={searchType}
        currency={currency}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        sort={sort}
        onSortChange={setSort}
        columnLayout={columnLayout}
        visibleColumns={visibleColumns}
        onToggleColumn={handleToggleColumn}
        onMoveColumn={handleMoveColumn}
        onApplyColumnPreset={handleApplyColumnPreset}
        onResetColumns={handleResetColumns}
        numericFields={numericFields}
        numericFilters={numericFilters}
        activeNumericFilters={viewResult.activeNumericFilters}
        filterErrors={viewResult.filterErrors}
        excludedMissingByField={viewResult.excludedMissingByField}
        onNumericFilterChange={handleNumericFilterChange}
        onClearNumericFilter={handleClearNumericFilter}
        availableCollections={viewResult.availableCollections}
        collectionFilter={collectionFilter}
        onToggleCollection={handleToggleCollection}
        onClearAllFilters={handleClearAllFilters}
        filteredCount={filteredIndices.length}
        totalBaseCount={baseIndices.length}
        hiddenSelectedCount={hiddenByLocalFilterCount}
        descriptorStatus={descriptorStatus}
        pinnedBaseline={activeBaseline}
        onPinBaseline={handlePinBaseline}
        onClearBaseline={handleClearBaseline}
        onOpenReport={() => setReportOpen(true)}
        onExportFilteredCsv={onExportCsv ? null : handleExportFilteredCsv}
        exportingCsv={effectiveExportingCsv}
      />

      {showCharts && (
        <Suspense fallback={(
          <div role="status" className="mb-4 rounded-xl border border-slate-200 bg-white px-4 py-6 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
            Loading interactive dataset charts…
          </div>
        )}>
          <LazyResultCharts
            cohorts={comparisonCohorts}
            comparisonMode={comparisonMode}
            onComparisonModeChange={setComparisonMode}
            comparisonOptions={comparisonOptions}
            comparisonSummary={comparisonSummary}
            numericFields={numericFields}
            histogramFieldId={histogramFieldId}
            onHistogramFieldChange={setHistogramFieldId}
            scatterXFieldId={scatterXFieldId}
            onScatterXFieldChange={setScatterXFieldId}
            scatterYFieldId={scatterYFieldId}
            onScatterYFieldChange={setScatterYFieldId}
            currency={currency}
            onApplyBinFilter={handleApplyBinFilter}
            availableCollections={viewResult.availableCollections}
            collectionFilter={collectionFilter}
            onToggleCollection={handleToggleCollection}
            smartsSnapshot={smartsSnapshot}
            filteredIndices={filteredIndices}
            topMolecules={topMolecules}
            onToggleSelectRow={handleCheckboxChange}
            structurePreviewTrigger={structurePreviewTrigger}
            previewExpanded={previewExpanded}
            pinnedBaseline={activeBaseline}
            onPinBaseline={handlePinBaseline}
          />
        </Suspense>
      )}

      {showTable && (searchSource === "open" ? (
        <OpenResults
          getSelectAllState={effectiveGetSelectAllState} handleSelectAll={effectiveHandleSelectAll} searchType={searchType}
          topMolecules={topMolecules} isSmartsRowVisible={isSmartsRowVisible}
          selectedMolecules={selectedMolecules} handleCheckboxChange={handleCheckboxChange}
          setSearchCode={setSearchCode} handleMouseEnter={handleMouseEnter}
          handleMouseLeave={handleMouseLeave} moleculeLimit={moleculeLimit}
          showClipboardConfirmation={showClipboardConfirmation} showMessage={showMessage}
          ownedSearchSummary={ownedSearchSummary} openExportKind={openExportKind}
          downloadOpenExport={downloadOpenExport} structurePreviewTrigger={structurePreviewTrigger}
          previewExpanded={previewExpanded} smartsSnapshot={smartsSnapshot}
          moleculeSelectionId={moleculeSelectionId}
          visibleColumns={visibleColumns} sort={sort} onToggleSort={handleToggleSort}
          orderedIndices={filteredIndices} descriptorsBySmiles={descriptorStatus.bySmiles}
          renderedCount={localRenderedCount} totalCount={filteredIndices.length}
          onRevealMore={revealMoreLocalRows} active={active} scrollResetKey={activeScrollResetKey}
          emptyFilteredMessage={emptyFilteredMessage} onClearFilters={handleClearAllFilters}
        />
      ) : searchSource === "asinex" ? (
        <CatalogResults
          getSelectAllState={effectiveGetSelectAllState} handleSelectAll={effectiveHandleSelectAll} searchType={searchType}
          topMolecules={topMolecules} isSmartsRowVisible={isSmartsRowVisible}
          selectedMolecules={selectedMolecules} handleCheckboxChange={handleCheckboxChange}
          setSearchCode={setSearchCode} handleMouseEnter={handleMouseEnter}
          handleMouseLeave={handleMouseLeave} moleculeLimit={moleculeLimit}
          showClipboardConfirmation={showClipboardConfirmation} showMessage={showMessage}
          extractSmiles={extractSmiles} formatNumericValue={formatNumericValue}
          formatPriceWithCurrency={formatPriceWithCurrency} addToCart={addToCart}
          visibleColumns={visibleColumns} sort={sort} onToggleSort={handleToggleSort}
          orderedIndices={filteredIndices}
          emptyFilteredMessage={emptyFilteredMessage} onClearFilters={handleClearAllFilters}
        />
      ) : (
        <OwnedResults
          getSelectAllState={effectiveGetSelectAllState} handleSelectAll={effectiveHandleSelectAll} searchType={searchType}
          searchSource={searchSource} ownedSearchSummary={ownedSearchSummary}
          macrocycleResultMethodLabel={macrocycleResultMethodLabel} snapFpLabel={snapFpLabel}
          snapMetricLabel={snapMetricLabel} renderOwnedRows={renderOwnedRows}
          macrocycleLabel={macrocycleLabel}
          renderedCount={activeRenderedCount} totalCount={activeTotalCount}
          onRevealMore={activeRevealMore} active={active} scrollResetKey={activeScrollResetKey}
          visibleColumns={visibleColumns} sort={sort} onToggleSort={handleToggleSort}
          emptyFilteredMessage={emptyFilteredMessage} onClearFilters={handleClearAllFilters}
        />
      ))}

      {reportOpen && (
        <Suspense fallback={null}>
          <LazyResultReportModal
            open={reportOpen}
            onClose={() => setReportOpen(false)}
            draft={reportDraft}
            onDraftChange={setReportDraft}
            topMolecules={topMolecules}
            filteredIndices={filteredIndices}
            visibleSmartsIndices={baseIndices}
            selectedMolecules={selectedMolecules}
            moleculeSelectionId={moleculeSelectionId}
            descriptorsBySmiles={descriptorStatus.bySmiles}
            columnLayout={columnLayout}
            tableFamily={tableFamily}
            searchSource={searchSource}
            searchType={searchType}
            macrocycleLabel={macrocycleLabel}
            macrocycleResultMethodLabel={macrocycleResultMethodLabel}
            snapFpLabel={snapFpLabel}
            snapMetricLabel={snapMetricLabel}
            ownedSearchSummary={ownedSearchSummary}
            smartsSnapshot={smartsSnapshot}
            activeNumericFilters={viewResult.activeNumericFilters}
            collectionFilter={collectionFilter}
            sort={sort}
            currency={currency}
            provenanceExtras={provenanceExtras}
            comparisonMode={comparisonMode}
            onComparisonModeChange={setComparisonMode}
            comparisonOptions={comparisonOptions}
            comparisonSummary={comparisonSummary}
            histogram={reportHistogram}
            histogramField={reportHistogramField}
            scatter={reportScatter}
            scatterXField={reportScatterXField}
            scatterYField={reportScatterYField}
            onExportFilteredCsv={tableFamily !== TABLE_FAMILIES.CATALOG ? effectiveExportCsv : null}
            exportingCsv={effectiveExportingCsv}
            descriptorStatus={descriptorStatus}
            showMessage={showMessage}
          />
        </Suspense>
      )}
    </>
  );
}
