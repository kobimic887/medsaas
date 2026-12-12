import {
  ArrowDownTrayIcon,
  ChevronDownIcon,
  EyeIcon,
  MagnifyingGlassIcon,
} from "@heroicons/react/24/outline";
import { ShoppingCartIcon } from '@heroicons/react/24/solid';
import {
  Alert,
  Card,
  CardBody,
  Spinner,
  Typography,
} from "@material-tailwind/react";
import {
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { PolarSurfaceValue } from '@/components/CompoundDescriptorCells';
import { MoleculePreviewTooltip, useStructurePreview } from '@/components/MoleculePreview';
import { SearchHistory, recordCompoundSearch, takeQueuedSavedSearch } from '@/components/SearchHistory';
import { MultiSmartsFilter, SmartsAnnotation } from '@/components/MultiSmartsFilter';
import { selectVisibleSmartsRows, smartsVisibleIndices } from '@/utils/multiSmarts';
import { convertPriceToEuro, formatPrice } from '@/utils/algo/algo';
import { withAppBase } from "@/utils/appEnv";
import { addShopPack, cartLineKey, isOwnedCartItem, readShopCart, shopCurrency, shopMoney, shopUnitCents, writeShopCart } from '@/utils/compoundShop';
import { addSelectedShopPacks, offerSelectionKey } from '@/utils/compoundSelection';
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { copyToClipboard } from '@/utils/copyToClipboard';
import { loadCompoundDescriptors } from '@/utils/compoundDescriptors';
import { buildResultsCsv } from '@/utils/resultsExport';
import { appendUniqueMacrocycleRows, macrocycleResultsFromPayload } from '@/utils/macrocycleResults';
import { openResultsFromPayload } from '@/utils/openResults';
import { OWNED_COLLECTIONS, OWNED_SEARCH_MODES, appendUniqueOwnedRows, collectionLabel, collectionsForSource, isMultiSource, ownedRowsFromPayload, ownedSearchSourceParams, parseSearchQueries, searchModesFromStatus, sourceForCollections } from '@/utils/ownedSearch';
import { cartItemFromCatalogPrice } from '@/utils/stockOffers';
import { appendUniqueStockRows, stockResultsFromPayload } from '@/utils/stockResults';
import { clearViewerStorage, markViewerHandoff, normalizePdbId, rcsbPdbDownloadUrl } from '@/utils/viewerStorage';
import { fetchWithGatewayRetry } from "@/utils/gatewayRetry";

const MACROCYCLE_SOURCES = Object.freeze({
  both: { label: 'Macrocycles', count: 2368630 },
  real: { label: 'Real macrocycles', count: 18190 },
  virtual: { label: 'Virtual macrocycles', count: 2350440 },
});

// One short line per collection so the header never describes a source the
// researcher is not searching (the macrocycle line used to show for stock).
const SOURCE_BLURBS = Object.freeze({
  stock: 'Search small-molecule screening stock by structure.',
  both: 'Search real and virtual macrocycles together, or filter that collection below.',
  real: 'Search the real macrocycle stock.',
  virtual: 'Search the virtual macrocycle designs.',
  open: 'Discover related structures in the open ChEMBL collection.',
});
const sourceBlurb = (source) => SOURCE_BLURBS[source]
  || (isMultiSource(source) ? `Search ${collectionsForSource(source).map(collectionLabel).join(', ')} together as one ranked list.` : SOURCE_BLURBS.stock);

// Small molecules and Macrocycles each have two sub-collections; Open is separate.
const COLLECTION_GROUPS = Object.freeze([
  { title: 'Small molecules', detail: 'Stock 630,646 · Virtual 6,717,749', collections: ['stock', 'smallvirtual'] },
  { title: 'Macrocycles', detail: 'RPX 18,171 · VPX 2,347,736', collections: ['real', 'virtual'] },
]);

// Local mirror of the server allowlist labels (docs/DATA-STOCK-COMPOUNDS.md).
// Prefer stockStatus.capabilities when the status probe succeeded; these keep
// the selects honest before/without a status payload.
const STOCK_FP_FALLBACK_OPTIONS = Object.freeze([
  { value: 'morgan', label: 'Morgan (ECFP4)' },
  { value: 'maccs', label: 'MACCS keys (166-bit)' },
  { value: 'feat_morgan', label: 'Feature Morgan (FCFP4)' },
  { value: 'atom_pair', label: 'Atom pair' },
  { value: 'torsion', label: 'Topological torsion' },
  { value: 'rdkit', label: 'RDKit path' },
]);
const STOCK_METRIC_FALLBACK_OPTIONS = Object.freeze([
  { value: 'tanimoto', label: 'Tanimoto (binary)' },
  { value: 'dice', label: 'Dice (binary)' },
]);

// Local mirror of the macrocycle metric labels (server/utils/macrocycleSearch.js).
// The real option list comes from the dataset's status capabilities, because a
// binary-only index cannot score the count metrics; before the status resolves
// only the binary default is offered. Count metrics are a Pyxis method — the
// labels never claim MOE ctanimoto and the scores are not MOE-comparable.
const MACROCYCLE_METRIC_FALLBACK_OPTIONS = Object.freeze([
  { value: 'tanimoto', label: 'Tanimoto (binary)' },
]);

function stockChoiceLabel(options, value, fallback) {
  const match = Array.isArray(options) ? options.find((o) => o && o.value === value) : null;
  return (match && match.label) || fallback;
}

const plural = (count, singular, pluralForm = `${singular}s`) => `${count} ${count === 1 ? singular : pluralForm}`;

const queryFieldLabel = (catalog, mode) => (catalog ? 'ID, SMILES, or name' : mode === 'id' ? 'Compound IDs' : mode === 'substructure' ? 'Query SMILES or SMARTS' : 'Query SMILES');

// The visible caption sits in the query header next to the Paste/Draw switch.
function CompoundQueryField({ value, onChange, catalog, mode = 'similarity', describedBy }) {
  const id = useId();
  return (
    <div className="flex w-full flex-col gap-1.5">
      <label htmlFor={id} className="sr-only">{queryFieldLabel(catalog, mode)}</label>
      <textarea
        id={id}
        value={value}
        onChange={onChange}
        rows={3}
        spellCheck={false}
        autoCapitalize="none"
        aria-describedby={describedBy}
        placeholder={catalog ? 'Paste an identifier or structure here…' : mode === 'id' ? 'One compound ID per line, or separated by commas…' : 'One structure per line, or separated by commas…'}
        className="min-h-[96px] w-full resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 font-mono text-sm leading-relaxed text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:text-slate-50"
      />
    </div>
  );
}

// Radio group drawn as a segmented control. The inputs stay real radios
// (keyboard arrows, form semantics); only the visuals change.
function SegmentedControl({ legend, name, value, options, onChange, size = 'md', describedBy }) {
  const pad = size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-2 py-1.5 text-xs sm:px-[0.625rem] sm:text-sm';
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby={describedBy}>
      <legend className="sr-only">{legend}</legend>
      <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-950">
        {options.map((option) => (
          <label key={option.value} title={option.title} className="relative min-w-0 flex-auto" {...(option.labelProps || {})}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
              className="peer sr-only"
              {...(option.inputProps || {})}
            />
            <span className={`block cursor-pointer whitespace-nowrap rounded-lg text-center font-medium text-slate-600 transition-colors hover:text-slate-900 peer-checked:bg-slate-900 peer-checked:text-white peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-disabled:cursor-not-allowed peer-disabled:opacity-40 peer-disabled:hover:text-slate-600 dark:text-slate-300 dark:hover:text-white dark:peer-checked:bg-brand-500 dark:peer-checked:text-slate-950 ${pad}`}>
              {option.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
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

// Compact labels for the search-type control; the full names stay in OWNED_SEARCH_MODES.
const SHORT_MODE_LABELS = Object.freeze({ id: 'ID', exact: 'Exact', substructure: 'Substructure' });

// ⚠ Bootstrap 5's stylesheet is loaded app-wide (index.html, for the marketing
// pages). Its spacing utilities share Tailwind's names with !important and a
// different scale: p-3/px-3/gap-3 = 1rem, p-4/gap-4/mb-4 = 1.5rem, p-5 = 3rem,
// and `.border` forces Bootstrap's border colour. Values 0–2 and fractional steps
// match; use an arbitrary value (p-[1rem]) when an exact 3/4/5 step matters.
const SECONDARY_BUTTON = 'inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 transition-colors hover:border-slate-400 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:text-slate-100 dark:hover:border-slate-500 dark:hover:bg-slate-800';
const FIELD_INPUT = 'h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:text-slate-50';
const FIELD_LABEL = 'mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300';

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

function catalogRowsFromResponse(result) {
  if (Array.isArray(result)) return result;
  if (!result || typeof result !== 'object') return [];

  if (Array.isArray(result.data)) return result.data;
  if (Array.isArray(result.molecules)) return result.molecules;
  if (Array.isArray(result.list)) return result.list;
  if (Array.isArray(result.items)) return result.items;
  if (Array.isArray(result.rows)) return result.rows;
  if (Array.isArray(result.results)) return result.results;

  if (result.data && typeof result.data === 'object') return [result.data];
  return result.ASINEX_ID || result.BAS_CODE || result.bas_code || result.id_number || result.id
    ? [result]
    : [];
}

function normalizeCatalogMolecule(molecule = {}) {
  return {
    ...molecule,
    ASINEX_ID: molecule.ASINEX_ID || molecule.BAS_CODE || molecule.bas_code || molecule.basCode || molecule.id_number || molecule.id,
    CATALOG_ROW_ID: molecule.CATALOG_ROW_ID || molecule.id_number || molecule.id,
    SMILES_STRING: molecule.SMILES_STRING || molecule.SMILES || molecule.smiles_string || molecule.smiles,
    BRUTTO_FORMULA: molecule.BRUTTO_FORMULA || molecule.brutto_formula || molecule.formula,
    MW_STRUCTURE: molecule.MW_STRUCTURE ?? molecule.mol_weight ?? molecule.molecular_weight,
    AVAILABLE_MG: molecule.AVAILABLE_MG ?? molecule.available_mg,
    // The original catalog API's per-compound pack prices, taken from this
    // row's own browse/search response (browse sends price_*mg; /api4 search
    // rows add price_2mg). Owner decision 2026-09-13: display and basket
    // exactly these — never a separate quote lookup.
    PRICE_1MG: molecule.PRICE_1MG ?? molecule.price_1mg,
    PRICE_2MG: molecule.PRICE_2MG ?? molecule.price_2mg,
    PRICE_5MG: molecule.PRICE_5MG ?? molecule.price_5mg,
    PRICE_10MG: molecule.PRICE_10MG ?? molecule.price_10mg,
    IUPAC_NAME: molecule.IUPAC_NAME || molecule.iupac_name || "N/A",
    INCHI: molecule.INCHI || molecule.inchi || "N/A",
    INCHIKEY: molecule.INCHIKEY || molecule.inchikey || "N/A",
    SIMILARITY: molecule.SIMILARITY ?? molecule.similarity ?? molecule.Similarity ?? null,
  };
}

/** Prefer plain wording over bare "HTTP 502: Bad Gateway". */
function describeUpstreamHttpError(status, statusText = '', bodyHint = '', kind = 'catalog') {
  if (status === 502 || status === 503 || status === 504) {
    if (kind === 'docking') return 'Upstream docking service failed. Please try again.';
    if (kind === 'stock') return 'Stock-compound search is temporarily unavailable. Please try again.';
    if (kind === 'open') return 'Open compounds search is temporarily unavailable. Please try again.';
    return 'Catalog is temporarily unavailable. Please try again shortly.';
  }
  const base = `HTTP ${status}${statusText ? `: ${statusText}` : ''}`;
  if (!bodyHint) return base;
  const trimmed = String(bodyHint).trim().slice(0, 200);
  return trimmed ? `${base} - ${trimmed}` : base;
}


export function Simulation({ active = true }) {
  // Popup state for clipboard copy
  const [showClipboardPopup, setShowClipboardPopup] = useState(false);
  // State for toggling simulation inputs
  const [showSimInputs, setShowSimInputs] = useState(false);
  const [showDiffDockInputs, setShowDiffDockInputs] = useState(false);
  const [searchCode, setSearchCode] = useState("");
  const [searchResult, setSearchResult] = useState(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");

  const [simPdbId, setSimPdbId] = useState("");
  const [diffDockPdbId, setDiffDockPdbId] = useState("");
  const [diffDockLigandId, setDiffDockLigandId] = useState("");
  const [simResult, setSimResult] = useState(null);
  const [simLoading, setSimLoading] = useState(false);
  const [simElapsedSeconds, setSimElapsedSeconds] = useState(0);
  const [simError, setSimError] = useState("");
  const [diffDockResult, setDiffDockResult] = useState(null);
  const [diffDockLoading, setDiffDockLoading] = useState(false);
  const [diffDockError, setDiffDockError] = useState("");
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState(''); // 'success', 'error', or ''
  const [topMolecules, setTopMolecules] = useState([]);
  const [smartsResult, setSmartsResult] = useState(null);
  const [smartsFiltering, setSmartsFiltering] = useState(false);
  const smartsFilterPausedRef = useRef(false);
  useEffect(() => { smartsFilterPausedRef.current = smartsFiltering; }, [smartsFiltering]);
  // A completed local check belongs to one exact loaded-row snapshot. A new
  // query/page must never inherit another snapshot's matches or row indices.
  const smartsSnapshot = smartsResult?.rows === topMolecules ? smartsResult : null;
  const visibleSmartsIndices = smartsVisibleIndices(topMolecules, smartsSnapshot);
  const visibleSmartsIndexSet = new Set(visibleSmartsIndices);
  const isSmartsRowVisible = (index) => visibleSmartsIndexSet.has(index);
  const [topLoading, setTopLoading] = useState(false);
  const [topError, setTopError] = useState("");

  const [searchType, setSearchType] = useState("similarity"); // Add searchType state
  const [ownedSearchStatus, setOwnedSearchStatus] = useState({});
  const [ownedSearchSummary, setOwnedSearchSummary] = useState(null);
  const ownedSearchStatusRef = useRef({});
  const ownedSearchRequestRef = useRef(null);
  // Pyxis-owned snapshots and explicit ChEMBL discovery are the supported
  // sources in every build. An unavailable source never switches to a supplier.
  const [searchSource, setSearchSource] = useState("stock");
  const [stockStatus, setStockStatus] = useState(null); // null | { state: 'loading' } | { state: 'available', dataset } | { state: 'unavailable', reason }
  const stockStatusRequestRef = useRef(0);
  const [openStatus, setOpenStatus] = useState(null); // null | loading | available | unavailable
  const openStatusRequestRef = useRef(0);
  const [macrocycleStatus, setMacrocycleStatus] = useState({});
  // Macrocycle similarity method. One metric applies to both macrocycle
  // sources; switching corpus resets it, and the status payload clamps it to
  // what that dataset can actually score.
  const [macrocycleSimilarityMetric, setMacrocycleSimilarityMetric] = useState('tanimoto');
  const macrocycleStatusRequestRef = useRef(0);
  // Stock/open pagination is by offset over a stable ranking, never by a
  // parsed compound code (ASINEX IDs like "ASN 04188606" are strings).
  const [stockOffset, setStockOffset] = useState(0); // next offset for stock/open pages
  const [openMaxResults, setOpenMaxResults] = useState(100);
  const openMaxResultsRef = useRef(100);
  const [openExportKind, setOpenExportKind] = useState(''); // '' | 'csv' | 'sdf'
  const [resultsExporting, setResultsExporting] = useState(false);
  const [openUseAi, setOpenUseAi] = useState(true);
  const openUseAiRef = useRef(true);
  const [openInstruction, setOpenInstruction] = useState('');
  const openInstructionRef = useRef('');
  const [openAiStage, setOpenAiStage] = useState(''); // human-readable stage label
  const [openAiExplanation, setOpenAiExplanation] = useState('');
  // Full ranked AI result set — pagination slices locally so we do not re-call the model.
  const openRankedCacheRef = useRef(null);
  const [queryType, setQueryType] = useState("text"); // Compact entry keeps results visible on first load
  const [editorExpanded, setEditorExpanded] = useState(false);
  const [editorVisited, setEditorVisited] = useState(false);
  const [editorState, setEditorState] = useState('loading');
  const [editorReloadKey, setEditorReloadKey] = useState(0);
  const [searchNotice, setSearchNotice] = useState('');
  const moleculeLimit = 30;
  const [similarityThreshold, setSimilarityThreshold] = useState(0.7); // Similarity threshold (0-1)
  // Stock fingerprint + metric (binary RDKit only). Defaults match the server
  // and the engine; changing either invalidates the current ranking like threshold.
  const [stockFingerprintType, setStockFingerprintType] = useState('morgan');
  const [stockSimilarityMetric, setStockSimilarityMetric] = useState('tanimoto');
  const [molWeightMin, setMolWeightMin] = useState(0); // Molecular weight minimum (0-1000)
  const [molWeightMax, setMolWeightMax] = useState(1000); // Molecular weight maximum (0-1000)
  const [lastFromId, setLastFromId] = useState(0); // Track last fromId for pagination
  const [isSearchActive, setIsSearchActive] = useState(false); // Track if search is active
  const [lastSearchQuery, setLastSearchQuery] = useState(""); // Track last search query

  const [cart, setCart] = useState([]);
  
  // Pagination state
  const [currentPage, setCurrentPage] = useState(0);
  const [_allMolecules, setAllMolecules] = useState([]);
  const [hasMore, setHasMore] = useState(true);
  const [initialLoading, setInitialLoading] = useState(true);
  const [catalogSettled, setCatalogSettled] = useState(false);
  const [pageSize, setPageSize] = useState(10);
  
  // Hover preview state
  const {
    preview: structurePreview,
    tooltipId: structurePreviewId,
    show: handleMouseEnter,
    hide: handleMouseLeave,
    close: closeStructurePreview,
    triggerProps: structurePreviewTrigger,
  } = useStructurePreview();

  useEffect(() => {
    if (!active) {
      closeStructurePreview();
      setShowClipboardPopup(false);
      setMessage('');
    }
  }, [active, closeStructurePreview]);
  
  // Checkbox selection state
  const [selectedMolecules, setSelectedMolecules] = useState(new Set());
  const simStartedAtRef = useRef(0);
  const [selectedPacks, setSelectedPacks] = useState({});

  useEffect(() => {
    if (!topMolecules.length) setSelectedPacks({});
  }, [topMolecules]);

  useEffect(() => {
    if (!simLoading) {
      simStartedAtRef.current = 0;
      setSimElapsedSeconds(0);
      return undefined;
    }
    if (!simStartedAtRef.current) simStartedAtRef.current = Date.now();
    if (!active) return undefined;
    const startedAt = simStartedAtRef.current;
    const updateElapsed = () => setSimElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [active, simLoading]);
  
  // Currency conversion state
  const [currency, setCurrency] = useState('USD');
  const [exchangeRate, setExchangeRate] = useState(1);
  const [_userCountry, setUserCountry] = useState('US');

  // Refs to prevent infinite loops in scroll handler
  const hasMoreRef = useRef(true);
  const topLoadingRef = useRef(false);
  const currentPageRef = useRef(0);
  const initialLoadingRef = useRef(true);
  const isLoadingPageRef = useRef(false); // Prevent multiple simultaneous requests
  const ketcherIframeRef = useRef(null);
  const editorReadyTimerRef = useRef(null);
  const simulationControllerRef = useRef(null);
  const diffDockControllerRef = useRef(null);
  const diffDockSubmittedLigandRef = useRef('');
  const simHandoffRef = useRef(null);
  const diffDockHandoffRef = useRef(null);
  const isSearchActiveRef = useRef(false);
  const lastSearchQueryRef = useRef("");
  const lastFromIdRef = useRef(0);
  const searchTypeRef = useRef(searchType);
  const searchSourceRef = useRef(searchSource);
  const stockStatusRef = useRef(stockStatus);
  const openStatusRef = useRef(openStatus);
  const macrocycleStatusRef = useRef(macrocycleStatus);
  const stockOffsetRef = useRef(stockOffset);
  const pageSizeRef = useRef(pageSize);
  const similarityThresholdRef = useRef(similarityThreshold);
  const stockFingerprintTypeRef = useRef(stockFingerprintType);
  const stockSimilarityMetricRef = useRef(stockSimilarityMetric);
  const macrocycleSimilarityMetricRef = useRef(macrocycleSimilarityMetric);
  // Method used for the visible macrocycle result set (snapshot on a fresh
  // search), so result banners stay honest if the selector changes afterwards.
  const lastMacrocycleMethodRef = useRef(null);
  // Method actually used for the visible stock result set (set on first page of
  // a fresh search). Banners for results read this snapshot, not the live selects.
  const lastStockMethodRef = useRef(null);
  const molWeightMinRef = useRef(molWeightMin);
  const molWeightMaxRef = useRef(molWeightMax);
  const browseControllerRef = useRef(null);
  const browseRequestIdRef = useRef(0);
  const searchControllerRef = useRef(null);
  const searchRequestIdRef = useRef(0);
  const messageTimerRef = useRef(null);
  const clipboardTimerRef = useRef(null);
  const resultDownloadControllerRef = useRef(null);
  const [resultDownloadKind, setResultDownloadKind] = useState('');

  const navigate = useNavigate();

  const showMessage = (text, type = 'success', duration = 4000) => {
    if (messageTimerRef.current) window.clearTimeout(messageTimerRef.current);
    setMessage(text);
    setMessageType(type);
    if (duration > 0) {
      messageTimerRef.current = window.setTimeout(() => {
        setMessage('');
        setMessageType('');
        messageTimerRef.current = null;
      }, duration);
    }
  };

  const showClipboardConfirmation = () => {
    if (clipboardTimerRef.current) window.clearTimeout(clipboardTimerRef.current);
    setShowClipboardPopup(true);
    clipboardTimerRef.current = window.setTimeout(() => {
      setShowClipboardPopup(false);
      clipboardTimerRef.current = null;
    }, 3000);
  };
  
  // Update refs when state changes
  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  useEffect(() => {
    topLoadingRef.current = topLoading;
  }, [topLoading]);

  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    initialLoadingRef.current = initialLoading;
  }, [initialLoading]);

  useEffect(() => {
    isSearchActiveRef.current = isSearchActive;
  }, [isSearchActive]);

  useEffect(() => {
    lastSearchQueryRef.current = lastSearchQuery;
    lastFromIdRef.current = lastFromId;
    searchTypeRef.current = searchType;
    searchSourceRef.current = searchSource;
    pageSizeRef.current = pageSize;
    similarityThresholdRef.current = similarityThreshold;
    stockFingerprintTypeRef.current = stockFingerprintType;
    stockSimilarityMetricRef.current = stockSimilarityMetric;
    macrocycleSimilarityMetricRef.current = macrocycleSimilarityMetric;
    molWeightMinRef.current = molWeightMin;
    molWeightMaxRef.current = molWeightMax;
  }, [lastSearchQuery, lastFromId, searchType, searchSource, pageSize, similarityThreshold, stockFingerprintType, stockSimilarityMetric, macrocycleSimilarityMetric, molWeightMin, molWeightMax]);

  useEffect(() => {
    stockStatusRef.current = stockStatus;
  }, [stockStatus]);

  useEffect(() => {
    openStatusRef.current = openStatus;
  }, [openStatus]);

  useEffect(() => {
    macrocycleStatusRef.current = macrocycleStatus;
  }, [macrocycleStatus]);

  useEffect(() => {
    ownedSearchStatusRef.current = ownedSearchStatus;
  }, [ownedSearchStatus]);

  useEffect(() => {
    // These controls define the result set, so a prior batch cursor/outcome
    // must not survive a method or threshold change. Without the cursor, Load more
    // would re-run the batch/ID text as plain similarity, so stop paging instead.
    if (ownedSearchRequestRef.current) {
      hasMoreRef.current = false;
      setHasMore(false);
    }
    ownedSearchRequestRef.current = null;
    setOwnedSearchSummary(null);
  }, [searchSource, searchType, similarityThreshold, stockFingerprintType, stockSimilarityMetric, macrocycleSimilarityMetric]);

  useEffect(() => {
    const controller = new AbortController();
    const token = getAuthToken();
    const source = searchSource;
    setOwnedSearchStatus((previous) => ({ ...previous, [source]: { state: 'loading' } }));
    const { source: apiSource, sources } = ownedSearchSourceParams(source);
    const query = new URLSearchParams({ source: apiSource, ...(sources ? { sources: sources.join(',') } : {}) });
    fetch(`${API_CONFIG.buildApiUrl('/owned-search/status')}?${query}`, {
      signal: controller.signal,
      headers: { accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }).then(async (response) => {
      const payload = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      setOwnedSearchStatus((previous) => ({ ...previous, [source]: response.ok && payload?.available === true
        ? { ...payload, state: 'available' }
        : { state: 'unavailable', available: false, reason: payload?.reason || payload?.error || 'Additional search methods are unavailable for this collection.' } }));
    }).catch((error) => {
      if (error.name !== 'AbortError') setOwnedSearchStatus((previous) => ({ ...previous, [source]: { state: 'unavailable', available: false, reason: error.message } }));
    });
    return () => controller.abort();
  }, [searchSource]);

  useEffect(() => {
    openMaxResultsRef.current = openMaxResults;
  }, [openMaxResults]);

  useEffect(() => {
    openUseAiRef.current = openUseAi;
  }, [openUseAi]);

  useEffect(() => {
    openInstructionRef.current = openInstruction;
  }, [openInstruction]);

  useEffect(() => {
    stockOffsetRef.current = stockOffset;
  }, [stockOffset]);

  // Owned search responses carry authenticated offers; there are no per-row
  // supplier pricing lookups. The server revalidates every pack at checkout.
  // (The former per-scroll pack-quote batches re-rendered the whole table
  // mid-scroll as each slow upstream response landed — the reported slowdown.)

  useEffect(() => () => {
    browseControllerRef.current?.abort();
    searchControllerRef.current?.abort();
    resultDownloadControllerRef.current?.abort();
    simulationControllerRef.current?.abort();
    diffDockControllerRef.current?.abort();
    window.clearTimeout(editorReadyTimerRef.current);
    // Invalidate an in-flight stock/open availability check when leaving the page.
    stockStatusRequestRef.current += 1;
    openStatusRequestRef.current += 1;
    macrocycleStatusRequestRef.current += 1;
    if (messageTimerRef.current) window.clearTimeout(messageTimerRef.current);
    if (clipboardTimerRef.current) window.clearTimeout(clipboardTimerRef.current);
  }, []);

  // Owned-shop returns are verified on Compound orders. URL query parameters
  // never authorize clearing a basket or reporting a successful payment.


  // Function to fetch molecules from /asinex/all/x_10
  const fetchAllMolecules = async (page = 0, append = false, requestedPageSize = pageSizeRef.current) => {
    // Catalog browsing must never populate a stock/open result table, including after
    // a rejected query or while a new search is still pending.
    if (searchSourceRef.current !== 'asinex' || searchControllerRef.current) return;
    // Only the infinite-scroll path needs this guard — it fires from a scroll handler
    // and would otherwise queue the same page repeatedly. A fresh (non-append) load
    // must never be blocked by it: that path aborts whatever is in flight and replaces
    // it, so returning early here left the catalog permanently empty whenever the
    // mount effect ran twice (its first request aborted, its second one swallowed).
    if (append && isLoadingPageRef.current) {
      return;
    }

    if (!append) browseControllerRef.current?.abort();
    const controller = new AbortController();
    const requestId = ++browseRequestIdRef.current;
    browseControllerRef.current = controller;
    isLoadingPageRef.current = true;
    try {
      if (!append) {
        // Keep the empty state hidden for the entire first request. The catalog can
        // legitimately take a few seconds to answer; an empty array during that
        // window is not an empty catalog.
        setCatalogSettled(false);
        setInitialLoading(true);
        setTopLoading(true);
        setTopError("");
      }
      
      const token = getAuthToken();
      const res = await fetchWithGatewayRetry(
        API_CONFIG.buildApiUrl(`/asinex/all/${page}_${requestedPageSize}`),
        {
          method: "GET",
          signal: controller.signal,
          headers: {
            'accept': 'application/json',
            ...(token ? { 'Authorization': `Bearer ${token}` } : {})
          },
        }
      );

      if (!res.ok) {
        throw new Error(describeUpstreamHttpError(res.status, res.statusText));
      }
      
      const result = await res.json();
      // Aborting a fetch does not guarantee that a response already handed to the
      // browser stops resolving. Never let an older refresh/page response overwrite
      // the request that is currently visible.
      if (browseControllerRef.current !== controller || requestId !== browseRequestIdRef.current) {
        return;
      }
      const resultRows = catalogRowsFromResponse(result);
      const formattedMolecules = resultRows.map(normalizeCatalogMolecule);
      
      if (append) {
        setAllMolecules(prev => [...prev, ...formattedMolecules]);
        setTopMolecules(prev => [...prev, ...formattedMolecules]);
      } else {
        setAllMolecules(formattedMolecules);
        setTopMolecules(formattedMolecules);
        // Clear selected molecules when loading new data (not appending)
        setSelectedMolecules(new Set());
        // Reset search state when starting fresh browse mode
        setIsSearchActive(false);
        setLastSearchQuery("");
      }
      
      // Check if we have more data (if we got less than pageSize, we're at the end)
      if (formattedMolecules.length < requestedPageSize) {
        setHasMore(false);
      } else {
        setHasMore(true);
      }
      
      setCurrentPage(page);
      
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (browseControllerRef.current !== controller || requestId !== browseRequestIdRef.current) return;
      setTopError(`Failed to fetch molecules: ${err.message}`);
      console.error('Error fetching molecules:', err);
    } finally {
      if (browseControllerRef.current === controller && requestId === browseRequestIdRef.current) {
        browseControllerRef.current = null;
        setTopLoading(false);
        if (!append) {
          setInitialLoading(false);
          setCatalogSettled(true);
        }
        isLoadingPageRef.current = false;
      }
    }
  };

  // Stock-compound search availability. The dataset lives in a configured search
  // service (STOCK_SEARCH_*); until it is provisioned the server answers 503 and
  // this stays in the 'unavailable' state — a clear note, never a silent switch
  // to the ASINEX corpus.
  const fetchStockStatus = async () => {
    const requestId = ++stockStatusRequestRef.current;
    setStockStatus({ state: 'loading' });
    const token = getAuthToken();
    try {
      const res = await fetch(API_CONFIG.buildApiUrl('/stock-search/status'), {
        headers: {
          'accept': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
      });
      const data = await res.json().catch(() => null);
      if (stockStatusRequestRef.current !== requestId) return;
      if (!res.ok) {
        setStockStatus({ state: 'unavailable', reason: data?.reason || `Availability check failed (HTTP ${res.status}).` });
        return;
      }
      if (data && data.available === true && data.dataset && data.dataset.id !== undefined && data.dataset.id !== null) {
        setStockStatus({
          state: 'available',
          dataset: data.dataset,
          fingerprintType: data.fingerprintType,
          similarityMetric: data.similarityMetric,
          capabilities: data.capabilities || null,
        });
      } else {
        setStockStatus({ state: 'unavailable', reason: data?.reason || 'Stock-compound search is not provisioned.' });
      }
    } catch (err) {
      if (stockStatusRequestRef.current !== requestId) return;
      setStockStatus({ state: 'unavailable', reason: err.message || 'Availability check failed.' });
    }
  };

  const fetchOpenStatus = async () => {
    const requestId = ++openStatusRequestRef.current;
    setOpenStatus({ state: 'loading' });
    const token = getAuthToken();
    try {
      const res = await fetch(API_CONFIG.buildApiUrl('/open-compounds/status'), {
        headers: {
          'accept': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
      });
      const data = await res.json().catch(() => null);
      if (openStatusRequestRef.current !== requestId) return;
      if (!res.ok) {
        setOpenStatus({
          state: 'unavailable',
          reason: data?.reason || data?.error || `Availability check failed (HTTP ${res.status}).`,
        });
        return;
      }
      if (data && data.available === true) {
        setOpenStatus({
          state: 'available',
          sourceLabel: data.sourceLabel,
          fingerprint: data.fingerprint,
          attribution: data.attribution,
          rankingNote: data.rankingNote,
          sendsQueryExternally: data.sendsQueryExternally,
          externalDestination: data.externalDestination,
          ai: data.ai,
          maxResults: data.maxResults,
          minThreshold: data.minThreshold,
        });
        // Prefer AI when the server says the tool loop is actually enabled.
        if (data.ai?.enabled) setOpenUseAi(true);
        else setOpenUseAi(false);
      } else {
        setOpenStatus({ state: 'unavailable', reason: data?.reason || 'Open compounds search is not available.' });
      }
    } catch (err) {
      if (openStatusRequestRef.current !== requestId) return;
      setOpenStatus({ state: 'unavailable', reason: err.message || 'Availability check failed.' });
    }
  };

  const fetchMacrocycleStatus = async (source) => {
    const requestId = ++macrocycleStatusRequestRef.current;
    setMacrocycleStatus((previous) => ({ ...previous, [source]: { state: 'loading' } }));
    const token = getAuthToken();
    try {
      const params = new URLSearchParams({ source });
      const res = await fetch(`${API_CONFIG.buildApiUrl('/macrocycles/status')}?${params}`, {
        headers: {
          accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json().catch(() => null);
      if (macrocycleStatusRequestRef.current !== requestId) return;
      if (res.ok && data?.available === true) {
        // A binary-only index advertises Tanimoto alone; clamp the selector so a
        // count metric can never be requested from a dataset that cannot score it.
        const advertised = Array.isArray(data.capabilities?.similarityMetrics)
          ? data.capabilities.similarityMetrics.map((option) => option?.value).filter(Boolean)
          : [];
        if (advertised.length > 0 && !advertised.includes(macrocycleSimilarityMetricRef.current)) {
          macrocycleSimilarityMetricRef.current = 'tanimoto';
          setMacrocycleSimilarityMetric('tanimoto');
        }
      }
      setMacrocycleStatus((previous) => ({
        ...previous,
        [source]: res.ok && data?.available === true
          ? {
            state: 'available', dataset: data.dataset, capabilities: data.capabilities,
            countMetricsAvailable: data.countMetricsAvailable === true,
          }
          : { state: 'unavailable', reason: data?.reason || data?.error || `Availability check failed (HTTP ${res.status}).` },
      }));
    } catch (err) {
      if (macrocycleStatusRequestRef.current !== requestId) return;
      setMacrocycleStatus((previous) => ({ ...previous, [source]: { state: 'unavailable', reason: err.message || 'Availability check failed.' } }));
    }
  };

  // Switching the search corpus must never leave the other corpus' results on
  // screen or let a stale response from it land afterwards. Reset everything the
  // list, cursor, selection, and in-flight requests depend on.
  // A changed threshold defines a new ranking: invalidate its old offset and
  // any pending page before allowing another search.
  const handleThresholdChange = (value) => {
    setSimilarityThreshold(value);
    if (searchSourceRef.current !== 'stock' && searchSourceRef.current !== 'open' && !MACROCYCLE_SOURCES[searchSourceRef.current] && !isMultiSource(searchSourceRef.current)) return;
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    searchRequestIdRef.current += 1;
    isSearchActiveRef.current = false;
    isLoadingPageRef.current = false;
    stockOffsetRef.current = 0;
    setStockOffset(0);
    setIsSearchActive(false);
    setSearchLoading(false);
    setTopLoading(false);
    setHasMore(false);
    setTopMolecules([]);
    setSelectedMolecules(new Set());
    setSearchError("");
    openRankedCacheRef.current = null;
    setOpenAiStage('');
    setOpenAiExplanation('');
  };

  // Changing fingerprint or metric defines a new ranking — same reset as a
  // threshold change for stock. Do not route through handleSourceChange.
  const handleStockMethodChange = (field, value) => {
    if (field === 'fingerprint') {
      setStockFingerprintType(value);
      stockFingerprintTypeRef.current = value;
    } else {
      setStockSimilarityMetric(value);
      stockSimilarityMetricRef.current = value;
    }
    if (searchSourceRef.current !== 'stock' && searchSourceRef.current !== 'open') return;
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    searchRequestIdRef.current += 1;
    isSearchActiveRef.current = false;
    isLoadingPageRef.current = false;
    stockOffsetRef.current = 0;
    setStockOffset(0);
    setIsSearchActive(false);
    setSearchLoading(false);
    setTopLoading(false);
    setHasMore(false);
    setTopMolecules([]);
    setSelectedMolecules(new Set());
    setSearchError("");
    openRankedCacheRef.current = null;
    setOpenAiStage('');
    setOpenAiExplanation('');
  };

  // Changing the macrocycle metric defines a new ranking — the same reset the
  // stock method change performs. Do not route through handleSourceChange.
  const handleMacrocycleMethodChange = (value) => {
    setMacrocycleSimilarityMetric(value);
    macrocycleSimilarityMetricRef.current = value;
    if (!MACROCYCLE_SOURCES[searchSourceRef.current]) return;
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    searchRequestIdRef.current += 1;
    isSearchActiveRef.current = false;
    isLoadingPageRef.current = false;
    stockOffsetRef.current = 0;
    setStockOffset(0);
    setIsSearchActive(false);
    setSearchLoading(false);
    setTopLoading(false);
    setHasMore(false);
    setTopMolecules([]);
    setSelectedMolecules(new Set());
    setSearchError("");
    openRankedCacheRef.current = null;
    setOpenAiStage('');
    setOpenAiExplanation('');
  };

  const handleSourceChange = (nextSource) => {
    if (!['stock', 'open', 'both', 'real', 'virtual'].includes(nextSource) && !isMultiSource(nextSource)) return;
    if (nextSource === searchSourceRef.current) return;
    searchSourceRef.current = nextSource;
    ownedSearchRequestRef.current = null;
    setOwnedSearchSummary(null);
    browseControllerRef.current?.abort();
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    browseRequestIdRef.current += 1;
    searchRequestIdRef.current += 1;
    stockStatusRequestRef.current += 1; // invalidate any in-flight status check
    openStatusRequestRef.current += 1;
    macrocycleStatusRequestRef.current += 1;
    // A different corpus ranks with its own advertised metrics.
    macrocycleSimilarityMetricRef.current = 'tanimoto';
    setMacrocycleSimilarityMetric('tanimoto');
    setSearchSource(nextSource);
    setIsSearchActive(false);
    isSearchActiveRef.current = false;
    setSearchLoading(false);
    setTopLoading(false);
    setSearchError("");
    setTopError("");
    setSearchResult(null);
    setTopMolecules([]);
    setAllMolecules([]);
    setHasMore(true);
    setCurrentPage(0);
    setLastFromId(0);
    lastFromIdRef.current = 0;
    setStockOffset(0);
    stockOffsetRef.current = 0;
    setSelectedMolecules(new Set());
    setInitialLoading(false);
    setCatalogSettled(true);
    setOpenExportKind('');
    setOpenAiStage('');
    setOpenAiExplanation('');
    openRankedCacheRef.current = null;

    if (nextSource === 'stock') {
      // Stock similarity is the only supported stock mode; the threshold slider
      // below then controls the RDKit Tanimoto cutoff.
      setSearchType('similarity');
      setSimilarityThreshold(value => Math.max(0.1, value));
      if (stockStatusRef.current?.state !== 'available') fetchStockStatus();
    } else if (nextSource === 'open') {
      setSearchType('similarity');
      setSimilarityThreshold(value => Math.max(0.4, value));
      if (openStatusRef.current?.state !== 'available') fetchOpenStatus();
    } else if (MACROCYCLE_SOURCES[nextSource]) {
      setSearchType('similarity');
      setSimilarityThreshold(value => Math.max(0.1, value));
      if (macrocycleStatusRef.current?.[nextSource]?.state !== 'available') fetchMacrocycleStatus(nextSource);
    } else if (isMultiSource(nextSource)) {
      // Mixed collections rank one list by Morgan (ECFP4) binary Tanimoto.
      setSearchType('similarity');
      setSimilarityThreshold(value => Math.max(0.1, value));
    }
  };

  // Toggle one collection (or a whole group). The last selected collection
  // cannot be removed; choose Open compounds to leave the owned collections.
  const handleCollectionsChange = (values, checked) => {
    const current = collectionsForSource(searchSourceRef.current);
    const next = checked ? [...new Set([...current, ...values])] : current.filter((value) => !values.includes(value));
    const source = sourceForCollections(next);
    if (source) handleSourceChange(source);
  };

  const handleSearchModeChange = (mode) => {
    if (!OWNED_SEARCH_MODES.some((option) => option.value === mode)) return;
    if (mode !== 'similarity' && !searchModesFromStatus(ownedSearchStatusRef.current[searchSourceRef.current], searchSourceRef.current).includes(mode)) return;
    handleThresholdChange(similarityThresholdRef.current);
    searchTypeRef.current = mode;
    setSearchType(mode);
    if (ownedSearchRequestRef.current) {
      hasMoreRef.current = false;
      setHasMore(false);
    }
    ownedSearchRequestRef.current = null;
    setOwnedSearchSummary(null);
    if (mode === 'id') {
      setSearchNotice(queryType === 'draw' ? 'Identifier search uses pasted text, so the drawing editor is hidden.' : '');
      setQueryType('text');
    } else setSearchNotice('');
  };

  const runOwnedSearch = async (offset, append, { token, controller, requestId, request }) => {
    const response = await fetchWithGatewayRetry(API_CONFIG.buildApiUrl('/owned-search'), {
      method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ ...request, offset, limit: pageSizeRef.current }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || payload?.reason || `Search failed (HTTP ${response.status}).`);
    if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) return false;
    if (payload?.source !== request.source || payload?.mode !== request.mode) throw new Error('The search response did not match the requested collection and method.');
    const rows = ownedRowsFromPayload(payload, request.source);
    setTopMolecules((previous) => append ? [...previous, ...appendUniqueOwnedRows(previous, rows, request.source)] : rows);
    setOwnedSearchSummary({ ...payload, results: undefined });
    const count = payload.results.length;
    const nextOffset = offset + count;
    stockOffsetRef.current = nextOffset;
    setStockOffset(nextOffset);
    const more = payload.hasMore === true && count > 0;
    hasMoreRef.current = more;
    setHasMore(more);
    return true;
  };

  const runMacrocycleSearch = async (offsetStart, append, { token, rawQuery, controller, requestId }) => {
    const source = searchSourceRef.current;
    if (!MACROCYCLE_SOURCES[source] || macrocycleStatusRef.current?.[source]?.state !== 'available') {
      throw new Error('Macrocycle search is not available yet. See the availability note above.');
    }
    const params = new URLSearchParams({
      source,
      smiles: rawQuery,
      threshold: String(similarityThresholdRef.current),
      offset: String(offsetStart),
      limit: String(pageSizeRef.current),
      fingerprint_type: 'morgan',
      similarity_metric: macrocycleSimilarityMetricRef.current,
    });
    const url = `${API_CONFIG.buildApiUrl('/macrocycles/similarity')}?${params}`;
    const res = await fetchWithGatewayRetry(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    const responseText = await res.text();
    if (!res.ok) {
      let payload = null;
      try { payload = responseText.trim() ? JSON.parse(responseText) : null; } catch { payload = null; }
      throw new Error(payload?.error || describeUpstreamHttpError(res.status, res.statusText, responseText, 'stock'));
    }
    const payload = responseText.trim() ? JSON.parse(responseText) : { results: [] };
    if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) return false;
    const rows = macrocycleResultsFromPayload(payload, source);
    if (append) setTopMolecules((previous) => [...previous, ...appendUniqueMacrocycleRows(previous, rows)]);
    else {
      // Snapshot the method that produced this result set so banners stay honest
      // if the selector changes before the rows are cleared.
      lastMacrocycleMethodRef.current = {
        similarityMetric: macrocycleSimilarityMetricRef.current,
        threshold: similarityThresholdRef.current,
      };
      setTopMolecules(rows);
      setSelectedMolecules(new Set());
    }
    const engineRowCount = Array.isArray(payload.results) ? payload.results.length : 0;
    setHasMore(engineRowCount >= pageSizeRef.current && rows.length > 0);
    stockOffsetRef.current = offsetStart + engineRowCount;
    setStockOffset(stockOffsetRef.current);
    return true;
  };

  // One page of stock-compound similarity search. offsetStart is a page cursor
  // (0 for a fresh search); append controls whether rows are replaced or added.
  // The engine ranks by the selected binary fingerprint + metric (stable KNN
  // order), so pages advance by offset without repeats or skips — never by a
  // parsed compound code. Throws on failure so the caller's shared catch keeps
  // the error visible.
  const runStockSearch = async (offsetStart, append, { token, rawQuery, controller, requestId }) => {
    if (stockStatusRef.current?.state !== 'available') {
      throw new Error('Stock-compound search is not available yet. See the availability note above.');
    }
    const activeThreshold = similarityThresholdRef.current;
    const activePageSize = pageSizeRef.current;
    const params = new URLSearchParams({
      smiles: rawQuery,
      threshold: String(activeThreshold),
      offset: String(offsetStart),
      limit: String(activePageSize),
      fingerprint_type: stockFingerprintTypeRef.current,
      similarity_metric: stockSimilarityMetricRef.current,
    });
    const url = `${API_CONFIG.buildApiUrl('/stock-search/similarity')}?${params.toString()}`;
    const res = await fetchWithGatewayRetry(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'accept': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      },
    });
    const responseText = await res.text();
    if (!res.ok) {
      let payload = null;
      try { payload = responseText.trim() ? JSON.parse(responseText) : null; } catch { payload = null; }
      if (payload && payload.code === 'STOCK_SEARCH_UNAVAILABLE') {
        throw new Error(`Stock-compound search is not available: ${payload.error || 'the dataset is not provisioned'}.`);
      }
      throw new Error(payload?.error || describeUpstreamHttpError(res.status, res.statusText, responseText, 'stock'));
    }
    const payload = responseText.trim() ? JSON.parse(responseText) : { results: [] };
    if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) {
      return false;
    }
    const rows = stockResultsFromPayload(payload);
    if (append) {
      setTopMolecules(prev => [...prev, ...appendUniqueStockRows(prev, rows)]);
    } else {
      // Snapshot the method that produced this result set so banners stay honest
      // if the user changes the selects before clearing.
      lastStockMethodRef.current = {
        fingerprintType: stockFingerprintTypeRef.current,
        similarityMetric: stockSimilarityMetricRef.current,
        threshold: activeThreshold,
      };
      setTopMolecules(rows);
      setSelectedMolecules(new Set());
    }
    // A page exactly as large as requested may have a successor; a short or empty
    // page is the end of the ranking. The engine exposes no total count.
    const fullPage = rows.length >= pageSizeRef.current;
    setHasMore(fullPage);
    stockOffsetRef.current = offsetStart + rows.length;
    setStockOffset(stockOffsetRef.current);
    return true;
  };

  // One page of open-compounds (ChEMBL → local Morgan re-score). Same offset
  // pagination contract as stock; never falls back to catalog or stock.
  // This is the explicit “Search without AI” path.
  const runOpenSearch = async (offsetStart, append, { token, rawQuery, controller, requestId }) => {
    if (openStatusRef.current?.state !== 'available') {
      throw new Error('Open compounds search is not available yet. See the availability note above.');
    }
    openRankedCacheRef.current = null;
    setOpenAiStage('');
    setOpenAiExplanation('');
    const activeThreshold = similarityThresholdRef.current;
    const activePageSize = pageSizeRef.current;
    const activeMaxResults = openMaxResultsRef.current;
    const params = new URLSearchParams({
      smiles: rawQuery,
      threshold: String(activeThreshold),
      offset: String(offsetStart),
      limit: String(activePageSize),
      maxResults: String(activeMaxResults),
    });
    const url = `${API_CONFIG.buildApiUrl('/open-compounds/similarity')}?${params.toString()}`;
    const res = await fetchWithGatewayRetry(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'accept': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      },
    });
    const responseText = await res.text();
    if (!res.ok) {
      let payload = null;
      try { payload = responseText.trim() ? JSON.parse(responseText) : null; } catch { payload = null; }
      if (payload && payload.code === 'OPEN_COMPOUNDS_UNAVAILABLE') {
        throw new Error(`Open compounds search is not available: ${payload.error || 'service disabled'}.`);
      }
      if (payload && payload.code === 'OPEN_COMPOUNDS_PARTIAL') {
        throw new Error(payload.error || 'Open compounds search returned a partial upstream failure.');
      }
      throw new Error(payload?.error || describeUpstreamHttpError(res.status, res.statusText, responseText, 'open'));
    }
    const payload = responseText.trim() ? JSON.parse(responseText) : { results: [] };
    if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) {
      return false;
    }
    const rows = openResultsFromPayload(payload);
    if (append) {
      setTopMolecules(prev => [...prev, ...rows]);
    } else {
      setTopMolecules(rows);
      setSelectedMolecules(new Set());
    }
    const fullPage = rows.length >= pageSizeRef.current && Boolean(payload.hasMore);
    setHasMore(fullPage || (Boolean(payload.hasMore) && rows.length > 0));
    stockOffsetRef.current = offsetStart + rows.length;
    setStockOffset(stockOffsetRef.current);
    return true;
  };

  const openAiStageLabel = (stage) => {
    switch (stage) {
      case 'interpreting': return 'Interpreting request';
      case 'calling_model': return 'Asking the model to call the search tool';
      case 'model_followup': return 'Sending tool results back to the model';
      case 'searching_sources': return 'Searching compound sources';
      case 'ranked': return 'Applying calculated Morgan/Tanimoto ranks';
      case 'summarizing': return 'Summarizing validated tool results';
      case 'tool_error': return 'Search tool reported an error';
      case 'complete': return 'AI workflow complete';
      default: return stage || '';
    }
  };

  // AI tool-loop search. Never silently falls back to deterministic search.
  // Full ranked set is cached; further pages slice locally.
  const runOpenAiSearch = async ({ token, rawQuery, controller, requestId, pageOffset = 0, append = false }) => {
    if (openStatusRef.current?.state !== 'available') {
      throw new Error('Open compounds search is not available yet. See the availability note above.');
    }
    if (!openStatusRef.current?.ai?.enabled) {
      throw new Error(
        openStatusRef.current?.ai?.reason
          || 'AI search is not available. Use “Search without AI”, or ask an admin to provision an AI provider/model.'
      );
    }

    // Pagination after the first AI response: slice the cache only.
    if (pageOffset > 0 && openRankedCacheRef.current) {
      const cache = openRankedCacheRef.current;
      const pageSize = pageSizeRef.current;
      const slice = cache.slice(pageOffset, pageOffset + pageSize);
      if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) {
        return false;
      }
      if (append) setTopMolecules(prev => [...prev, ...slice]);
      else setTopMolecules(slice);
      setHasMore(pageOffset + slice.length < cache.length);
      stockOffsetRef.current = pageOffset + slice.length;
      setStockOffset(stockOffsetRef.current);
      return true;
    }

    setOpenAiStage('Interpreting request');
    setOpenAiExplanation('');
    openRankedCacheRef.current = null;
    const activeThreshold = similarityThresholdRef.current;
    const activeMaxResults = openMaxResultsRef.current;
    const instruction = (openInstructionRef.current || '').trim();

    const res = await fetchWithGatewayRetry(API_CONFIG.buildApiUrl('/open-compounds/ai-search'), {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'accept': 'application/json',
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        smiles: rawQuery,
        threshold: activeThreshold,
        maxResults: activeMaxResults,
        ...(instruction ? { instruction } : {}),
      }),
    });
    const responseText = await res.text();
    if (!res.ok) {
      let payload = null;
      try { payload = responseText.trim() ? JSON.parse(responseText) : null; } catch { payload = null; }
      if (payload?.code === 'OPEN_COMPOUNDS_AI_UNAVAILABLE') {
        throw new Error(
          `${payload.error || 'AI search is unavailable'}. Use “Search without AI” for the deterministic ChEMBL path — this failure did not silently run that path.`
        );
      }
      throw new Error(payload?.error || describeUpstreamHttpError(res.status, res.statusText, responseText, 'open'));
    }
    const payload = responseText.trim() ? JSON.parse(responseText) : { results: [] };
    if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) {
      return false;
    }
    if (payload.mode !== 'ai') {
      throw new Error('AI search response was missing mode=ai; refusing to display unverified results.');
    }
    const stages = Array.isArray(payload.ai?.stages) ? payload.ai.stages : [];
    const lastStage = stages[stages.length - 1];
    setOpenAiStage(openAiStageLabel(lastStage?.stage) || 'AI workflow complete');
    setOpenAiExplanation(typeof payload.ai?.explanation === 'string' ? payload.ai.explanation : '');

    const allRows = openResultsFromPayload(payload);
    openRankedCacheRef.current = allRows;
    const pageSize = pageSizeRef.current;
    const pageRows = allRows.slice(0, pageSize);
    setTopMolecules(pageRows);
    setSelectedMolecules(new Set());
    setHasMore(allRows.length > pageRows.length);
    stockOffsetRef.current = pageRows.length;
    setStockOffset(stockOffsetRef.current);
    return true;
  };

  const downloadOpenExport = async (format) => {
    if (openExportKind || searchSourceRef.current !== 'open') return;
    const rawQuery = (searchCode || '').trim();
    if (!rawQuery) {
      showMessage('Enter a SMILES query before exporting.', 'error');
      return;
    }
    const token = getAuthToken();
    const params = new URLSearchParams({
      smiles: rawQuery,
      threshold: String(similarityThresholdRef.current),
      maxResults: String(openMaxResultsRef.current),
      format,
    });
    setOpenExportKind(format);
    try {
      const res = await fetch(`${API_CONFIG.buildApiUrl('/open-compounds/export')}?${params.toString()}`, {
        headers: {
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(payload?.error || `Export failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = format === 'sdf' ? 'open-compounds.sdf' : 'open-compounds.csv';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      showMessage(`Downloaded open-compounds.${format}`);
    } catch (err) {
      showMessage(err.message || 'Export failed', 'error');
    } finally {
      setOpenExportKind('');
    }
  };

  // Successful Home searches go to the owner's search history (one entry per
  // distinct collection + type + queries); a failed save never affects the search.
  const rememberSearch = (source, mode, queries) => {
    if (source === 'asinex' || !queries?.length) return;
    recordCompoundSearch({
      source,
      mode,
      queries,
      settings: {
        threshold: similarityThresholdRef.current,
        ...(source === 'stock' ? { fingerprint: stockFingerprintTypeRef.current, metric: stockSimilarityMetricRef.current } : {}),
        ...(MACROCYCLE_SOURCES[source] ? { metric: macrocycleSimilarityMetricRef.current } : {}),
        ...(source === 'open' ? { openUseAi: openUseAiRef.current } : {}),
      },
    });
  };

  // Refill the form from a saved search; the researcher reviews it and presses Search.
  const restoreSavedSearch = (entry) => {
    handleSourceChange(entry.source);
    const mode = OWNED_SEARCH_MODES.some((option) => option.value === entry.mode) ? entry.mode : 'similarity';
    searchTypeRef.current = mode;
    setSearchType(mode);
    ownedSearchRequestRef.current = null;
    setOwnedSearchSummary(null);
    setSearchNotice('');
    setQueryType('text');
    setSearchCode(entry.queries.join('\n'));
    const settings = entry.settings || {};
    if (Number.isFinite(settings.threshold)) handleThresholdChange(settings.threshold);
    if (entry.source === 'stock') {
      if (settings.fingerprint) handleStockMethodChange('fingerprint', settings.fingerprint);
      if (settings.metric) handleStockMethodChange('metric', settings.metric);
    } else if (MACROCYCLE_SOURCES[entry.source] && settings.metric) {
      handleMacrocycleMethodChange(settings.metric);
    } else if (entry.source === 'open' && typeof settings.openUseAi === 'boolean') {
      setOpenUseAi(settings.openUseAi);
    }
    showMessage('Saved search loaded. Press Search to run it again.');
  };

  // A search chosen in the History tab is applied when Home becomes visible.
  useEffect(() => {
    if (!active) return;
    const queued = takeQueuedSavedSearch();
    if (queued) restoreSavedSearch(queued);
  }, [active]);

  const handleSearch = async () => {
    browseControllerRef.current?.abort();
    // Invalidate any response that was already past fetch cancellation before
    // starting the newer search request.
    browseRequestIdRef.current += 1;
    searchControllerRef.current?.abort();
    // A search replaces the initial browse request. Settle that browse lifecycle
    // immediately so its stale aborted finally block cannot leave the page believing
    // it is still waiting forever.
    setInitialLoading(false);
    setCatalogSettled(true);
    setTopLoading(false);
    isLoadingPageRef.current = false;
    const controller = new AbortController();
    const requestId = ++searchRequestIdRef.current;
    searchControllerRef.current = controller;
    isSearchActiveRef.current = false;
    setIsSearchActive(false);
    setSearchLoading(true);
    setSearchError("");
    setSearchResult(null);
    ownedSearchRequestRef.current = null;
    setOwnedSearchSummary(null);
    
    // Reset pagination when searching
    setCurrentPage(0);
    setAllMolecules([]);
    setTopMolecules([]);
    hasMoreRef.current = false;
    setHasMore(false);
    setLastFromId(0); // Reset fromId to 0 for new search
    // Stock similarity pages by offset; every fresh search restarts at offset 0
    // so a previous query's cursor can never continue into new results.
    setStockOffset(0);
    stockOffsetRef.current = 0;

    // Clear selected molecules when doing a new search
    setSelectedMolecules(new Set());
    
    try {
      const token = getAuthToken();
      const rawQuery = (searchCode || '').trim();
      const mode = searchTypeRef.current || 'similarity';
      const source = searchSourceRef.current;
      const status = ownedSearchStatusRef.current?.[source];
      const queries = source === 'asinex' ? [rawQuery] : parseSearchQueries(rawQuery, mode, status?.maxQueries || 20);
      if (source !== 'asinex' && (mode !== 'similarity' || queries.length > 1 || isMultiSource(source))) {
        if (!searchModesFromStatus(status, source).includes(mode)) throw new Error(status?.reason || 'This collection does not currently support the selected search method or batch search. No other collection was searched.');
        const request = {
          ...ownedSearchSourceParams(source), mode, queries,
          threshold: similarityThresholdRef.current,
          fingerprint_type: source === 'stock' ? stockFingerprintTypeRef.current : 'morgan',
          similarity_metric: source === 'stock' ? stockSimilarityMetricRef.current : MACROCYCLE_SOURCES[source] ? macrocycleSimilarityMetricRef.current : 'tanimoto',
        };
        ownedSearchRequestRef.current = request;
        const progressed = await runOwnedSearch(0, false, { token, controller, requestId, request });
        if (progressed === false) return;
        isSearchActiveRef.current = true;
        setIsSearchActive(true);
        setLastSearchQuery(rawQuery);
        rememberSearch(source, mode, queries);
        return;
      }

      if (searchSourceRef.current === 'stock') {
        // Stock mode = similarity only, over /api/stock-search/similarity. The
        // engine ranks the same way for every page; offsets (not a parsed code)
        // page through the ranking. A failure is shown as-is — never silently
        // re-run against the ASINEX corpus.
        const progressed = await runStockSearch(0, false, { token, rawQuery, controller, requestId });
        if (progressed === false) return; // superseded by a newer request
        isSearchActiveRef.current = true;
        setIsSearchActive(true);
        setLastSearchQuery(rawQuery);
        rememberSearch(source, mode, queries);
        return;
      }

      if (MACROCYCLE_SOURCES[searchSourceRef.current]) {
        const progressed = await runMacrocycleSearch(0, false, { token, rawQuery, controller, requestId });
        if (progressed === false) return;
        isSearchActiveRef.current = true;
        setIsSearchActive(true);
        setLastSearchQuery(rawQuery);
        rememberSearch(source, mode, queries);
        return;
      }

      if (searchSourceRef.current === 'open') {
        // Open compounds: AI tool-loop by default when enabled; otherwise the
        // explicit deterministic path. Failures never fall back across modes.
        const useAi = openUseAiRef.current;
        const progressed = useAi
          ? await runOpenAiSearch({ token, rawQuery, controller, requestId, pageOffset: 0, append: false })
          : await runOpenSearch(0, false, { token, rawQuery, controller, requestId });
        if (progressed === false) return;
        isSearchActiveRef.current = true;
        setIsSearchActive(true);
        setLastSearchQuery(rawQuery);
        rememberSearch(source, mode, queries);
        return;
      }

      // Map UI searchType to API method names
      const methodMap = {
        similarity: 'similarity',
        substructure: 'substructure',
        structure: 'structure',
        bas: 'bas',
        molweight: 'mw', // UI uses 'molweight', API uses 'mw'
        mw: 'mw'
      };
      const method = methodMap[searchType] || 'similarity';

      // A new search always starts at the beginning. setLastFromId(0) above is
      // asynchronous, so reading lastFromId here reused the previous query's cursor.
      const fromId = 0;

      // Prepare request body with pagination parameters
      const requestBody = {
        fromId: fromId,
        pageSize: pageSize
      };

      // Add method-specific parameters
      if (searchType === 'bas') {
        // BAS search uses 'bas' parameter instead of 'smiles'
        requestBody.bas = rawQuery;
      } else if (searchType === 'similarity') {
        // Similarity search uses 'smiles' and 'threshold'
        requestBody.smiles = rawQuery;
        requestBody.threshold = similarityThreshold;
      } else if (searchType === 'molweight' || searchType === 'mw') {
        // Molecular weight search uses 'smiles' and weight range
        requestBody.smiles = rawQuery;
        requestBody.mwFrom = molWeightMin;
        requestBody.mwTo = molWeightMax;
      } else {
        // Other searches (substructure, structure) use 'smiles'
        requestBody.smiles = rawQuery;
      }

      // POST to /api4/{method} with JSON body
      const url = API_CONFIG.buildApiUrl(`/api4/${method}`);
      const res = await fetchWithGatewayRetry(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'accept': '*/*',
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify(requestBody)
      });
      
      const responseText = await res.text();
      if (!res.ok) {
        throw new Error(describeUpstreamHttpError(res.status, res.statusText, responseText));
      }
      const result = responseText.trim() ? JSON.parse(responseText) : [];
      if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) {
        return;
      }
      const resultRows = catalogRowsFromResponse(result);
      const formattedMolecules = resultRows.map(normalizeCatalogMolecule);
      setTopMolecules(formattedMolecules);
      setSelectedMolecules(new Set());

      // ASINEX cursor contract (measured on the configured provider 2026-09-06):
      // /api4 rows are keyed by a numeric `id`. The BAS/substructure/molecular
      // weight modes return id-ordered rows and continue with fromId = last row
      // id. Score-ranked similarity has NO provable id-continuation, so its first
      // page is treated as the complete result — never loop "fromId=0" duplicates
      // or skip a ranking with a guessed cursor. (The provider itself returns at
      // most self/exact hits for similarity; Anna's stock dataset is the ranked
      // similarity path in this screen.)
      const modeContinuesByCursor =
        method !== 'similarity' && formattedMolecules.length >= pageSize;
      setHasMore(modeContinuesByCursor);

      if (formattedMolecules.length > 0 && modeContinuesByCursor) {
        const maxRowId = formattedMolecules.reduce((max, molecule) => {
          const parsed = Number(molecule.id);
          return Number.isSafeInteger(parsed) && parsed > max ? parsed : max;
        }, 0);
        setLastFromId(maxRowId > 0 ? maxRowId : 0);
      } else {
        setLastFromId(0);
      }
      isSearchActiveRef.current = true;
      setIsSearchActive(true);
      setLastSearchQuery(rawQuery);
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) return;
      hasMoreRef.current = false;
      setHasMore(false);
      setSearchError(`Search failed: ${err.message}`);
    } finally {
      if (searchControllerRef.current === controller && requestId === searchRequestIdRef.current) {
        searchControllerRef.current = null;
        setSearchLoading(false);
      }
    }
  };

  // Function to load more search results (for pagination during scroll)
  const loadMoreSearchResults = async () => {
    const activeSearch = isSearchActiveRef.current;
    const query = lastSearchQueryRef.current;
    if (!activeSearch || !query || searchControllerRef.current) return;

    const controller = new AbortController();
    const requestId = searchRequestIdRef.current;
    searchControllerRef.current = controller;
    setTopLoading(true);
    
    try {
      const token = getAuthToken();
      const rawQuery = query.trim();
      const activeSearchType = searchTypeRef.current;
      const activePageSize = pageSizeRef.current;
      const activeThreshold = similarityThresholdRef.current;
      const activeMolWeightMin = molWeightMinRef.current;
      const activeMolWeightMax = molWeightMaxRef.current;

      if (ownedSearchRequestRef.current) {
        await runOwnedSearch(stockOffsetRef.current, true, { token, controller, requestId, request: ownedSearchRequestRef.current });
        return;
      }

      if (searchSourceRef.current === 'stock') {
        // Stock pages advance by offset over the engine's stable ranking; the
        // shared caller resets the offset on every fresh search, so an append can
        // never trail into a newer query's results.
        await runStockSearch(stockOffsetRef.current, true, { token, rawQuery, controller, requestId });
        return;
      }
      if (MACROCYCLE_SOURCES[searchSourceRef.current]) {
        await runMacrocycleSearch(stockOffsetRef.current, true, { token, rawQuery, controller, requestId });
        return;
      }
      if (searchSourceRef.current === 'open') {
        if (openUseAiRef.current) {
          await runOpenAiSearch({
            token,
            rawQuery,
            controller,
            requestId,
            pageOffset: stockOffsetRef.current,
            append: true,
          });
        } else {
          await runOpenSearch(stockOffsetRef.current, true, { token, rawQuery, controller, requestId });
        }
        return;
      }

      // Map UI searchType to API method names
      const methodMap = {
        similarity: 'similarity',
        substructure: 'substructure',
        structure: 'structure',
        bas: 'bas',
        molweight: 'mw',
        mw: 'mw'
      };
      const method = methodMap[activeSearchType] || 'similarity';

      // Prepare request body with pagination parameters
      const requestBody = {
        fromId: lastFromIdRef.current,
        pageSize: activePageSize
      };

      // Add method-specific parameters
      if (activeSearchType === 'bas') {
        requestBody.bas = rawQuery;
      } else if (activeSearchType === 'similarity') {
        requestBody.smiles = rawQuery;
        requestBody.threshold = activeThreshold;
      } else if (activeSearchType === 'molweight' || activeSearchType === 'mw') {
        requestBody.smiles = rawQuery;
        requestBody.mwFrom = activeMolWeightMin;
        requestBody.mwTo = activeMolWeightMax;
      } else {
        requestBody.smiles = rawQuery;
      }

      // POST to /api4/{method} with JSON body
      const url = API_CONFIG.buildApiUrl(`/api4/${method}`);
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'accept': '*/*',
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify(requestBody)
      });
      
      if (!res.ok) {
        throw new Error(describeUpstreamHttpError(res.status, res.statusText));
      }
      
      const responseText = await res.text();
      const result = responseText.trim() ? JSON.parse(responseText) : [];
      if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) {
        return;
      }
      
      const resultRows = catalogRowsFromResponse(result);
      const formattedMolecules = resultRows.map(normalizeCatalogMolecule);

      if (formattedMolecules.length > 0) {
        // Append to existing molecules
        setTopMolecules(prev => [...prev, ...formattedMolecules]);
        
        // ASINEX cursor contract (measured on the configured provider 2026-09-06):
        // /api4 search rows carry a numeric `id`; the BAS/substructure/molecular
        // weight responses are ordered by it and `fromId` means "start after this
        // id". The display code ("ASN 04188606") is a string and must never be
        // parsed as the cursor — parseInt(...) yields 0 and would repeat the
        // first page forever. Score-ranked similarity has no provable id
        // continuation, so handleSearch already stopped paging there; this page
        // only ever runs for the id-ordered modes.
        const maxRowId = formattedMolecules.reduce((max, molecule) => {
          const parsed = Number(molecule.id);
          return Number.isSafeInteger(parsed) && parsed > max ? parsed : max;
        }, 0);
        if (maxRowId > 0) {
          lastFromIdRef.current = maxRowId;
          setLastFromId(maxRowId);
        }
        
        // Check if we have more data
        if (formattedMolecules.length < activePageSize) {
          setHasMore(false);
        }
      } else {
        setHasMore(false);
      }
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (searchControllerRef.current !== controller || requestId !== searchRequestIdRef.current) return;
      console.error('Failed to load more search results:', err);
      setSearchError(`Could not load more results: ${err.message}`);
      setHasMore(false);
    } finally {
      if (searchControllerRef.current === controller && requestId === searchRequestIdRef.current) {
        searchControllerRef.current = null;
        setTopLoading(false);
      }
    }
  };

  const handleSimulation = async () => {
    // Check all required inputs before discarding the previous result.
    if (!dockingInput) {
      setSimError("Please search for a molecule first to get the SMILES code for docking");
      return;
    }
    if (!simPdbId) {
      setSimError("Please provide a PDB ID before starting docking");
      return;
    }
    const _searchSmiles = dockingInput.replace(',', ';').trim();
    clearViewerStorage();
    setSimLoading(true);
    setSimError("");
    setSimResult(null);
    const controller = new AbortController();
    simulationControllerRef.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 11 * 60 * 1000);
    try {
      const token = getAuthToken();
      
      // Create JSON payload
      const requestBody = {
        pdbid: simPdbId,
        smiles: encodeURIComponent(_searchSmiles)
      };
      
      // This page navigates to authenticated artifact URLs and only needs the
      // durable handle. Avoid transferring the full PDB/SDF response just to
      // discard it and fetch those artifacts again on the result page.
      const res = await fetch(API_CONFIG.buildApiUrl('/simulation?includeResult=false'), {
        method: "POST",
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      const result = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 502 || res.status === 503 || res.status === 504) {
          throw new Error(result?.error || describeUpstreamHttpError(res.status, '', '', 'docking'));
        }
        throw new Error(result?.error || `Simulation failed (HTTP ${res.status})`);
      }

      setSimResult(result);

    } catch (err) {
      if (err.name === 'AbortError') {
        setSimError('Docking is taking longer than expected and was stopped after 11 minutes. No result was returned.');
      } else {
        setSimError(err.message || "No docking result was returned.");
      }
    } finally {
      window.clearTimeout(timeout);
      setSimLoading(false);
    }
  };
    const clearDiffDockStorage = () => {
      localStorage.removeItem('diffdock_protein');
      localStorage.removeItem('diffdock_ligand');
      localStorage.removeItem('diffdock_ligand_position');
    }
  const handleDiffDock = async () => {
    const ligand_file_type = "sdf";
    // Check if we have both PDB ID and Ligand ID
    if (!diffDockPdbId) {
      setDiffDockError("Please provide a PDB ID for DiffDock");
      return;
    }
    
    // An explicit ligand overrides selected results; otherwise use selection or query.
    const ligandId = diffDockLigandId.trim() || dockingInput;

    if (!ligandId) {
      setDiffDockError("Please provide a Ligand ID for DiffDock or search for a molecule");
      return;
    }
    
    clearViewerStorage();
    clearDiffDockStorage();
    setDiffDockLoading(true);
    setDiffDockError("");
    setDiffDockResult(null);
    diffDockSubmittedLigandRef.current = ligandId;
    const controller = new AbortController();
    diffDockControllerRef.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 33 * 60 * 1000);
    try {
      const token = getAuthToken();
      
      // Create JSON payload for DiffDock
      const requestBody = {
        protein: diffDockPdbId,
        ligand: ligandId,
        ligandFileType: ligand_file_type || "sdf"
      };
      
      const res = await fetch(API_CONFIG.buildApiUrl('/diffdock/generate'), {
        method: "POST",
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      const result = await res.json().catch(() => null);
      if (!res.ok) throw new Error(result?.error || `HTTP ${res.status}: ${res.statusText}`);
      if (!result || result.status === 'failed') {
        throw new Error(result?.details || 'DiffDock returned no usable pose');
      }
      setDiffDockResult(result);
      showMessage('DiffDock simulation completed successfully!');
    } catch (err) {
      if (err.name === 'AbortError') {
        setDiffDockError('DiffDock is taking longer than expected and was stopped after 33 minutes. No result was returned.');
      } else {
        setDiffDockError(`Failed to run DiffDock: ${err.message}`);
      }
    } finally {
      window.clearTimeout(timeout);
      setDiffDockLoading(false);
    }
  };

  // Redirect to Molstar3D when simulation results are available
  useEffect(() => {
    if (!active || !simResult || simHandoffRef.current === simResult) return;
    if (simResult && simResult.simulationKey) {
      simHandoffRef.current = simResult;
      const pdbLabel = normalizePdbId(simPdbId);
      // Show the public RCSB entry (waters, crystal ligands, default assembly)
      // in Molstar. Docking still used the stripped receptor; Download Sanitized
      // PDB remains the prepared file from /api/sanitizedpdb.
      const pdbUrl = rcsbPdbDownloadUrl(pdbLabel)
        || API_CONFIG.buildApiUrl(`/sanitizedpdb/${simResult.simulationKey}`);
      // Match the legacy result handoff: the reduced SDF supplies the clickable
      // SMILES/score rows, while the selected pose is fetched separately below.
      const sdfUrl = API_CONFIG.buildApiUrl(`/sanitizedminimalsdf/${simResult.simulationKey}`);
      const pdbName = `PDB ${pdbLabel || String(simPdbId).trim().toUpperCase()} · Simulation result`;
      
      // Store URLs, navigate, and only THEN look up the IP.
      //
      // This used to `await fetch('https://api.ipify.org')` before navigating, with no
      // timeout and no abort. A third-party outage or a slow DNS answer therefore left the
      // user staring at a finished simulation for as long as the request took to give up —
      // potentially forever. The IP is diagnostic metadata; it is not worth one second of
      // the user's time, let alone an unbounded number.
      const storeSimulationData = () => {
        clearDiffDockStorage();
        // Store URLs in localStorage and navigate to Molstar3D
        localStorage.setItem('molstar_pdb_url', pdbUrl);
        localStorage.setItem('molstar_pdb_name', pdbName);
        localStorage.setItem('molstar_sdf_url', sdfUrl);
        localStorage.setItem('molstar_simulation_key', simResult.simulationKey);
        if (pdbLabel) {
          localStorage.setItem('molstar_display_pdb_id', pdbLabel);
        } else {
          localStorage.removeItem('molstar_display_pdb_id');
        }
        // Drop any protein left over from opening a share link (`?pdb=…`). That key
        // outlives the view that set it, and the viewer used to prefer it over this
        // run's own protein — so every simulation after one such link rendered the
        // wrong structure, and the pose vanished because it belongs to a different
        // coordinate frame. Never re-store molstar_pdb_code for a simulation run:
        // the authenticated molstar_pdb_url is authoritative; sticky codes caused 1cx7.
        localStorage.removeItem('molstar_pdb_code');
        
        // Get existing simulation pairs dictionary or create new one
        let simulationPairs = {};
        try {
          const existingPairs = localStorage.getItem('molstar_simulation_pairs');
          if (existingPairs) {
            simulationPairs = JSON.parse(existingPairs);
          }
        } catch (err) {
          console.error('Failed to parse existing simulation pairs:', err);
        }
        
        // Add new simulation pair to dictionary with simulationKey as key
        simulationPairs[simResult.simulationKey] = {
          simulationKey: simResult.simulationKey,
          userIp: null,
          timestamp: new Date().toISOString()
        };
        
        // Store updated dictionary
        localStorage.setItem('molstar_simulation_pairs', JSON.stringify(simulationPairs));

        // Query + one-shot flag + TTL stamp: molstar3d auto-loads on handoff /
        // deep link, and restores from localStorage for ~5 minutes on bare nav.
        markViewerHandoff();
        const handoffParams = new URLSearchParams({
          simulation: simResult.simulationKey,
          pdb: String(simPdbId || '').trim(),
        });
        navigate(`/dashboard/molstar3d?${handoffParams.toString()}`);

        // Fire-and-forget, after navigation, with a hard 5s ceiling. Re-reads the dictionary
        // before writing because the user may have started another simulation by now.
        fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(5000) })
          .then((r) => (r.ok ? r.json() : null))
          .then((ipData) => {
            if (!ipData?.ip) return;
            try {
              const pairs = JSON.parse(localStorage.getItem('molstar_simulation_pairs') || '{}');
              if (pairs[simResult.simulationKey]) {
                pairs[simResult.simulationKey].userIp = ipData.ip;
                localStorage.setItem('molstar_simulation_pairs', JSON.stringify(pairs));
              }
            } catch (err) {
              console.error('Failed to record IP for simulation:', err);
            }
          })
          .catch((ipErr) => console.error('Failed to fetch IP address:', ipErr));
      };
      
      storeSimulationData();
    }
  }, [active, simResult, navigate]);

  // Redirect to RDKit Molecule Viewer when DiffDock results are available
  useEffect(() => {
    if (!active || !diffDockResult || diffDockHandoffRef.current === diffDockResult) return;
    if (diffDockResult) {
      diffDockHandoffRef.current = diffDockResult;
      // Store DiffDock result data in localStorage for the molecule viewer
      localStorage.setItem('diffdock_result', JSON.stringify(diffDockResult));
      localStorage.setItem('diffdock_pdb_id', diffDockPdbId);
      localStorage.setItem('diffdock_ligand_id', diffDockSubmittedLigandRef.current);
      localStorage.setItem('diffdock_timestamp', new Date().toISOString());
      
      // Extract and store protein and ligand data for Molstar3D
      if (diffDockResult.protein) {
        localStorage.setItem('diffdock_protein', diffDockResult.protein);
      }
      if (diffDockResult.ligand) {
        localStorage.setItem('diffdock_ligand', diffDockResult.ligand);
      }
      // Keep the submitted ligand as a preview fallback because DiffDock pose SDFs
      // generally contain coordinates but no SMILES property.
      localStorage.setItem('diffdock_ligand_input', diffDockSubmittedLigandRef.current);
      const firstPose = Array.isArray(diffDockResult.ligand_positions)
        ? diffDockResult.ligand_positions.find((pose) => typeof pose === 'string' && pose.trim())
        : null;
      if (firstPose) {
        localStorage.setItem('diffdock_ligand_position', firstPose);
      }
      // Name the Molstar tree entry after the receptor. Without this the iframe falls
      // back to a blob URL / host label (e.g. app.pyxis…) instead of 44HP.
      const pdbLabel = String(diffDockPdbId || '').trim().toUpperCase();
      if (pdbLabel) {
        localStorage.setItem('molstar_pdb_name', `PDB ${pdbLabel} · DiffDock`);
      }
      // DiffDock owns this view; drop AutoDock share-link sticky codes so a prior
      // ?pdb=1cx7 cannot outrank the receptor that was just docked.
      localStorage.removeItem('molstar_pdb_code');
      localStorage.removeItem('molstar_display_pdb_id');
      localStorage.removeItem('molstar_pdb_url');
      localStorage.removeItem('molstar_sdf_url');
      localStorage.removeItem('molstar_simulation_key');
      if (diffDockResult.position_confidence && diffDockResult.position_confidence.length > 0) {
        // Index 0, to match the pose stored above. DiffDock returns both arrays ranked
        // best-first and index-aligned: in every captured production response
        // (deploy/box/diffdock/reference/) position_confidence is strictly descending —
        // a 100-pose run ran -0.10 down to -4.89. Reading the LAST element, as this did,
        // labelled the best pose with the worst pose's confidence.
        const confidenceScore = diffDockResult.position_confidence[0];
        if (confidenceScore !== null && confidenceScore !== undefined) {
          localStorage.setItem('diffdock_confidence_score', confidenceScore.toString());
        }
      }
      
      // Query + one-shot flag + TTL stamp (~5 min bare-nav restore).
      // Do not pass ?pdb= here: that path is the RCSB/share-link loader and would
      // overwrite DiffDock's in-memory receptor handoff.
      markViewerHandoff();
      navigate('/dashboard/molstar3d?diffdock=1');
    }
  }, [active, diffDockResult, diffDockPdbId, diffDockLigandId, navigate]);

  // Fetch currency info on mount
  useEffect(() => {
    const initCurrency = async () => {
      try {
        const result = await convertPriceToEuro(1);
        setCurrency(result.currency);
        setExchangeRate(result.exchangeRate);
        setUserCountry(result.country);
      } catch (error) {
        console.error('Failed to initialize currency:', error);
      }
    };
    initCurrency();
  }, []);

  // Auto-fetch on component mount
  useEffect(() => {
    // Probe the owned stock index without a supplier catalog request.
    setIsSearchActive(false);
    setInitialLoading(false);
    setCatalogSettled(true);
    fetchStockStatus();
  }, []); // Only run once on mount

  // Separate useEffect for scroll handling
  useEffect(() => {
    if (!active) return undefined;
    let scrollTimeout;
    
    const handleScroll = () => {
      // Clear previous timeout
      if (scrollTimeout) {
        clearTimeout(scrollTimeout);
      }
      
      // Debounce scroll events
      scrollTimeout = setTimeout(() => {
        if (
          window.innerHeight + document.documentElement.scrollTop
          >= document.documentElement.offsetHeight - 1000 && // Load when 1000px from bottom
          !smartsFilterPausedRef.current &&
          hasMoreRef.current &&
          !topLoadingRef.current &&
          !initialLoadingRef.current &&
          !isLoadingPageRef.current // Additional check
        ) {
          // Check if we're in search mode or browsing all molecules
          if (isSearchActiveRef.current) {
            loadMoreSearchResults();
          } else {
            fetchAllMolecules(currentPageRef.current + 1, true);
          }
        }
      }, 250); // 250ms debounce
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (scrollTimeout) {
        clearTimeout(scrollTimeout);
      }
    };
  }, [active]); // Hidden Home must not page when another dashboard page scrolls.


  const saveCartToStorage = (cartData) => {
    try {
      localStorage.setItem('moleculeCart', JSON.stringify(cartData));
      // Dispatch custom event to notify navbar of cart update
      window.dispatchEvent(new Event('cartUpdated'));
    } catch (error) {
      console.error('Error saving cart to storage:', error);
    }
  };
  // Every basket add on this page is priced from the row's own catalog pack
  // price (PRICE_*MG on the browse/search response, via cartItemFromCatalog-
  // Price). A missing or non-positive price cannot be added — there is no
  // other price source, and stock rows have no add-to-basket control at all.
  const addToCart = (molecule, amount, price) => {
    if (!molecule || !price) return;
    const cartItem = cartItemFromCatalogPrice(molecule, amount, price);
    if (!cartItem) return;
    const updatedCart = [...cart, cartItem];
    setCart(updatedCart);
    saveCartToStorage(updatedCart);
    showMessage(`Added ${amount} mg of ${cartItem.name} to cart`);
  };

  // Helper function to extract SMILES from molecule object
  const extractSmiles = (mol) => {
    // Try different possible field names for SMILES
    const possibleFields = [
      'SMILES_STRING', 'SMILES', 'smiles', 'canonical_smiles', 
      'Canonical_SMILES', 'smi', 'structure', 'mol_smiles'
    ];
    
    for (const field of possibleFields) {
      if (mol[field] && typeof mol[field] === 'string' && mol[field].trim() !== '') {
        const smiles = mol[field].trim();
        // Basic SMILES validation - should contain typical SMILES characters
        if (smiles.length > 1 && /[A-Za-z0-9[\]()@=#+\-\\/\\\\]/.test(smiles)) {
          return smiles;
        }
      }
    }
    
    return null;
  };

  // Helper function to format numeric values to 4 decimal places
  const formatNumericValue = (value) => {
    if (value === null || value === undefined || value === "N/A" || value === "") {
      return "N/A";
    }
    
    const numValue = parseFloat(value);
    if (Number.isNaN(numValue)) {
      return "N/A";
    }
    
    // Format to 4 decimal places and remove trailing zeros
    return parseFloat(numValue.toFixed(6)).toString();
  };

  // Snapshot quantities arrive as float32 (92.099998); show them to 0.01 mg.
  const formatSnapshotMg = (value) => {
    const amount = parseFloat(value);
    return Number.isFinite(amount) ? `${parseFloat(amount.toFixed(2))} mg` : 'N/A';
  };

  // Helper function to convert and format price with currency
  const formatPriceWithCurrency = (priceUSD) => {
    if (!priceUSD || priceUSD === "N/A") return "N/A";
    
    const numPrice = parseFloat(priceUSD);
    if (Number.isNaN(numPrice)) return "N/A";
    
    const convertedPrice = numPrice * exchangeRate;
    return formatPrice(convertedPrice, currency);
  };

  const moleculeSelectionId = (molecule, index) => molecule.isMacrocycleRow && molecule.macrocycleRowId !== null && molecule.macrocycleRowId !== undefined
    ? `macrocycle-${molecule.macrocycleSource}-${molecule.macrocycleRowId}`
    : molecule.isStockRow && molecule.stockRowId !== null && molecule.stockRowId !== undefined
      ? `stock-${molecule.stockRowId}`
      : molecule.ASINEX_ID || molecule.id || `molecule-${index}`;

  const activeOwnedStatus = ownedSearchStatus[searchSource];
  let queryCount = 1;
  try { queryCount = parseSearchQueries(searchCode, searchType, activeOwnedStatus?.maxQueries || 20).length; } catch { /* Search displays input errors without discarding the query. */ }
  // Result selection belongs to docking/orders, never to the editable search query.
  // ID/SMARTS/batch text is not a ligand, so it never becomes the fallback.
  const dockingInput = selectedMolecules.size
    ? topMolecules.filter((molecule, index) => selectedMolecules.has(moleculeSelectionId(molecule, index)))
      .map((molecule) => molecule.SMILES_STRING || molecule.SMILES || molecule.smiles || '')
      .filter(Boolean).join(',')
    : (searchType === 'similarity' && queryCount <= 1 ? searchCode.trim() : '');

  const orderSelectedCompounds = () => {
    try {
      const selections = topMolecules.filter((molecule, index) => selectedMolecules.has(moleculeSelectionId(molecule, index))).map((molecule) => {
        const offer = molecule.shopOffer;
        const requested = offer && selectedPacks[offerSelectionKey(offer)];
        const pack = offer?.packs?.find((entry) => entry.mg === requested) || offer?.packs?.[0];
        return { offer, amountMg: pack?.mg };
      });
      const next = addSelectedShopPacks(readShopCart(localStorage), selections);
      writeShopCart(localStorage, next);
      window.dispatchEvent(new Event('cartUpdated'));
      navigate('/dashboard/review-order');
    } catch (error) { showMessage(error.message, 'error'); }
  };

  // Handle checkbox selection
  const handleCheckboxChange = (molecule, index, isChecked) => {
    const moleculeId = moleculeSelectionId(molecule, index);
    
    setSelectedMolecules(prev => {
      const newSelected = new Set(prev);
      if (isChecked) {
        newSelected.add(moleculeId);
      } else {
        newSelected.delete(moleculeId);
      }
      
      return newSelected;
    });
  };

  // Handle select all/unselect all functionality
  const handleSelectAll = (isChecked) => {
    // Keep original result indices, including when a display filter hides rows.
    // Selecting/unselecting the visible subset preserves hidden selections.
    setSelectedMolecules(previous => selectVisibleSmartsRows(
      topMolecules, visibleSmartsIndices, previous, moleculeSelectionId, isChecked,
    ));
  };

  // Determine the state of the select all checkbox
  const getSelectAllState = () => {
    if (visibleSmartsIndices.length === 0) return { checked: false, indeterminate: false };
    
    const totalMolecules = visibleSmartsIndices.length;
    const selectedCount = visibleSmartsIndices.filter((index) => {
      const moleculeId = moleculeSelectionId(topMolecules[index], index);
      return selectedMolecules.has(moleculeId);
    }).length;
    
    if (selectedCount === 0) {
      return { checked: false, indeterminate: false };
    } else if (selectedCount === totalMolecules) {
      return { checked: true, indeterminate: false };
    } else {
      return { checked: false, indeterminate: true };
    }
  };

  // /api/sanitized* require a bearer token. A same-origin <a href> cannot send
  // Authorization, so these used to open a 401 JSON tab after a successful dock.
  const RESULT_DOWNLOAD_TIMEOUT_MS = 15_000;
  const downloadAuthedSimulationFile = async (kind) => {
    if (!simResult?.simulationKey || resultDownloadKind) return;
    const endpoint = kind === 'pdb'
      ? `/sanitizedpdb/${simResult.simulationKey}`
      : `/sanitizedminimalsdf/${simResult.simulationKey}`;
    const filename = kind === 'pdb'
      ? `${simResult.simulationKey}.pdb`
      : `${simResult.simulationKey}.sdf`;
    resultDownloadControllerRef.current?.abort();
    const controller = new AbortController();
    resultDownloadControllerRef.current = controller;
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, RESULT_DOWNLOAD_TIMEOUT_MS);
    setResultDownloadKind(kind);
    try {
      const token = getAuthToken();
      const response = await fetch(API_CONFIG.buildApiUrl(endpoint), {
        signal: controller.signal,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (!response.ok) {
        throw new Error(`Could not download ${kind.toUpperCase()} (HTTP ${response.status})`);
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
    } catch (err) {
      if (err.name === 'AbortError') {
        if (timedOut) showMessage('Download timed out. Try again.', 'error');
        return;
      }
      showMessage(err.message || 'Download failed', 'error');
    } finally {
      window.clearTimeout(timeoutId);
      if (resultDownloadControllerRef.current === controller) {
        resultDownloadControllerRef.current = null;
        setResultDownloadKind('');
      }
    }
  };

  // Stock/open searches are similarity-only and require a provisioned backend; the
  // catalog never stands in silently, so the Search button stays disabled until
  // the availability check reports 'available'.
  const stockFpOptions = (
    stockStatus?.state === 'available'
    && Array.isArray(stockStatus.capabilities?.fingerprintTypes)
    && stockStatus.capabilities.fingerprintTypes.length > 0
  ) ? stockStatus.capabilities.fingerprintTypes : STOCK_FP_FALLBACK_OPTIONS;
  const stockMetricOptions = (
    stockStatus?.state === 'available'
    && Array.isArray(stockStatus.capabilities?.similarityMetrics)
    && stockStatus.capabilities.similarityMetrics.length > 0
  ) ? stockStatus.capabilities.similarityMetrics : STOCK_METRIC_FALLBACK_OPTIONS;
  const stockFpLabel = stockChoiceLabel(stockFpOptions, stockFingerprintType, 'Morgan (ECFP4)');
  const stockMetricLabel = stockChoiceLabel(stockMetricOptions, stockSimilarityMetric, 'Tanimoto (binary)');
  const snapMethod = lastStockMethodRef.current;
  const snapFpLabel = snapMethod
    ? stockChoiceLabel(stockFpOptions, snapMethod.fingerprintType, snapMethod.fingerprintType)
    : stockFpLabel;
  const snapMetricLabel = snapMethod
    ? stockChoiceLabel(stockMetricOptions, snapMethod.similarityMetric, snapMethod.similarityMetric)
    : stockMetricLabel;

  const activeMacrocycleStatus = MACROCYCLE_SOURCES[searchSource] ? macrocycleStatus[searchSource] : null;
  const macrocycleMetricOptions = (
    activeMacrocycleStatus?.state === 'available'
    && Array.isArray(activeMacrocycleStatus.capabilities?.similarityMetrics)
    && activeMacrocycleStatus.capabilities.similarityMetrics.length > 0
  ) ? activeMacrocycleStatus.capabilities.similarityMetrics : MACROCYCLE_METRIC_FALLBACK_OPTIONS;
  const macrocycleMetricLabel = stockChoiceLabel(macrocycleMetricOptions, macrocycleSimilarityMetric, 'Tanimoto (binary)');
  const macrocycleCountMetricsAvailable = macrocycleMetricOptions.some((option) => option.value !== 'tanimoto');
  const snapMacrocycleMethod = lastMacrocycleMethodRef.current;
  const macrocycleResultMethodLabel = snapMacrocycleMethod
    ? stockChoiceLabel(macrocycleMetricOptions, snapMacrocycleMethod.similarityMetric, snapMacrocycleMethod.similarityMetric)
    : macrocycleMetricLabel;

  const stockSearchDisabled = searchSource === 'stock' && stockStatus?.state !== 'available';
  const openSearchDisabled = searchSource === 'open' && (
    openStatus?.state !== 'available'
    || (openUseAi && openStatus?.ai?.enabled !== true)
  );
  const macrocycleSearchDisabled = Boolean(MACROCYCLE_SOURCES[searchSource]) && macrocycleStatus[searchSource]?.state !== 'available';
  const ownedModes = searchModesFromStatus(activeOwnedStatus, searchSource);
  const usesOwnedSearch = isMultiSource(searchSource) || searchType !== 'similarity' || queryCount > 1;
  const sourceSearchDisabled = usesOwnedSearch
    ? !ownedModes.includes(searchType)
    : stockSearchDisabled || openSearchDisabled || macrocycleSearchDisabled;

  // Shown rows (after any SMARTS filter) with RDKit attributes, as a CSV file.
  const downloadResultsCsv = async () => {
    const indices = visibleSmartsIndices;
    const rows = indices.map((index) => topMolecules[index]);
    if (!rows.length) return;
    setResultsExporting(true);
    try {
      const descriptors = await Promise.all(rows.map((mol) => (mol.SMILES_STRING
        ? loadCompoundDescriptors(mol.SMILES_STRING).catch(() => null)
        : Promise.resolve(null))));
      const csv = buildResultsCsv(rows, descriptors, {
        similarity: searchType === 'similarity',
        ranks: indices.map((index) => topMolecules[index]?.rank || index + 1),
      });
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
      const source = isMultiSource(searchSource) ? collectionsForSource(searchSource).join('+') : searchSource;
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      // Descriptor provenance: the browser RDKit build that produced the values.
      const rdkitVersion = typeof window.rdkitModule?.version === 'function' ? window.rdkitModule.version() : '';
      link.download = `pyxis-${source}-results-${stamp}${rdkitVersion ? `-rdkit${rdkitVersion}` : ''}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      showMessage(`Results could not be exported: ${error.message}`, 'error');
    } finally {
      setResultsExporting(false);
    }
  };

  const handleCopySmiles = async () => {
    if (ketcherIframeRef.current) {
      try {
        const ketcher = ketcherIframeRef.current.contentWindow.ketcher;
        if (ketcher) {
          const smiles = await ketcher.getSmiles();
          if (smiles) {
            await copyToClipboard(smiles);
            setSearchCode(smiles); // Also update the search box
            showClipboardConfirmation();
          } else {
            showMessage("Draw a molecule before copying its SMILES.", "error");
          }
        } else {
          showMessage("The molecule editor is still loading. Please try again.", "error");
        }
      } catch (err) {
        console.error("Failed to get SMILES from Ketcher:", err);
        showMessage("SMILES could not be copied. Make sure a molecule is drawn.", "error");
      }
    }
  };

  const handleEditorLoad = () => {
    window.clearTimeout(editorReadyTimerRef.current);
    const startedAt = Date.now();
    const checkReady = () => {
      if (typeof ketcherIframeRef.current?.contentWindow?.ketcher?.getSmiles === 'function') {
        // Ketcher's startup textarea autofocus can scroll the whole dashboard.
        // Boot it with display:none, then release its startup focus before
        // revealing it. User focus after readiness belongs to the user.
        ketcherIframeRef.current.contentDocument?.activeElement?.blur();
        setEditorState('ready');
      } else if (Date.now() - startedAt > 60000) {
        setEditorState('error');
      } else {
        editorReadyTimerRef.current = window.setTimeout(checkReady, 100);
      }
    };
    checkReady();
  };

  // One quiet status line in the query header instead of a full-width banner.
  // Unavailable states stay as explicit alerts below it.
  let availability = null;
  if (isMultiSource(searchSource)) {
    if (activeOwnedStatus?.state === 'loading') availability = { loading: true, text: 'Checking availability…' };
    else if (activeOwnedStatus?.state === 'available') availability = { text: `${collectionsForSource(searchSource).map(collectionLabel).join(' + ')} · searched together${activeOwnedStatus.modes?.length === 1 ? ' · similarity only for this selection' : ''}` };
  } else if (searchSource === 'stock' && stockStatus) {
    if (stockStatus.state === 'loading') availability = { loading: true, text: 'Checking availability…' };
    else if (stockStatus.state === 'available') availability = { text: `Stock compounds · ${stockStatus.dataset.rowCount ? `${stockStatus.dataset.rowCount.toLocaleString()} searchable` : 'ready'}` };
  } else if (MACROCYCLE_SOURCES[searchSource]) {
    const status = macrocycleStatus[searchSource];
    if (status?.state === 'loading') availability = { loading: true, text: 'Checking availability…' };
    else if (status?.state === 'available') availability = { text: `${(status.dataset?.rowCount || MACROCYCLE_SOURCES[searchSource].count).toLocaleString()} searchable ${searchSource === 'both' ? '· real RPX + virtual VPX' : searchSource === 'real' ? '· current stock unverified' : '· virtual designs'}` };
  } else if (searchSource === 'open' && openStatus) {
    if (openStatus.state === 'loading') availability = { loading: true, text: 'Checking availability…' };
    else if (openStatus.state === 'available') availability = { text: 'ChEMBL · queries leave Pyxis' };
  }

  return (
    <div className="min-h-screen flex flex-col pt-4 pb-4 bg-gray-50 w-full px-2 sm:px-4">
      {active && message && (
        <div className="fixed right-4 top-20 z-[70] w-[min(28rem,calc(100vw-2rem))]" role="status" aria-live="polite">
          <Alert
            color={messageType === "error" ? "red" : "green"}
            dismissible
            onClose={() => setMessage('')}
          >
            {message}
          </Alert>
        </div>
      )}
      {active && <MoleculePreviewTooltip preview={structurePreview} id={structurePreviewId} />}

      <fieldset className="mb-4 min-w-0 rounded-2xl border border-slate-200 bg-white p-[1rem] shadow-sm dark:border-slate-700 sm:p-[1.25rem]">
        <legend className="sr-only">Compound collection</legend>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">Pyxis compound catalog</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">{sourceBlurb(searchSource)}</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {COLLECTION_GROUPS.map(({ title, detail, collections }) => {
            const selectedList = collectionsForSource(searchSource);
            const selectedCount = collections.filter((value) => selectedList.includes(value)).length;
            return (
              <fieldset key={title} className={`min-w-0 rounded-xl border px-3 py-2.5 transition-colors ${selectedCount ? 'bg-brand-50 ring-2 ring-brand-500' : 'border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600'}`}>
                <legend className="sr-only">{title}</legend>
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input type="checkbox" aria-label={`All ${title.toLowerCase()}`} checked={selectedCount === collections.length}
                    ref={(el) => { if (el) el.indeterminate = selectedCount > 0 && selectedCount < collections.length; }}
                    onChange={(e) => handleCollectionsChange(collections, e.target.checked)} className="mt-0.5 h-4 w-4 accent-teal-700" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold leading-5 text-slate-900 dark:text-slate-50">{title}</span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">{detail}</span>
                  </span>
                </label>
                <div className="mt-2 flex flex-wrap gap-1.5 pl-6">
                  {OWNED_COLLECTIONS.filter((entry) => collections.includes(entry.value)).map((entry) => (
                    <label key={entry.value} className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${selectedList.includes(entry.value) ? 'border-slate-900 bg-slate-900 text-white dark:border-brand-500 dark:bg-brand-500 dark:text-slate-950' : 'border-slate-300 text-slate-700 hover:border-slate-400 dark:border-slate-600 dark:text-slate-200'}`}>
                      <input type="checkbox" aria-label={entry.fullLabel} checked={selectedList.includes(entry.value)} onChange={(e) => handleCollectionsChange([entry.value], e.target.checked)} className="sr-only" />
                      {entry.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
          <label className={`flex min-w-0 cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 transition-colors ${searchSource === 'open' ? 'bg-brand-50 ring-2 ring-brand-500' : 'border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600'}`}>
            <input type="radio" name="searchSource" value="open" checked={searchSource === 'open'} onChange={() => handleSourceChange('open')} className="mt-0.5 h-4 w-4 accent-teal-700" />
            <span className="min-w-0">
              <span className="block text-sm font-semibold leading-5 text-slate-900 dark:text-slate-50">Open compounds</span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">ChEMBL discovery · searched on its own</span>
            </span>
          </label>
        </div>
      </fieldset>

      <div className="grid w-full min-w-0 gap-4 lg:grid-cols-[minmax(25rem,29rem)_minmax(0,1fr)] 2xl:grid-cols-[minmax(27rem,31rem)_minmax(0,1fr)] lg:items-start">
      <div className="flex min-w-0 flex-col gap-[1rem]">
      <div id="query-panel" className="flex min-w-0 flex-col gap-[1.125rem] rounded-2xl border border-slate-200 bg-white p-[1rem] shadow-sm dark:border-slate-700 sm:p-[1.25rem]">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">Find compounds</h2>
          {availability && (
            <p className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400" role="status" aria-live="polite">
              {availability.loading
                ? <Spinner className="h-3 w-3" />
                : <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-green-500" />}
              {availability.text}
            </p>
          )}
        </div>

        {isMultiSource(searchSource) && activeOwnedStatus?.state === 'unavailable' && (
          <Alert color="amber">
            <Typography variant="small">Search is not available for this selection: {activeOwnedStatus.reason} No other collection was searched.</Typography>
          </Alert>
        )}
        {/* Stock-compound availability: a clear state, never a silent corpus switch. */}
        {searchSource === "stock" && !usesOwnedSearch && stockStatus && stockStatus.state === "unavailable" && (
          <Alert color="amber">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <Typography variant="small">
                Stock-compound search is not available yet: {stockStatus.reason} Please try again later or choose another collection.
              </Typography>
              <button
                type="button"
                className="w-fit shrink-0 text-sm font-semibold underline"
                onClick={fetchStockStatus}
              >
                Check again
              </button>
            </div>
          </Alert>
        )}
        {MACROCYCLE_SOURCES[searchSource] && !usesOwnedSearch && macrocycleStatus[searchSource]?.state === 'unavailable' && (
          <Alert color="amber">
            <div className="flex items-center justify-between gap-2">
              <span>{MACROCYCLE_SOURCES[searchSource].label} search is unavailable: {macrocycleStatus[searchSource].reason}</span>
              <button type="button" className="shrink-0 text-sm font-semibold underline" onClick={() => fetchMacrocycleStatus(searchSource)}>Check again</button>
            </div>
          </Alert>
        )}
        {searchSource === "open" && !usesOwnedSearch && openStatus && openStatus.state === "unavailable" && (
          <Alert color="amber">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <Typography variant="small">
                Open compounds search is not available: {openStatus.reason} Choose another collection above or try again later.
              </Typography>
              <button
                type="button"
                className="w-fit shrink-0 text-sm font-semibold underline"
                onClick={fetchOpenStatus}
              >
                Check again
              </button>
            </div>
          </Alert>
        )}

        {/* New methods are enabled only by the selected source's live capability response. */}
        <SegmentedControl
          legend="Search type"
          name="searchType"
          value={searchType}
          describedBy={searchSource !== 'asinex' ? 'search-type-status' : undefined}
          onChange={(next) => (searchSource === 'asinex' ? setSearchType(next) : handleSearchModeChange(next))}
          options={searchSource === 'asinex'
            ? [
              { value: 'similarity', label: 'Similarity' },
              { value: 'substructure', label: 'Substructure' },
              { value: 'structure', label: 'Structure' },
              { value: 'bas', label: 'BAS' },
              { value: 'molweight', label: 'Mol weight' },
            ]
            : OWNED_SEARCH_MODES.map((option) => ({
              value: option.value,
              label: SHORT_MODE_LABELS[option.value] || option.label,
              disabled: option.value !== 'similarity' && !ownedModes.includes(option.value),
              title: option.value !== 'similarity' && !ownedModes.includes(option.value) ? 'Not available for this collection' : option.label,
            }))}
        />

        {searchSource === "open" && !usesOwnedSearch && openStatus && openStatus.state === "available" && (
          <div className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
            <SegmentedControl
              legend="Open compounds search mode"
              name="openSearchMode"
              size="sm"
              value={openUseAi ? 'ai' : 'plain'}
              onChange={(next) => setOpenUseAi(next === 'ai')}
              options={[
                { value: 'ai', label: `AI search${openStatus.ai?.enabled ? '' : ' (unavailable)'}`, disabled: !openStatus.ai?.enabled },
                { value: 'plain', label: 'Search without AI' },
              ]}
            />
            {openUseAi && openStatus.ai?.enabled && (
              <label className="block">
                <span className={FIELD_LABEL}>Optional instruction</span>
                <textarea
                  value={openInstruction}
                  onChange={(e) => setOpenInstruction(e.target.value.slice(0, 500))}
                  rows={2}
                  placeholder="e.g. Prefer compact benzothiazoles if present among hits. Do not change the query SMILES."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600"
                />
                <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">
                  Instructions cannot silently change the SMILES, threshold, or result count — conflicts are explained.
                </span>
              </label>
            )}
            {!openStatus.ai?.enabled && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                AI: {openStatus.ai?.reason || 'not configured'}. Deterministic “Search without AI” still works.
              </p>
            )}
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              Your query is sent to external providers{openStatus.externalDestination ? ` (${openStatus.externalDestination})` : ''}.
              Scores are always calculated with RDKit Morgan radius&nbsp;2 / 2048-bit Tanimoto (chirality off), never by the model.
              Results are ranked among retrieved candidates, not guaranteed exhaustive database-wide top-N.
              Open compounds are not stocked or priced here — selection is for docking handoff only.
            </p>
            {openAiStage && (
              <p className="text-xs font-medium text-slate-700 dark:text-slate-200" role="status" aria-live="polite">
                {openAiStage}
              </p>
            )}
            {openAiExplanation && (
              <p className="whitespace-pre-wrap text-xs text-slate-700 dark:text-slate-200">
                {openAiExplanation}
              </p>
            )}
          </div>
        )}

        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">{queryFieldLabel(searchSource === "asinex", searchType)}</span>
            <div className="w-36 shrink-0">
              <SegmentedControl
                legend="Query input"
                name="queryType"
                size="sm"
                value={queryType}
                onChange={(next) => { if (next === 'draw') setEditorVisited(true); setQueryType(next); }}
                options={[
                  { value: 'text', label: 'Paste' },
                  {
                    value: 'draw',
                    label: 'Draw',
                    disabled: searchType === 'id',
                    title: searchType === 'id' ? 'Compound ID lookup takes typed IDs' : undefined,
                    inputProps: { onFocus: () => setEditorVisited(true) },
                    labelProps: { onPointerEnter: () => setEditorVisited(true) },
                  },
                ]}
              />
            </div>
          </div>

          {editorVisited && (
            <div id="editor" hidden={queryType === "text"} className={`${queryType === 'text' ? 'hidden' : 'flex'} w-full min-w-0 flex-col gap-2`}>
              <div className={`${editorExpanded ? 'h-[min(75vh,42rem)]' : 'h-[min(48vh,26rem)]'} relative overflow-hidden rounded-xl border border-slate-300 bg-white transition-colors focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/20 dark:border-slate-600`}>
                {editorState !== 'ready' && (
                  <div role="status" aria-live="polite" className="absolute inset-0 flex items-center justify-center gap-3 p-4 text-sm text-slate-600 dark:text-slate-300">
                    {editorState === 'loading' ? <><Spinner className="h-5 w-5" />Loading molecule editor…</> : (
                      <span className="flex flex-col items-center gap-2 text-center">
                        The molecule editor could not start.
                        <button type="button" className="font-medium text-slate-900 underline dark:text-brand-300" onClick={() => { setEditorState('loading'); setEditorReloadKey((key) => key + 1); }}>Retry</button>
                      </span>
                    )}
                  </div>
                )}
                <iframe
                  key={editorReloadKey}
                  ref={ketcherIframeRef}
                  src={withAppBase("/ketcher/index.html")}
                  title="Ketcher 2D Chemical Editor"
                  onLoad={handleEditorLoad}
                  onError={() => setEditorState('error')}
                  hidden={editorState !== 'ready'}
                  style={editorState === 'ready' ? undefined : { display: 'none' }}
                  tabIndex={editorState === 'ready' ? 0 : -1}
                  className="h-full w-full border-0 bg-white"
                  allowFullScreen
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <button type="button" onClick={handleCopySmiles} disabled={editorState !== 'ready'} className={SECONDARY_BUTTON}>
                  Use drawing as query
                </button>
                <button type="button" className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100" onClick={() => setEditorExpanded((value) => !value)}>
                  {editorExpanded ? 'Compact editor' : 'Expand editor'}
                </button>
              </div>
            </div>
          )}

          <div id="molecule-search" className="flex flex-col gap-1.5">
            <CompoundQueryField
              catalog={searchSource === "asinex"}
              mode={searchType}
              value={searchCode}
              onChange={e => setSearchCode(e.target.value)}
              describedBy={searchSource !== 'asinex' ? 'search-type-status' : undefined}
            />
            {searchSource === "asinex" && <p className="text-xs text-slate-500 dark:text-slate-400">CAS, IUPAC name, InChI, and InChIKey also work.</p>}
            {searchSource !== 'asinex' && (
              <div id="search-type-status" className="text-xs leading-relaxed text-slate-500 dark:text-slate-400" aria-live="polite">
                {searchNotice ? <span className="mb-1 block text-slate-700 dark:text-slate-200">{searchNotice}</span> : null}
                {activeOwnedStatus?.state === 'loading' ? 'Checking additional search methods…' : null}
                {activeOwnedStatus?.state === 'unavailable' ? activeOwnedStatus.reason : null}
                {activeOwnedStatus?.state === 'available' ? `Up to ${activeOwnedStatus.maxQueries || 20} queries, one per line or comma-separated. ${searchType === 'id' ? 'IDs are looked up only in the selected collection.' : searchType === 'exact' ? 'Exact structure compares canonical chemistry, including stereochemistry.' : searchType === 'substructure' ? 'Use a SMILES fragment or SMARTS pattern. Chirality is respected where specified.' : queryCount > 1 ? 'Batch similarity uses the deterministic search, without AI.' : ''}${searchSource === 'open' ? ' Queries are sent to ChEMBL; open compounds are discovery-only.' : ''}` : null}
              </div>
            )}
          </div>
        </div>

        {searchType === "similarity" && (
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-3 text-sm">
              <span className="shrink-0 font-medium text-slate-700 dark:text-slate-200">Min. similarity</span>
              <input
                type="range"
                min={searchSource === "stock" || isMultiSource(searchSource) ? "0.1" : searchSource === "open" ? "0.4" : MACROCYCLE_SOURCES[searchSource] ? "0.1" : "0"}
                max="1"
                step="0.1"
                value={similarityThreshold}
                onChange={(e) => handleThresholdChange(parseFloat(e.target.value))}
                className="h-1.5 min-w-0 flex-1 cursor-pointer accent-slate-900 dark:accent-brand-500"
              />
              <output className="w-11 shrink-0 rounded-md bg-slate-100 py-0.5 text-center font-mono text-sm font-semibold tabular-nums text-slate-900 dark:bg-slate-950 dark:text-slate-50">
                {similarityThreshold.toFixed(1)}
              </output>
            </label>

            {searchSource === "stock" && (
              <details className="group rounded-xl border border-slate-200 dark:border-slate-700">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
                  <span className="font-medium text-slate-700 dark:text-slate-200">Method</span>
                  <span className="min-w-0 flex-1 truncate text-right text-xs text-slate-500 dark:text-slate-400">{stockFpLabel} · {stockMetricLabel}</span>
                  <ChevronDownIcon className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <div className="grid gap-3 border-t border-slate-200 p-3 dark:border-slate-700 sm:grid-cols-2">
                  <label className="block min-w-0">
                    <span className={FIELD_LABEL}>Fingerprint</span>
                    <select
                      aria-label="Stock fingerprint"
                      value={stockFingerprintType}
                      onChange={(e) => handleStockMethodChange('fingerprint', e.target.value)}
                      className={FIELD_INPUT}
                    >
                      {stockFpOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block min-w-0">
                    <span className={FIELD_LABEL}>Metric</span>
                    <select
                      aria-label="Stock metric"
                      value={stockSimilarityMetric}
                      onChange={(e) => handleStockMethodChange('metric', e.target.value)}
                      className={FIELD_INPUT}
                    >
                      {stockMetricOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                  <p className="text-xs text-slate-500 dark:text-slate-400 sm:col-span-2">These are binary fingerprints. A score of 1 is not proof of exact chemical identity — use Exact structure for that.</p>
                </div>
              </details>
            )}
            {MACROCYCLE_SOURCES[searchSource] && activeMacrocycleStatus?.state === 'available' && (
              <details className="group rounded-xl border border-slate-200 dark:border-slate-700">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
                  <span className="font-medium text-slate-700 dark:text-slate-200">Method</span>
                  <span className="min-w-0 flex-1 truncate text-right text-xs text-slate-500 dark:text-slate-400">Morgan (ECFP4) · {macrocycleMetricLabel}</span>
                  <ChevronDownIcon className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <div className="space-y-2 border-t border-slate-200 p-3 dark:border-slate-700">
                  <label className="block min-w-0">
                    <span className={FIELD_LABEL}>Similarity method</span>
                    <select
                      aria-label="Macrocycle similarity method"
                      value={macrocycleSimilarityMetric}
                      onChange={(e) => handleMacrocycleMethodChange(e.target.value)}
                      className={FIELD_INPUT}
                    >
                      {macrocycleMetricOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Each method compares RDKit Morgan (ECFP4) environments. Frequency-weighted metrics are a Pyxis method, not MOE ctanimoto; those scores are not comparable with MOE. {macrocycleCountMetricsAvailable ? '' : 'Count metrics require a rebuilt index.'}</p>
                </div>
              </details>
            )}
            {searchSource === "open" && (
              <label className="flex items-center gap-3 text-sm">
                <span className="shrink-0 font-medium text-slate-700 dark:text-slate-200">Max results</span>
                <select
                  value={openMaxResults}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setOpenMaxResults(next);
                    openMaxResultsRef.current = next;
                    if (searchSourceRef.current === 'open') {
                      handleThresholdChange(similarityThresholdRef.current);
                    }
                  }}
                  className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600"
                  title="Bounded requested count (server cap 100). Pagination stays inside this ranked set."
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </label>
            )}
          </div>
        )}

        {/* Molecular weight range (legacy catalog only) */}
        {searchType === "molweight" && (
          <div className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 molecular-weight-range dark:border-slate-700">
            <div className="flex items-center justify-between text-sm font-medium text-slate-700 dark:text-slate-200">
              <span>Molecular weight</span>
              <span className="font-mono tabular-nums">{parseFloat(molWeightMin).toFixed(2)} – {parseFloat(molWeightMax).toFixed(2)}</span>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">Min
              <input type="range" min="0" max="1000" step="0.01" value={molWeightMin}
                onChange={(e) => { const newMin = parseFloat(e.target.value); if (newMin <= molWeightMax) setMolWeightMin(newMin); }}
                className="min-w-0 flex-1 accent-slate-900 dark:accent-brand-500" />
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">Max
              <input type="range" min="0" max="1000" step="0.01" value={molWeightMax}
                onChange={(e) => { const newMax = parseFloat(e.target.value); if (newMax >= molWeightMin) setMolWeightMax(newMax); }}
                className="min-w-0 flex-1 accent-slate-900 dark:accent-brand-500" />
            </label>
          </div>
        )}

        <button
          type="button"
          onClick={handleSearch}
          disabled={searchLoading || !searchCode.trim() || sourceSearchDisabled}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-500 px-4 text-base font-semibold text-slate-950 shadow-sm transition-colors hover:bg-brand-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {searchLoading ? <Spinner className="h-4 w-4" /> : <MagnifyingGlassIcon className="h-5 w-5" aria-hidden="true" />}
          {searchLoading ? 'Searching…' : 'Search'}
        </button>

        {searchError && (
          <Alert color="amber">
            <Typography variant="small">{searchError}</Typography>
          </Alert>
        )}
        {searchResult && (
          <details className="rounded-xl border border-slate-200 text-sm dark:border-slate-700">
            <summary className="cursor-pointer px-3 py-2 font-medium">Search result</summary>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap border-t border-slate-200 p-3 font-mono text-xs dark:border-slate-700">
              {JSON.stringify(searchResult, null, 2)}
            </pre>
          </details>
        )}

        <section aria-labelledby="docking-heading" className="flex flex-col gap-3 border-t border-slate-200 pt-4 dark:border-slate-700">
          <div>
            <h3 id="docking-heading" className="text-sm font-semibold text-slate-900 dark:text-slate-50">Docking</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">Docks the selected results, or the query when nothing is selected.</p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" aria-expanded={showSimInputs} aria-controls="simulation-inputs" onClick={() => setShowSimInputs(v => !v)}
              className={`${SECONDARY_BUTTON} ${showSimInputs ? '!border-slate-900 !bg-slate-900 !text-white dark:!border-brand-500 dark:!bg-brand-500 dark:!text-slate-950' : ''}`}>
              1-click docking
            </button>
            <button type="button" aria-expanded={showDiffDockInputs} aria-controls="diffdock-inputs" onClick={() => setShowDiffDockInputs(v => !v)}
              className={`${SECONDARY_BUTTON} ${showDiffDockInputs ? '!border-slate-900 !bg-slate-900 !text-white dark:!border-brand-500 dark:!bg-brand-500 dark:!text-slate-950' : ''}`}>
              DiffDock
            </button>
          </div>
          {showSimInputs && (
            <div id="simulation-inputs" className="flex flex-col gap-2 rounded-xl bg-slate-100 p-3 dark:bg-slate-950">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">1-click docking</span>
              <div className="flex gap-2">
                <input aria-label="PDB ID" placeholder="PDB ID, e.g. 6LU7" value={simPdbId} onChange={e => setSimPdbId(e.target.value)} className={FIELD_INPUT} />
                <button type="button" onClick={handleSimulation} disabled={simLoading || !simPdbId || !dockingInput}
                  className="h-10 shrink-0 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-brand-500 dark:text-slate-950 dark:hover:bg-brand-400">
                  {simLoading ? 'Simulating…' : 'Run docking'}
                </button>
              </div>
            </div>
          )}
          {showDiffDockInputs && (
            <div id="diffdock-inputs" className="flex flex-col gap-2 rounded-xl bg-slate-100 p-3 dark:bg-slate-950">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">DiffDock</span>
              <div className="grid grid-cols-2 gap-2">
                <input aria-label="PDB ID" placeholder="PDB ID" value={diffDockPdbId} onChange={e => setDiffDockPdbId(e.target.value)} className={FIELD_INPUT} />
                <input aria-label="Ligand ID" placeholder="Ligand ID (optional)" value={diffDockLigandId} onChange={e => setDiffDockLigandId(e.target.value)} className={FIELD_INPUT} />
              </div>
              <button type="button" onClick={handleDiffDock} disabled={diffDockLoading || !diffDockPdbId || (!diffDockLigandId.trim() && !dockingInput)}
                className="h-10 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-brand-500 dark:text-slate-950 dark:hover:bg-brand-400">
                {diffDockLoading ? 'Running DiffDock...' : 'Run DiffDock'}
              </button>
            </div>
          )}
          {simLoading && (
            <div className="flex items-start gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700" role="status" aria-live="polite">
              <Spinner className="mt-0.5 h-5 w-5" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-50">Docking in progress · {simElapsedSeconds}s elapsed</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Docking can take a few minutes. Keep this tab open; the result viewer will open automatically when the stored artifacts are ready.</p>
              </div>
            </div>
          )}
          {diffDockLoading && (
            <div className="flex items-start gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700" role="status" aria-live="polite">
              <Spinner className="mt-0.5 h-5 w-5" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-50">Running DiffDock</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Please wait while DiffDock processes your protein-ligand docking…</p>
              </div>
            </div>
          )}
          {simError && (
            <Alert color="red">
              <Typography variant="small"><strong>Docking failed:</strong> {simError}</Typography>
            </Alert>
          )}
          {diffDockError && (
            <Alert color="red">
              <Typography variant="small"><strong>DiffDock failed:</strong> {diffDockError}</Typography>
            </Alert>
          )}
          {simResult && (
            <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-50">Docking result</p>
              {simResult.simulationKey && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={Boolean(resultDownloadKind)}
                    className={SECONDARY_BUTTON}
                    onClick={() => downloadAuthedSimulationFile('pdb')}
                  >
                    {resultDownloadKind === 'pdb' ? 'Downloading PDB…' : 'Download Sanitized PDB'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(resultDownloadKind)}
                    className={SECONDARY_BUTTON}
                    onClick={() => downloadAuthedSimulationFile('sdf')}
                  >
                    {resultDownloadKind === 'sdf' ? 'Downloading SDF…' : 'Download Sanitized SDF'}
                  </button>
                </div>
              )}
              <details className="text-xs">
                <summary className="cursor-pointer text-slate-500 dark:text-slate-400">Raw response</summary>
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-100 p-3 font-mono dark:bg-slate-950">
                  {JSON.stringify(simResult, null, 2)}
                </pre>
              </details>
            </div>
          )}
          {diffDockResult && (
            <details className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700">
              <summary className="cursor-pointer text-sm font-semibold text-slate-900 dark:text-slate-50">DiffDock result</summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-100 p-3 font-mono dark:bg-slate-950">
                {JSON.stringify(diffDockResult, null, 2)}
              </pre>
            </details>
          )}
        </section>
      </div>
      <SearchHistory active={active} onRestore={restoreSavedSearch} />
      </div>
      <section aria-labelledby="results-heading" className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-baseline gap-3">
            <h2 id="results-heading" className="text-lg font-semibold text-slate-900 dark:text-slate-50">Results</h2>
            <span className="text-sm text-slate-500 dark:text-slate-400">{visibleSmartsIndices.length} shown{smartsFiltering ? ` of ${topMolecules.length} loaded` : ''}{hasMore && (searchSource === 'asinex' || isSearchActive) ? ' · more available' : ''}</span>
          </div>
          <div className="flex items-center gap-2">
          {topMolecules.length > 0 && searchSource !== 'asinex' && (
            <button type="button" onClick={downloadResultsCsv} disabled={resultsExporting || visibleSmartsIndices.length === 0}
              title="Shown rows with ID, SMILES, score, TPSA, MW, formula, cLogP, H-bond donors/acceptors, rotatable bonds and snapshot fields, calculated with RDKit"
              className={`${SECONDARY_BUTTON} h-8 !py-0 text-xs`}>
              <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
              {resultsExporting ? 'Preparing CSV…' : 'Download CSV'}
            </button>
          )}
          <label className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            Per page
            <select
              value={pageSize}
              onChange={(e) => {
                const nextPageSize = Number(e.target.value);
                setPageSize(nextPageSize);
                // Reset to first page when changing page size
                setCurrentPage(0);
                setAllMolecules([]);
                setTopMolecules([]);
                setHasMore(true);
                // Refetch with new page size
                if (!isSearchActive) {
                  pageSizeRef.current = nextPageSize;
                  fetchAllMolecules(0, false, nextPageSize);
                }
              }}
              className="h-8 cursor-pointer rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 dark:border-slate-600 dark:text-slate-50"
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
            </select>
          </label>
          </div>
        </div>
        {(['stock', 'both', 'real', 'virtual'].includes(searchSource) || isMultiSource(searchSource)) && topMolecules.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-700">
            <p className="min-w-0 flex-1 text-xs text-slate-500 dark:text-slate-400">
              <span className="mr-2 text-sm font-semibold text-slate-900 dark:text-slate-50">{selectedMolecules.size} selected</span>
              Orders support up to 3 distinct compounds. Prices include shipping. You can review shipping and terms before checkout.
            </p>
            <button type="button" disabled={!selectedMolecules.size || searchLoading || topLoading} onClick={orderSelectedCompounds} className="h-9 shrink-0 rounded-lg bg-teal-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-40">Order selected</button>
          </div>
        )}
        {(['stock', 'smallvirtual', 'both', 'real', 'virtual', 'open'].includes(searchSource) || isMultiSource(searchSource)) && (
          // Kept mounted while empty so a configured filter survives a new search.
          <div hidden={topMolecules.length === 0}>
            <MultiSmartsFilter rows={topMolecules} active={active} onChange={setSmartsResult} onFilteringChange={setSmartsFiltering} />
          </div>
        )}
        {smartsSnapshot && smartsFiltering && visibleSmartsIndices.length === 0 && (
          <p role="status" className="mb-3 text-sm text-slate-700 dark:text-slate-300">No loaded results satisfy this SMARTS filter. Unknown structures are not treated as no-match; switch to all rows with annotations to inspect them, or load more results.</p>
        )}
        {smartsSnapshot && smartsFiltering && selectedMolecules.size > 0 && (
          <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">{topMolecules.filter((mol, index) => !isSmartsRowVisible(index) && selectedMolecules.has(moleculeSelectionId(mol, index))).length} selected rows are hidden by this filter and remain included in docking/orders.</p>
        )}
        <div id="results" className="w-full">
          {ownedSearchSummary && (
            <div className="mb-3 rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-slate-700" role="status">
              <p className="font-semibold">{OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label} · {plural(ownedSearchSummary.queries?.length || queryCount, 'query', 'queries')} · {ownedSearchSummary.totalExact === false ? 'at least ' : ''}{plural(ownedSearchSummary.total ?? topMolecules.length, 'matching compound')}</p>
              {ownedSearchSummary.truncated && <p className="mt-1 text-amber-800 dark:text-amber-300">Results reached the search limit. Counts are lower bounds; narrow the query to retrieve more complete matches.</p>}
              <details className="mt-2"><summary className="cursor-pointer">Results for each query</summary>
                <ol className="mt-2 list-decimal space-y-1 pl-6">
                  {(ownedSearchSummary.queries || []).map((entry, index) => <li key={entry.index ?? index} className="break-all">
                    <span className="font-mono">{entry.input || entry.query}</span>{' — '}
                    {entry.status === 'error' || entry.error ? `Invalid: ${entry.error || entry.reason || 'Query could not be searched.'}` : entry.status === 'unmatched' ? 'No matches' : `${entry.truncated ? 'at least ' : ''}${plural(entry.matchCount ?? 0, 'match', 'matches')}`}
                  </li>)}
                </ol>
              </details>
            </div>
          )}
          {/* Header as a block element, not wrapping Card or div */}
          {/* <div className="mb-4">
            <Typography as="h5" variant="h5" color="blue-gray">Top {topMolecules.length} Molecules</Typography>
          </div> */}
          {(initialLoading || (topLoading && topMolecules.length === 0)) && (
            <div className="mb-4 flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300" role="status" aria-live="polite">
              <Spinner className="h-5 w-5" />
              <Typography variant="small" className="text-slate-600 dark:text-slate-300">{searchSource === 'asinex' ? 'Loading catalog molecules...' : 'Loading search results...'}</Typography>
            </div>
          )}
          {topError && (
            <Alert color="red" className="mb-4">{topError}</Alert>
          )}
          {!initialLoading && !topError && topMolecules.length > 0 && (isMultiSource(searchSource) ? (
            <Card className="mb-4 max-h-[min(70vh,44rem)] overflow-auto !rounded-xl border border-slate-200 !shadow-none dark:border-slate-700">
              <CardBody className="p-0">
                <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  {collectionsForSource(searchSource).map(collectionLabel).join(' + ')} · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : 'Similarity'}{searchType === 'similarity' ? ' · one list ranked by Morgan (ECFP4) binary Tanimoto, each score from its collection\'s engine' : ''} · every row keeps its collection · amounts and lead times are dated. Select rows for docking or ordering.
                </div>
                <table className="w-full min-w-[760px] table-fixed text-left text-sm">
                  <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:text-slate-400">
                    <tr>
                      <th className="w-10 px-3 py-2.5 font-semibold"><input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label="Select all compounds" checked={getSelectAllState().checked} ref={(el) => { if (el) el.indeterminate = getSelectAllState().indeterminate; }} onChange={(e) => handleSelectAll(e.target.checked)} /></th>
                      <th className="w-10 px-3 py-2.5 font-semibold">#</th>
                      <th className="w-48 px-3 py-2.5 font-semibold">IDNUMBER · collection</th>
                      <th className="w-28 px-3 py-2.5 font-semibold">Lead time</th>
                      <th className="w-48 px-3 py-2.5 font-semibold">Pack size · price <span className="block text-xs font-normal">EUR / USD</span></th>
                      <th className="w-20 px-3 py-2.5 font-semibold" title="Topological polar surface area, Å², calculated with RDKit">TPSA <span className="block text-xs font-normal normal-case">Å²</span></th>
                      <th className="w-20 px-3 py-2.5 font-semibold">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topMolecules.map((mol, idx) => {
                      if (!isSmartsRowVisible(idx)) return null;
                      const id = moleculeSelectionId(mol, idx);
                      const code = mol.isStockRow ? mol.stockCode : mol.macrocycleCode;
                      const collection = mol.isStockRow ? 'stock' : mol.macrocycleSource;
                      const madeToOrder = collection === 'virtual' || collection === 'smallvirtual';
                      const amount = mol.isStockRow
                        ? (mol.STOCK_MG === null ? '' : formatSnapshotMg(mol.STOCK_MG))
                        : [mol.snapshotMg && `${mol.snapshotMg} mg`, mol.snapshotUm && `${mol.snapshotUm} µmol`].filter(Boolean).join(' · ');
                      return (
                        <tr key={`${id}-${idx}`} className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
                          <td className="px-3 py-2.5"><input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label={`Select ${code}`} checked={selectedMolecules.has(id)} onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)} /></td>
                          <td className="px-3 py-2.5">{idx + 1}</td>
                          <td className="px-3 py-2.5 text-xs">
                            <button type="button" className="font-mono text-sm font-semibold break-all text-slate-900 underline decoration-slate-300 decoration-dotted underline-offset-4 hover:decoration-slate-900 dark:text-slate-50 dark:decoration-slate-500 dark:hover:decoration-slate-50" aria-label={`Preview ${code}`} {...structurePreviewTrigger(mol.SMILES_STRING, code)}>{code}</button>
                            {mol.matchedQueryIndices?.length > 0 && <div className="mt-1 text-xs text-teal-700 dark:text-teal-300">Queries {mol.matchedQueryIndices.map((index) => index + 1).join(', ')}</div>}
                            <SmartsAnnotation result={smartsSnapshot} index={idx} />
                            <div className="mt-1 text-xs font-medium text-teal-700 dark:text-teal-300">{collectionLabel(collection)}</div>
                            <div className="mt-0.5 text-slate-500 dark:text-slate-400" title="Dated supplier export; amount and lead time are unverified now">{madeToOrder ? 'made to order' : `${amount || 'No export amount'} · snapshot`}</div>
                          </td>
                          <td className="px-3 py-2.5 text-xs" title="Dated supplier export; amount and lead time are unverified now">{mol.snapshotLeadTime || '—'}</td>
                          <td className="px-3 py-2.5"><CompoundShopPacks offer={mol.shopOffer} onAdded={showMessage} amountMg={mol.shopOffer ? selectedPacks[offerSelectionKey(mol.shopOffer)] : undefined} onPackChange={(mg) => setSelectedPacks((previous) => ({ ...previous, [offerSelectionKey(mol.shopOffer)]: mg }))} /></td>
                          <td className="px-3 py-2.5"><PolarSurfaceValue smiles={mol.SMILES_STRING} /></td>
                          <td className="px-3 py-2.5">{searchType !== 'similarity' ? <span className="font-semibold text-green-600 dark:text-green-400">✓</span> : <SimilarityScore value={mol.SIMILARITY} />}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </CardBody>
            </Card>
          ) : MACROCYCLE_SOURCES[searchSource] ? (
            <Card className="mb-4 max-h-[min(70vh,44rem)] overflow-auto !rounded-xl border border-slate-200 !shadow-none dark:border-slate-700">
              <CardBody className="p-0">
                <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  {MACROCYCLE_SOURCES[searchSource].label} · {ownedSearchSummary ? OWNED_SEARCH_MODES.find((option) => option.value === ownedSearchSummary.mode)?.label : `globally ranked by ${macrocycleResultMethodLabel} over Morgan (ECFP4)`} · RPX/VPX rows keep their source · export amounts and lead times are dated. Select rows for docking or ordering.
                </div>
                <table className="w-full min-w-[760px] table-fixed text-left text-sm">
                  <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:text-slate-400">
                    <tr>
                      <th className="w-10 px-3 py-2.5 font-semibold"><input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label="Select all macrocycles" checked={getSelectAllState().checked} ref={(el) => { if (el) el.indeterminate = getSelectAllState().indeterminate; }} onChange={(e) => handleSelectAll(e.target.checked)} /></th>
                      <th className="w-10 px-3 py-2.5 font-semibold">#</th>
                      <th className="w-44 px-3 py-2.5 font-semibold">IDNUMBER</th>
                      <th className="w-28 px-3 py-2.5 font-semibold">Lead time</th>
                      <th className="w-48 px-3 py-2.5 font-semibold">Pack size · price <span className="block text-xs font-normal">EUR / USD</span></th>
                      <th className="w-20 px-3 py-2.5 font-semibold" title="Topological polar surface area, Å², calculated with RDKit">TPSA <span className="block text-xs font-normal normal-case">Å²</span></th>
                      <th className="w-20 px-3 py-2.5 font-semibold">{searchType === 'similarity' ? 'Similarity' : 'Match'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topMolecules.map((mol, idx) => {
                      if (!isSmartsRowVisible(idx)) return null;
                      const id = moleculeSelectionId(mol, idx);
                      const exportDetails = [
                        mol.snapshotMg && `${mol.snapshotMg} mg`,
                        mol.snapshotUm && `${mol.snapshotUm} µmol`,
                      ].filter(Boolean).join(' · ');
                      return (
                        <tr key={`${mol.macrocycleSource}-${mol.macrocycleRowId}-${idx}`} className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
                          <td className="px-3 py-2.5"><input type="checkbox" className="h-4 w-4 cursor-pointer accent-teal-700" aria-label={`Select ${mol.macrocycleCode}`} checked={selectedMolecules.has(id)} onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)} /></td>
                          <td className="px-3 py-2.5">{idx + 1}</td>
                          <td className="px-3 py-2.5 text-xs">
                            <button type="button" className="font-mono text-sm font-semibold break-all text-slate-900 underline decoration-slate-300 decoration-dotted underline-offset-4 hover:decoration-slate-900 dark:text-slate-50 dark:decoration-slate-500 dark:hover:decoration-slate-50" aria-label={`Preview ${mol.macrocycleCode}`} {...structurePreviewTrigger(mol.SMILES_STRING, mol.macrocycleCode)}>{mol.macrocycleCode}</button>
                            {mol.matchedQueryIndices?.length > 0 && <div className="mt-1 text-xs text-teal-700 dark:text-teal-300">Queries {mol.matchedQueryIndices.map((index) => index + 1).join(', ')}</div>}
                            <SmartsAnnotation result={smartsSnapshot} index={idx} />
                            <div className="mt-1 text-xs font-medium text-teal-700 dark:text-teal-300">{mol.macrocycleSource === 'real' ? 'Real RPX' : 'Virtual VPX'}</div>
                            <div className="mt-0.5 text-slate-500 dark:text-slate-400" title="Dated supplier export; amount and lead time are unverified now">{exportDetails || 'No export amount'} · {mol.macrocycleSource === 'real' ? 'stock unverified' : 'virtual'}</div>
                          </td>
                          <td className="px-3 py-2.5 text-xs" title="Dated supplier export; amount and lead time are unverified now">{mol.snapshotLeadTime || '—'}</td>
                          <td className="px-3 py-2.5"><CompoundShopPacks offer={mol.shopOffer} onAdded={showMessage} amountMg={mol.shopOffer ? selectedPacks[offerSelectionKey(mol.shopOffer)] : undefined} onPackChange={(mg) => setSelectedPacks((previous) => ({ ...previous, [offerSelectionKey(mol.shopOffer)]: mg }))} /></td>
                          <td className="px-3 py-2.5"><PolarSurfaceValue smiles={mol.SMILES_STRING} /></td>
                          <td className="px-3 py-2.5">{searchType !== 'similarity' ? <span className="font-semibold text-green-600 dark:text-green-400">✓</span> : <SimilarityScore value={mol.SIMILARITY} />}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </CardBody>
            </Card>
          ) : searchSource === "stock" ? (
            <Card className="mb-4 max-h-[min(70vh,44rem)] overflow-auto !rounded-xl border border-slate-200 !shadow-none dark:border-slate-700">
              <CardBody className="p-0">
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
                            checked={getSelectAllState().checked}
                            ref={(el) => {
                              if (el) el.indeterminate = getSelectAllState().indeterminate;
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
                  <tbody>
                    {topMolecules.map((mol, idx) => {
                      if (!isSmartsRowVisible(idx)) return null;
                      // Same identity as handleCheckboxChange / docking handoff
                      // (ASINEX_ID holds the stock code for stock rows).
                      const stockMoleculeId = moleculeSelectionId(mol, idx);
                      const isChecked = selectedMolecules.has(stockMoleculeId);
                      const stockSmiles = mol.SMILES_STRING || "";
                      return (
                        <tr key={`${stockMoleculeId}-${idx}`} className="border-b border-slate-100 transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
                          <td className="px-3 py-2.5">
                            <input
                              type="checkbox"
                              aria-label={`Select ${mol.stockCode}`}
                              checked={isChecked}
                              onChange={(e) => handleCheckboxChange(mol, idx, e.target.checked)}
                              className="h-4 w-4 cursor-pointer accent-teal-700"
                            />
                          </td>
                          <td className="px-3 py-2.5">{idx + 1}</td>
                          <td className="p-0 font-mono text-xs whitespace-nowrap">
                            <button
                              type="button"
                              className="w-full px-3 pt-2.5 text-left text-sm font-semibold text-slate-900 underline decoration-slate-300 decoration-dotted underline-offset-4 hover:decoration-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-slate-50 dark:decoration-slate-500"
                              title={mol.stockCode}
                              aria-label={`Preview ${mol.stockCode}`}
                              {...structurePreviewTrigger(stockSmiles, mol.stockCode)}
                            >
                              {mol.stockCode}
                            </button>
                            {mol.matchedQueryIndices?.length > 0 && <div className="mt-1 text-xs text-teal-700 dark:text-teal-300">Queries {mol.matchedQueryIndices.map((index) => index + 1).join(', ')}</div>}
                            <SmartsAnnotation result={smartsSnapshot} index={idx} />
                            <div className="px-3 pb-2.5 font-sans text-xs text-slate-500 dark:text-slate-400" title="Dated snapshot quantity from the supplier export — not live availability">{mol.STOCK_MG === null ? '—' : formatSnapshotMg(mol.STOCK_MG)} · snapshot</div>
                          </td>
                          <td className="px-3 py-2.5 text-xs" title="Dated supplier export lead time; unverified now">{mol.snapshotLeadTime || '—'}</td>
                          <td className="px-3 py-2.5"><CompoundShopPacks offer={mol.shopOffer} onAdded={showMessage} amountMg={mol.shopOffer ? selectedPacks[offerSelectionKey(mol.shopOffer)] : undefined} onPackChange={(mg) => setSelectedPacks((previous) => ({ ...previous, [offerSelectionKey(mol.shopOffer)]: mg }))} /></td>
                          <td className="px-3 py-2.5"><PolarSurfaceValue smiles={mol.SMILES_STRING} /></td>
                          <td className="px-3 py-2.5" title={mol.SIMILARITY !== null && mol.SIMILARITY !== undefined ? `Similarity: ${mol.SIMILARITY}` : "N/A"}>
                            {searchType !== 'similarity' ? <span className="font-semibold text-green-600 dark:text-green-400">✓</span> : <SimilarityScore value={mol.SIMILARITY} />}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </CardBody>
            </Card>
          ) : searchSource === "open" ? (
            <Card className="mb-4 max-h-[min(70vh,44rem)] overflow-auto !rounded-xl border border-slate-200 !shadow-none dark:border-slate-700">
              <CardBody className="p-0">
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
                            checked={getSelectAllState().checked}
                            ref={(el) => {
                              if (el) el.indeterminate = getSelectAllState().indeterminate;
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
                              {...structurePreviewTrigger(openSmiles, mol.chemblId, { hover: false })}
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
              </CardBody>
            </Card>
          ) : (
            <Card className="mb-4 max-h-[min(70vh,44rem)] overflow-auto !rounded-xl border border-slate-200 !shadow-none dark:border-slate-700">
              <CardBody className="p-0">
                <table className="w-full text-left">
                  <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(0_0_0/0.08)] dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold bg-white">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={getSelectAllState().checked}
                            ref={(el) => {
                              if (el) el.indeterminate = getSelectAllState().indeterminate;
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
              </CardBody>
            </Card>
          ))}
          
          {/* Pagination Loading Indicator */}
          {topLoading && topMolecules.length > 0 && (
            <div className="flex items-center justify-center gap-2 mb-4 py-4">
              <Spinner className="h-5 w-5 text-blue-500" />
              <Typography variant="small" color="gray">Loading more molecules...</Typography>
            </div>
          )}
          {isSearchActive && hasMore && !topLoading && topMolecules.length > 0 && (
            <button type="button" className={`${SECONDARY_BUTTON} mb-4 w-full`} onClick={loadMoreSearchResults}>
              Load more results
            </button>
          )}
          
          {/* No More Data Message */}
          {!hasMore && topMolecules.length > 0 && !topLoading && (
            <div className="text-center py-4 mb-4">
              <Typography variant="small" color="gray">
                No more results to load. {topMolecules.length} results loaded · {visibleSmartsIndices.length} visible.
              </Typography>
            </div>
          )}
          
          {/* No Data State */}
          {(!isSearchActive ? catalogSettled : !searchLoading) && !initialLoading && !topLoading && !topError && !searchError && topMolecules.length === 0 && (
            <div className="rounded-xl border-2 border-dashed border-slate-200 px-6 py-14 text-center dark:border-slate-700" role="status" aria-live="polite">
              <MagnifyingGlassIcon className="mx-auto mb-3 h-8 w-8 text-slate-300 dark:text-slate-600" aria-hidden="true" />
              <Typography variant="small" className="mx-auto max-w-md text-slate-500 dark:text-slate-400">
                {searchSource === "stock"
                  ? isSearchActive
                    ? `No stock compounds matched this structure at the current ${stockMetricLabel} threshold (${similarityThreshold.toFixed(1)}) with ${stockFpLabel}. Lower the similarity threshold or try another molecule.`
                    : "Search stock compounds: enter a SMILES or draw a molecule, then select Search."
                  : MACROCYCLE_SOURCES[searchSource]
                    ? isSearchActive
                      ? `No ${MACROCYCLE_SOURCES[searchSource].label.toLowerCase()} matched at this threshold. Lower it or try another structure.`
                      : `Search ${MACROCYCLE_SOURCES[searchSource].label.toLowerCase()}: enter a SMILES or draw a molecule, then select Search.`
                  : isMultiSource(searchSource)
                    ? isSearchActive
                      ? `No compounds in ${collectionsForSource(searchSource).map(collectionLabel).join(', ')} matched this search. Lower the threshold or try another structure.`
                      : `Search ${collectionsForSource(searchSource).map(collectionLabel).join(', ')}: enter a SMILES or draw a molecule, then select Search.`
                  : searchSource === "open"
                    ? isSearchActive
                      ? "No open compounds matched this structure at the current threshold among retrieved ChEMBL candidates. Lower the similarity threshold or try another molecule."
                      : "Search open compounds: enter a SMILES or draw a molecule, then select Search. Your query is sent to ChEMBL."
                  : queryType === "text"
                    ? isSearchActive
                      ? "No molecules matched this search. Try another query or adjust the search options."
                      : "Enter a molecule identifier or structure above, then select Search."
                    : "No catalog molecules are available right now."}
              </Typography>
            </div>
          )}
        </div>
      </section>
      </div>
      {active && showClipboardPopup && (
        <Alert color="green" className="fixed top-4 left-1/2 transform -translate-x-1/2 z-50 w-fit px-6 py-3 text-center">
          SMILES copied and placed in the query
        </Alert>
      )}
    </div>
  );
}

export default Simulation;
