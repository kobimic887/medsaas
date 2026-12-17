import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { EyeIcon } from '@heroicons/react/24/outline';
import { ShoppingCartIcon } from '@heroicons/react/24/solid';
import { PolarSurfaceValue } from '@/components/CompoundDescriptorCells';
import { MoleculePreviewTooltip, useStructurePreview } from '@/components/MoleculePreview';
import { SmartsAnnotation } from '@/components/MultiSmartsFilter';
import { copyToClipboard } from '@/utils/copyToClipboard';
import { OWNED_SEARCH_MODES, collectionLabel, collectionsForSource, isMultiSource } from '@/utils/ownedSearch';
import { offerSelectionKey } from '@/utils/compoundSelection';
import { addShopPack, cartLineKey, isOwnedCartItem, readShopCart, shopCurrency, shopMoney, shopUnitCents, writeShopCart } from '@/utils/compoundShop';
import { OWNED_RENDER_STEP, shouldRevealMoreOnScroll } from './progressiveRows';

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
  return (
    <tr className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
      <td className="px-3 py-2.5">
        <input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label={`Select ${code}`}
          checked={checked} onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)} />
      </td>
      <td className="px-3 py-2.5">{idx + 1}</td>
      <td className="px-3 py-2.5 text-xs">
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
      <td className="px-3 py-2.5 text-xs" title="Dated supplier export lead time; unverified now">{mol.snapshotLeadTime || '—'}</td>
      <td className="px-3 py-2.5">
        <CompoundShopPacks offer={mol.shopOffer} onAdded={showMessage} amountMg={amountMg}
          onPackChange={handlePackChange} />
      </td>
      <td className="px-3 py-2.5"><PolarSurfaceValue smiles={mol.SMILES_STRING} /></td>
      <td className="px-3 py-2.5" title={mol.SIMILARITY == null ? undefined : `Similarity: ${mol.SIMILARITY}`}>
        {searchType !== 'similarity' ? <span className="font-semibold text-green-600 dark:text-green-400">✓</span> : <SimilarityScore value={mol.SIMILARITY} />}
      </td>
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

  return (
    isMultiSource(searchSource) ? (
      <ResultsFrame frameRef={frameRef} onScroll={handleFrameScroll}>
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {collectionsForSource(searchSource).map(collectionLabel).join(' + ')} · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : 'Similarity'}{searchType === 'similarity' ? ' · one list ranked by Morgan (ECFP4) binary Tanimoto, each score from its collection\'s engine' : ''} · every row keeps its collection · amounts and lead times are dated. Select rows for docking or ordering.
        </div>
        <table className="w-full min-w-[760px] table-fixed text-left text-sm">
          <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:text-slate-400">
            <tr>
              <th className="w-10 px-3 py-2.5 font-semibold"><input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label="Select all compounds" checked={selectAllState.checked} ref={(el) => { if (el) el.indeterminate = selectAllState.indeterminate; }} onChange={(e) => handleSelectAll(e.target.checked)} /></th>
              <th className="w-10 px-3 py-2.5 font-semibold">#</th>
              <th className="w-48 px-3 py-2.5 font-semibold">IDNUMBER · collection</th>
              <th className="w-28 px-3 py-2.5 font-semibold">Lead time</th>
              <th className="w-48 px-3 py-2.5 font-semibold">Pack size · price <span className="block text-xs font-normal">EUR / USD</span></th>
              <th className="w-20 px-3 py-2.5 font-semibold" title="Topological polar surface area, Å², calculated with RDKit">TPSA <span className="block text-xs font-normal normal-case">Å²</span></th>
              <th className="w-20 px-3 py-2.5 font-semibold">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>
            </tr>
          </thead>
          <tbody>{renderOwnedRows()}</tbody>
        </table>
        {footer}
      </ResultsFrame>
    ) : macrocycleLabel ? (
      <ResultsFrame frameRef={frameRef} onScroll={handleFrameScroll}>
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {macrocycleLabel} · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : `globally ranked by ${macrocycleResultMethodLabel} over Morgan (ECFP4)`} · RPX/VPX rows keep their source · export amounts and lead times are dated. Select rows for docking or ordering.
        </div>
        <table className="w-full min-w-[760px] table-fixed text-left text-sm">
          <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:text-slate-400">
            <tr>
              <th className="w-10 px-3 py-2.5 font-semibold"><input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label="Select all macrocycles" checked={selectAllState.checked} ref={(el) => { if (el) el.indeterminate = selectAllState.indeterminate; }} onChange={(e) => handleSelectAll(e.target.checked)} /></th>
              <th className="w-10 px-3 py-2.5 font-semibold">#</th>
              <th className="w-44 px-3 py-2.5 font-semibold">IDNUMBER</th>
              <th className="w-28 px-3 py-2.5 font-semibold">Lead time</th>
              <th className="w-48 px-3 py-2.5 font-semibold">Pack size · price <span className="block text-xs font-normal">EUR / USD</span></th>
              <th className="w-20 px-3 py-2.5 font-semibold" title="Topological polar surface area, Å², calculated with RDKit">TPSA <span className="block text-xs font-normal normal-case">Å²</span></th>
              <th className="w-20 px-3 py-2.5 font-semibold">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>
            </tr>
          </thead>
          <tbody>{renderOwnedRows()}</tbody>
        </table>
        {footer}
      </ResultsFrame>
    ) : (
      <ResultsFrame frameRef={frameRef} onScroll={handleFrameScroll}>
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
          Stock compounds · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : `ranked by ${snapFpLabel} ${snapMetricLabel} similarity`} · quantities and lead times are dated snapshots. Select rows for docking or ordering.
        </div>
        <table className="w-full min-w-[680px] text-left text-sm">
          <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:text-slate-400">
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
          </thead>
          <tbody>{renderOwnedRows()}</tbody>
        </table>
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
  moleculeSelectionId,
}) {
  const selectAllState = getSelectAllState();
  return (
    <ResultsFrame>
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
        <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:text-slate-400">
          <tr>
            <th className="px-3 py-2.5 font-semibold bg-white">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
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
        </thead>
        <tbody>
          {topMolecules.map((mol, idx) => {
            if (!isSmartsRowVisible(idx)) return null;
            const openMoleculeId = moleculeSelectionId(mol, idx);
            const isChecked = selectedMolecules.has(openMoleculeId);
            const openSmiles = mol.SMILES_STRING || "";
            return (
              <tr key={`${openMoleculeId}-${idx}`} className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
                <td className="px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-teal-700"
                  />
                </td>
                <td className="px-3 py-2.5">{mol.rank || (idx + 1)}</td>
                <td className="px-3 py-2.5" title={mol.SIMILARITY !== null && mol.SIMILARITY !== undefined ? `Morgan Tanimoto: ${mol.SIMILARITY}` : "N/A"}>
                  {searchType !== 'similarity' ? <span className="font-semibold text-green-600 dark:text-green-400">✓</span> : <SimilarityScore value={mol.SIMILARITY} />}
                </td>
                <td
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
                <td className="p-0 font-mono text-xs">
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
                <td className="px-3 py-2.5"><PolarSurfaceValue smiles={openSmiles} /></td>
                <td className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">{mol.sourceLabel || "ChEMBL"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ResultsFrame>
  );
}

export function CatalogResults({
  getSelectAllState, handleSelectAll, searchType, topMolecules, isSmartsRowVisible,
  selectedMolecules, handleCheckboxChange, setSearchCode, handleMouseEnter, handleMouseLeave,
  moleculeLimit, showClipboardConfirmation, showMessage, extractSmiles, formatNumericValue,
  formatPriceWithCurrency, addToCart,
}) {
  const selectAllState = getSelectAllState();
  return (
    <ResultsFrame>
      <table className="w-full text-left">
        <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:text-slate-400">
          <tr>
            <th className="px-3 py-2.5 font-semibold bg-white">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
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
        </thead>
        <tbody>
          {topMolecules.map((mol, idx) => {
            if (!isSmartsRowVisible(idx)) return null;
            const moleculeId = mol.ASINEX_ID || mol.id || `molecule-${idx}`;
            const uniqueKey = `${moleculeId}-${idx}`;
            const isChecked = selectedMolecules.has(moleculeId);

            return (
              <tr key={uniqueKey} className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
                <td className="px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-teal-700"
                  />
                </td>
                <td className="px-3 py-2.5">{idx + 1}</td>
                {searchType === "similarity" && (
                  <td className="px-3 py-2.5 font-mono font-semibold tabular-nums" title={mol.SIMILARITY ? `Similarity: ${mol.SIMILARITY}` : "N/A"}>
                    {searchType !== 'similarity' ? '✓' : mol.SIMILARITY !== null && mol.SIMILARITY !== undefined ? parseFloat(mol.SIMILARITY).toFixed(3) : 'N/A'}
                  </td>
                )}
              <td className="p-0">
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
                  {(mol.ASINEX_ID ? String(mol.ASINEX_ID).replace(/^ASN/i, "") : "N/A").toString().slice(0,moleculeLimit)}{(mol.ASINEX_ID ? String(mol.ASINEX_ID).replace(/^ASN/i, "") : "N/A").toString().length > moleculeLimit ? '...' : ''}
                </button>
              </td>
              <td className="p-0">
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
                  {(mol.IUPAC_NAME || "N/A").toString().slice(0,moleculeLimit)}{(mol.IUPAC_NAME || "N/A").toString().length > moleculeLimit ? '...' : ''}
                </button>
              </td>
              <td className="p-0 font-mono text-xs">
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
                  {(mol.SMILES_STRING || mol.SMILES || mol.smiles || "N/A").toString().slice(0,moleculeLimit)}{(mol.SMILES_STRING || mol.SMILES || mol.smiles || "N/A").toString().length > moleculeLimit ? '...' : ''}
                </button>
              </td>
              <td className="p-0 font-mono text-xs">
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
                  {(mol.INCHI || "N/A").toString().slice(0,moleculeLimit)}{(mol.INCHI || "N/A").toString().length > moleculeLimit ? '...' : ''}
                </button>
              </td>
              <td className="p-0 font-mono text-xs">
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
                  {(mol.INCHIKEY || "N/A").toString().slice(0,moleculeLimit)}{(mol.INCHIKEY || "N/A").toString().length > moleculeLimit ? '...' : ''}
                </button>
              </td>
              <td className="px-3 py-2.5" title={mol.BRUTTO_FORMULA || "N/A"}>{(mol.BRUTTO_FORMULA || "N/A").toString().slice(0,moleculeLimit)}{(mol.BRUTTO_FORMULA || "N/A").toString().length > moleculeLimit ? '...' : ''}</td>
              <td className="px-3 py-2.5" title={formatNumericValue(mol.MW_STRUCTURE)}>{formatNumericValue(mol.MW_STRUCTURE).toString().slice(0,moleculeLimit)}{formatNumericValue(mol.MW_STRUCTURE).toString().length > moleculeLimit ? '...' : ''}</td>
              <td className="px-3 py-2.5" title={formatNumericValue(mol.AVAILABLE_MG)}>{formatNumericValue(mol.AVAILABLE_MG).toString().slice(0,moleculeLimit)}{formatNumericValue(mol.AVAILABLE_MG).toString().length > moleculeLimit ? '...' : ''}</td>
              <td className="p-0" title={mol.PRICE_1MG ? formatPriceWithCurrency(mol.PRICE_1MG) : "-"}>
                <button type="button" disabled={!mol.PRICE_1MG} className="group w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-default dark:hover:bg-slate-800" onClick={() => addToCart(mol, 1, mol.PRICE_1MG)} aria-label={mol.PRICE_1MG ? `Add 1 mg to cart for ${formatPriceWithCurrency(mol.PRICE_1MG)}` : "1 mg unavailable"}>
                  <span>{(mol.PRICE_1MG ? formatPriceWithCurrency(mol.PRICE_1MG) : "-").toString().slice(0,moleculeLimit)}{(mol.PRICE_1MG ? formatPriceWithCurrency(mol.PRICE_1MG) : "-").toString().length > moleculeLimit ? '...' : ''}</span>
                  {mol.PRICE_1MG && <ShoppingCartIcon className="ml-2 inline-block h-5 w-5 text-brand-600 opacity-70 group-hover:opacity-100" aria-hidden="true" />}
                </button>
              </td>
              <td className="p-0" title={mol.PRICE_5MG ? formatPriceWithCurrency(mol.PRICE_5MG) : "-"}>
                <button type="button" disabled={!mol.PRICE_5MG} className="group w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-default dark:hover:bg-slate-800" onClick={() => addToCart(mol, 5, mol.PRICE_5MG)} aria-label={mol.PRICE_5MG ? `Add 5 mg to cart for ${formatPriceWithCurrency(mol.PRICE_5MG)}` : "5 mg unavailable"}>
                  <span>{(mol.PRICE_5MG ? formatPriceWithCurrency(mol.PRICE_5MG) : "-").toString().slice(0,moleculeLimit)}{(mol.PRICE_5MG ? formatPriceWithCurrency(mol.PRICE_5MG) : "-").toString().length > moleculeLimit ? '...' : ''}</span>
                  {mol.PRICE_5MG && <ShoppingCartIcon className="ml-2 inline-block h-5 w-5 text-brand-600 opacity-70 group-hover:opacity-100" aria-hidden="true" />}
                </button>
              </td>
              <td className="p-0" title={mol.PRICE_10MG ? formatPriceWithCurrency(mol.PRICE_10MG) : "-"}>
                <button type="button" disabled={!mol.PRICE_10MG} className="group w-full p-2 text-left hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-default dark:hover:bg-slate-800" onClick={() => addToCart(mol, 10, mol.PRICE_10MG)} aria-label={mol.PRICE_10MG ? `Add 10 mg to cart for ${formatPriceWithCurrency(mol.PRICE_10MG)}` : "10 mg unavailable"}>
                  <span>{(mol.PRICE_10MG ? formatPriceWithCurrency(mol.PRICE_10MG) : "-").toString().slice(0,moleculeLimit)}{(mol.PRICE_10MG ? formatPriceWithCurrency(mol.PRICE_10MG) : "-").toString().length > moleculeLimit ? '...' : ''}</span>
                  {mol.PRICE_10MG && <ShoppingCartIcon className="ml-2 inline-block h-5 w-5 text-brand-600 opacity-70 group-hover:opacity-100" aria-hidden="true" />}
                </button>
              </td>
            </tr>
          )
          })}
        </tbody>
      </table>
    </ResultsFrame>
  );
}

// Lazy-loaded results surface for Home. Keeps structure previews, descriptor
// cells, SMARTS row annotations and table rendering out of the initial load.
export default function SimulationResultTables({
  active, searchSource, searchType, topMolecules, visibleSmartsIndices,
  effectiveRenderedOwnedCount, selectedMolecules, selectedPacks,
  getSelectAllState, handleSelectAll, handleCheckboxChange, handleSelectPack,
  isSmartsRowVisible, setSearchCode, moleculeLimit, showClipboardConfirmation,
  showMessage, ownedSearchSummary, openExportKind, downloadOpenExport,
  smartsSnapshot, extractSmiles, formatNumericValue, formatPriceWithCurrency,
  addToCart, macrocycleResultMethodLabel, snapFpLabel, snapMetricLabel,
  macrocycleLabel, onRevealMore, scrollResetKey, moleculeSelectionId,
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

  useEffect(() => {
    if (!active) closeStructurePreview();
  }, [active, closeStructurePreview]);

  const renderOwnedRows = () => visibleSmartsIndices.slice(0, effectiveRenderedOwnedCount).map((idx) => {
    const mol = topMolecules[idx];
    const id = moleculeSelectionId(mol, idx);
    const code = mol.isStockRow ? mol.stockCode : mol.macrocycleCode;
    return (
      <OwnedResultRow key={`${id}-${idx}`} mol={mol} idx={idx} code={code} mixed={isMultiSource(searchSource)}
        checked={selectedMolecules.has(id)} expanded={previewExpanded(mol.SMILES_STRING, code)}
        amountMg={mol.shopOffer ? selectedPacks[offerSelectionKey(mol.shopOffer)] : undefined}
        searchType={searchType} smartsSnapshot={smartsSnapshot} handleCheckboxChange={handleCheckboxChange}
        structurePreviewTrigger={structurePreviewTrigger} showMessage={showMessage} onSelectPack={handleSelectPack} />
    );
  });

  return (
    <>
      {active && <MoleculePreviewTooltip preview={structurePreview} id={structurePreviewId} />}
      {searchSource === "open" ? (
        <OpenResults
          getSelectAllState={getSelectAllState} handleSelectAll={handleSelectAll} searchType={searchType}
          topMolecules={topMolecules} isSmartsRowVisible={isSmartsRowVisible}
          selectedMolecules={selectedMolecules} handleCheckboxChange={handleCheckboxChange}
          setSearchCode={setSearchCode} handleMouseEnter={handleMouseEnter}
          handleMouseLeave={handleMouseLeave} moleculeLimit={moleculeLimit}
          showClipboardConfirmation={showClipboardConfirmation} showMessage={showMessage}
          ownedSearchSummary={ownedSearchSummary} openExportKind={openExportKind}
          downloadOpenExport={downloadOpenExport} structurePreviewTrigger={structurePreviewTrigger}
          previewExpanded={previewExpanded} smartsSnapshot={smartsSnapshot}
          moleculeSelectionId={moleculeSelectionId}
        />
      ) : searchSource === "asinex" ? (
        <CatalogResults
          getSelectAllState={getSelectAllState} handleSelectAll={handleSelectAll} searchType={searchType}
          topMolecules={topMolecules} isSmartsRowVisible={isSmartsRowVisible}
          selectedMolecules={selectedMolecules} handleCheckboxChange={handleCheckboxChange}
          setSearchCode={setSearchCode} handleMouseEnter={handleMouseEnter}
          handleMouseLeave={handleMouseLeave} moleculeLimit={moleculeLimit}
          showClipboardConfirmation={showClipboardConfirmation} showMessage={showMessage}
          extractSmiles={extractSmiles} formatNumericValue={formatNumericValue}
          formatPriceWithCurrency={formatPriceWithCurrency} addToCart={addToCart}
        />
      ) : (
        <OwnedResults
          getSelectAllState={getSelectAllState} handleSelectAll={handleSelectAll} searchType={searchType}
          searchSource={searchSource} ownedSearchSummary={ownedSearchSummary}
          macrocycleResultMethodLabel={macrocycleResultMethodLabel} snapFpLabel={snapFpLabel}
          snapMetricLabel={snapMetricLabel} renderOwnedRows={renderOwnedRows}
          macrocycleLabel={macrocycleLabel}
          renderedCount={effectiveRenderedOwnedCount} totalCount={visibleSmartsIndices.length}
          onRevealMore={onRevealMore} active={active} scrollResetKey={scrollResetKey}
        />
      )}
    </>
  );
}
