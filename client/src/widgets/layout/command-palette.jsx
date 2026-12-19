import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  ArrowPathIcon,
  Bars3Icon,
  BeakerIcon,
  BookmarkIcon,
  BookOpenIcon,
  BuildingOfficeIcon,
  ClipboardDocumentListIcon,
  ClockIcon,
  CreditCardIcon,
  CubeTransparentIcon,
  FolderIcon,
  FunnelIcon,
  HomeIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Square2StackIcon,
  SunIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { SIDENAV_DOCK_MIN_WIDTH } from '@/context';
import { API_CONFIG, getAuthToken } from '@/utils/constants';
import { getSet, listProjects, listSets } from '@/utils/workspaceApi';
import { copyToClipboard } from '@/utils/copyToClipboard';
import { isRunnableQuery } from '@/utils/savedSets';
import { queueSavedSearchRestore, RECORDED_EVENT } from '@/utils/searchHistory';
import {
  WORKSPACE_CHANGED_EVENT,
  buildCommandGroups,
  buildContextActions,
  buildWorkspaceCommandItems,
  canCommitPrivateFetch,
  createPrivateWorkLoader,
  formatPrivateFailureMessage,
  getVisiblePageDestinations,
  queueHomeSearchFocus,
  readRecentPagePaths,
  recordRecentPagePath,
} from '@/utils/commandPalette';

const PRIVATE_CACHE_TTL_MS = 15_000;
const PRIVATE_FETCH_TIMEOUT_MS = 10_000;

const ICON_MAP = {
  home: HomeIcon,
  clock: ClockIcon,
  layers: Square2StackIcon,
  cube: CubeTransparentIcon,
  dna: CubeTransparentIcon,
  beaker: BeakerIcon,
  sparkles: SparklesIcon,
  arrows: ArrowPathIcon,
  book: BookOpenIcon,
  receipt: ClipboardDocumentListIcon,
  credit: CreditCardIcon,
  building: BuildingOfficeIcon,
  shield: ShieldCheckIcon,
  search: MagnifyingGlassIcon,
  sun: SunIcon,
  moon: MoonIcon,
  folder: FolderIcon,
  bookmark: BookmarkIcon,
  'history-search': ClockIcon,
  filter: FunnelIcon,
  menu: Bars3Icon,
  link: LinkIcon,
};

function PaletteIcon({ name, active }) {
  const Icon = ICON_MAP[name] || MagnifyingGlassIcon;
  return (
    <span
      aria-hidden="true"
      className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors ${
        active
          ? 'bg-brand-500/15 text-brand-700 shadow-[inset_0_0_0_1px_rgb(var(--brand-500)/0.45)] dark:bg-brand-500/20 dark:text-brand-200 dark:shadow-[inset_0_0_0_1px_rgb(var(--brand-400)/0.45)]'
          : 'bg-slate-100/80 text-slate-500 shadow-[inset_0_0_0_1px_rgba(7,40,36,0.08)] dark:bg-slate-950/70 dark:text-slate-300 dark:shadow-[inset_0_0_0_1px_rgba(147,174,170,0.16)]'
      }`}
    >
      <Icon className="h-4 w-4" strokeWidth={1.85} />
    </span>
  );
}

const EMPTY_PRIVATE_DATA = Object.freeze({ projects: [], sets: [], searches: [] });
const EMPTY_PRIVATE_STATE = Object.freeze({
  data: EMPTY_PRIVATE_DATA,
  loadingSources: [],
  failedSources: [],
  errors: { projects: null, sets: null, searches: null },
  isLoading: false,
});

async function fetchRecentCompoundSearches({ signal, token, timeout = PRIVATE_FETCH_TIMEOUT_MS }) {
  let timedOut = false;
  const localController = new AbortController();
  const onParentAbort = () => localController.abort();
  if (signal?.aborted) localController.abort();
  else if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

  const timer = window.setTimeout(() => {
    timedOut = true;
    localController.abort();
  }, timeout);

  try {
    const response = await fetch(`${API_CONFIG.buildApiUrl('/compound-searches')}?limit=25`, {
      signal: localController.signal,
      headers: {
        accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(payload?.items)) {
      throw new Error(payload?.error || `Could not load recent searches (HTTP ${response.status}).`);
    }
    return payload.items;
  } catch (error) {
    if (timedOut) {
      throw Object.assign(new Error('Recent searches timed out.'), { status: 0, code: 'TIMEOUT' });
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export default function CommandPalette({
  open,
  onClose,
  accountKey,
  pathname,
  isAdmin,
  isPyxisAdmin = false,
  isDark,
  toggleTheme,
  openSidenav,
  onToggleSidenav,
  onNotify,
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentPaths, setRecentPaths] = useState(() => readRecentPagePaths());
  const [envFlags, setEnvFlags] = useState({
    canToggleSidenav: false,
    canFilterHistorySimulations: false,
    canCopyLink: false,
  });

  // In-memory only private saved work; never persisted to localStorage/sessionStorage.
  const [privateState, setPrivateState] = useState(EMPTY_PRIVATE_STATE);
  const [openingLabel, setOpeningLabel] = useState('');
  const [actionError, setActionError] = useState('');

  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const optionRefs = useRef(new Map());
  const lastPointerRef = useRef({ x: -1, y: -1 });
  const currentAccountKeyRef = useRef(accountKey);
  const actionControllerRef = useRef(null);
  const actionSeqRef = useRef(0);
  const loaderRef = useRef(null);
  if (!loaderRef.current) {
    loaderRef.current = createPrivateWorkLoader({
      ttlMs: PRIVATE_CACHE_TTL_MS,
      getCurrentToken: () => getAuthToken(),
      onChange: (snap) => setPrivateState(snap),
    });
  }

  const listboxId = useId();
  const titleId = useId();

  const cancelPendingAction = useCallback(() => {
    actionSeqRef.current += 1;
    actionControllerRef.current?.abort();
    actionControllerRef.current = null;
    setOpeningLabel('');
  }, []);

  // Immediately invalidate and purge in-memory private data whenever account/token changes or logs out.
  useEffect(() => {
    currentAccountKeyRef.current = accountKey;
    cancelPendingAction();
    setActionError('');
    loaderRef.current.reset(accountKey, getAuthToken() || '');
    setRecentPaths(readRecentPagePaths());
  }, [accountKey, cancelPendingAction]);

  // Mark private cache dirty when user saves/edits workspace items or runs a Home search.
  useEffect(() => {
    const markSearchesDirty = () => loaderRef.current.markDirty(['searches']);
    const markWorkspaceDirty = () => loaderRef.current.markDirty(['projects', 'sets']);
    window.addEventListener(RECORDED_EVENT, markSearchesDirty);
    window.addEventListener(WORKSPACE_CHANGED_EVENT, markWorkspaceDirty);
    return () => {
      window.removeEventListener(RECORDED_EVENT, markSearchesDirty);
      window.removeEventListener(WORKSPACE_CHANGED_EVENT, markWorkspaceDirty);
      loaderRef.current.abortAll();
      actionControllerRef.current?.abort();
      actionControllerRef.current = null;
    };
  }, []);

  const loadPrivateWorkOnDemand = useCallback(({ retryFailedOnly = false } = {}) => {
    const token = getAuthToken();
    const requestAccountKey = currentAccountKeyRef.current;
    loaderRef.current.load({
      accountKey: requestAccountKey,
      token,
      retryFailedOnly,
      loaders: {
        projects: ({ signal, token: reqToken }) =>
          listProjects({ signal, summary: true, timeout: PRIVATE_FETCH_TIMEOUT_MS, token: reqToken }),
        sets: ({ signal, token: reqToken }) =>
          listSets({ signal, summary: true, timeout: PRIVATE_FETCH_TIMEOUT_MS, token: reqToken }),
        searches: ({ signal, token: reqToken }) =>
          fetchRecentCompoundSearches({ signal, token: reqToken, timeout: PRIVATE_FETCH_TIMEOUT_MS }),
      },
    });
  }, []);

  // Reset transient query/focus state and trigger on-demand private fetch when opening.
  useEffect(() => {
    if (!open) {
      cancelPendingAction();
      return undefined;
    }
    setQuery('');
    setActiveIndex(0);
    setActionError('');
    setRecentPaths(readRecentPagePaths());
    setEnvFlags({
      canToggleSidenav: typeof window !== 'undefined' && window.innerWidth < SIDENAV_DOCK_MIN_WIDTH,
      canFilterHistorySimulations: Boolean(document.getElementById('history-sim-filter')),
      canCopyLink: typeof window !== 'undefined' && Boolean(window.location?.href),
    });

    loadPrivateWorkOnDemand();

    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, loadPrivateWorkOnDemand, cancelPendingAction]);

  // Close on click/tap outside the modal dialog.
  useEffect(() => {
    if (!open) return undefined;
    const handleOutsidePointerDown = (event) => {
      if (dialogRef.current && !dialogRef.current.contains(event.target)) {
        onClose(true);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, [open, onClose]);

  const pages = useMemo(() => getVisiblePageDestinations({ isAdmin, isPyxisAdmin }), [isAdmin, isPyxisAdmin]);
  const actions = useMemo(
    () =>
      buildContextActions({
        isDark,
        pathname,
        canToggleSidenav: envFlags.canToggleSidenav,
        openSidenav,
        canFilterHistorySimulations: envFlags.canFilterHistorySimulations,
        canCopyLink: envFlags.canCopyLink,
      }),
    [isDark, pathname, envFlags, openSidenav]
  );
  const privateData = privateState.data;
  const workspaceItems = useMemo(() => buildWorkspaceCommandItems(privateData), [privateData]);

  const groups = useMemo(
    () =>
      buildCommandGroups({
        query,
        pages,
        actions,
        workspaceItems,
        recentPaths,
        currentPath: pathname,
      }),
    [query, pages, actions, workspaceItems, recentPaths, pathname]
  );

  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  // Keep active index cleanly bounded whenever results change.
  useEffect(() => {
    setActiveIndex((current) => {
      if (!flatItems.length) return 0;
      return current >= flatItems.length ? 0 : current;
    });
  }, [flatItems.length]);

  const activeItem = flatItems[activeIndex] || null;

  // Scroll highlighted option into view on keyboard navigation.
  useEffect(() => {
    if (!open || !activeItem) return;
    const node = optionRefs.current.get(activeItem.id);
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeItem]);

  const optionIdFor = useCallback(
    (itemId) => `${listboxId}-opt-${itemId.replace(/[^a-zA-Z0-9_-]/g, '-')}`,
    [listboxId]
  );

  const executeItem = useCallback(
    async (item) => {
      if (!item) return;

      if (item.kind === 'page') {
        recordRecentPagePath(item.path);
        onClose(false);
        navigate(item.path);
        return;
      }

      if (item.kind === 'saved-set') {
        const { set, runnable } = item.data || {};
        if (runnable && set?.query && typeof set.query === 'object') {
          onClose(false);
          // Refill-only restore into Home: never autoruns or charges credits.
          queueSavedSearchRestore(set.query);
          navigate('/dashboard/simulation');
          return;
        }
        if (runnable && set?.id) {
          // Summary sets omit `query` — fetch GET /api/workspace/sets/:id on demand
          // before refilling Home (never autorun, stale-guarded across account/token).
          cancelPendingAction();
          const token = getAuthToken();
          const requestAccountKey = currentAccountKeyRef.current;
          if (!token || !requestAccountKey) return;
          const controller = new AbortController();
          actionControllerRef.current = controller;
          const requestSeq = actionSeqRef.current;
          setActionError('');
          setOpeningLabel(set.name);
          try {
            const fullSet = await getSet(set.id, {
              signal: controller.signal,
              timeout: PRIVATE_FETCH_TIMEOUT_MS,
              token,
            });
            const stillValid = canCommitPrivateFetch({
              requestSeq,
              currentSeq: actionSeqRef.current,
              requestAccountKey,
              currentAccountKey: currentAccountKeyRef.current,
              requestToken: token,
              currentToken: getAuthToken(),
              aborted: controller.signal.aborted,
            });
            if (!stillValid) return;
            setOpeningLabel('');
            actionControllerRef.current = null;
            onClose(false);
            if (isRunnableQuery(fullSet?.query)) {
              queueSavedSearchRestore(fullSet.query);
              navigate('/dashboard/simulation');
            } else {
              navigate(`/dashboard/controlpanel?focus=set&id=${encodeURIComponent(set.id)}`, {
                state: { paletteFocusNonce: Date.now() },
              });
            }
          } catch (error) {
            const stillValid = canCommitPrivateFetch({
              requestSeq,
              currentSeq: actionSeqRef.current,
              requestAccountKey,
              currentAccountKey: currentAccountKeyRef.current,
              requestToken: token,
              currentToken: getAuthToken(),
              aborted: controller.signal.aborted,
            });
            if (!stillValid) return;
            setOpeningLabel('');
            actionControllerRef.current = null;
            if (error?.status === 404) loaderRef.current.markDirty(['sets']);
            setActionError(`Couldn’t load “${set.name}”: ${error?.message || 'Please try again.'}`);
          }
          return;
        }
        onClose(false);
        if (set?.id) {
          navigate(`/dashboard/controlpanel?focus=set&id=${encodeURIComponent(set.id)}`, {
            state: { paletteFocusNonce: Date.now() },
          });
        } else {
          navigate('/dashboard/controlpanel?focus=workspace', {
            state: { paletteFocusNonce: Date.now() },
          });
        }
        return;
      }

      if (item.kind === 'project') {
        const project = item.data?.project;
        onClose(false);
        if (project?.id) {
          navigate(`/dashboard/controlpanel?focus=project&id=${encodeURIComponent(project.id)}`, {
            state: { paletteFocusNonce: Date.now() },
          });
        } else {
          navigate('/dashboard/controlpanel?focus=workspace', {
            state: { paletteFocusNonce: Date.now() },
          });
        }
        return;
      }

      if (item.kind === 'saved-search') {
        const search = item.data?.search;
        onClose(false);
        if (search) {
          queueSavedSearchRestore(search);
        }
        navigate('/dashboard/simulation');
        return;
      }

      if (item.kind === 'action') {
        switch (item.actionId) {
          case 'toggle-theme':
            toggleTheme();
            onClose(true);
            return;
          case 'focus-home-search':
            onClose(false);
            queueHomeSearchFocus();
            navigate('/dashboard/simulation');
            return;
          case 'jump-workspace':
            onClose(false);
            navigate('/dashboard/controlpanel?focus=workspace', {
              state: { paletteFocusNonce: Date.now() },
            });
            return;
          case 'jump-compound-searches':
            onClose(false);
            navigate('/dashboard/controlpanel?focus=searches', {
              state: { paletteFocusNonce: Date.now() },
            });
            return;
          case 'jump-linker-history':
            onClose(false);
            navigate('/dashboard/controlpanel?focus=linker', {
              state: { paletteFocusNonce: Date.now() },
            });
            return;
          case 'jump-simulations':
            onClose(false);
            navigate('/dashboard/controlpanel?focus=simulations', {
              state: { paletteFocusNonce: Date.now() },
            });
            return;
          case 'filter-history-simulations':
            onClose(false);
            window.requestAnimationFrame(() => {
              const filterInput = document.getElementById('history-sim-filter');
              filterInput?.scrollIntoView({ block: 'center', behavior: 'smooth' });
              filterInput?.focus();
            });
            return;
          case 'toggle-sidenav':
            onClose(true);
            onToggleSidenav();
            return;
          case 'copy-link':
            onClose(true);
            try {
              await copyToClipboard(window.location.href);
              onNotify?.('Page link copied to clipboard.', 'success', 3500);
            } catch {
              onNotify?.('Could not copy page link.', 'error', 4000);
            }
            return;
          default:
            onClose(true);
        }
      }
    },
    [navigate, onClose, toggleTheme, onToggleSidenav, onNotify, cancelPendingAction]
  );

  const handleDialogKeyDown = (event) => {
    // Safeguard IME composition sessions (Japanese/Chinese/Korean/accent dead keys).
    if (event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }

    // Strict modal focus trap for Tab / Shift+Tab.
    if (event.key === 'Tab') {
      const container = dialogRef.current;
      if (!container) return;
      const focusable = Array.from(
        container.querySelectorAll('input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null);
      if (!focusable.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !container.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !container.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!flatItems.length) return;
      setActiveIndex((current) => (current + 1) % flatItems.length);
      if (document.activeElement !== inputRef.current) {
        inputRef.current?.focus({ preventScroll: true });
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!flatItems.length) return;
      setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
      if (document.activeElement !== inputRef.current) {
        inputRef.current?.focus({ preventScroll: true });
      }
      return;
    }

    if (event.key === 'PageDown') {
      event.preventDefault();
      if (!flatItems.length) return;
      setActiveIndex((current) => Math.min(flatItems.length - 1, current + 5));
      return;
    }

    if (event.key === 'PageUp') {
      event.preventDefault();
      if (!flatItems.length) return;
      setActiveIndex((current) => Math.max(0, current - 5));
      return;
    }

    if (event.key === 'Enter' && event.target === inputRef.current) {
      if (!activeItem) return;
      event.preventDefault();
      executeItem(activeItem);
    }
  };

  if (!open || typeof document === 'undefined') return null;

  const totalPrivateCount =
    privateData.projects.length + privateData.sets.length + privateData.searches.length;
  const activeOptionId = activeItem ? optionIdFor(activeItem.id) : undefined;
  const isRefillHighlight =
    activeItem?.kind === 'saved-search' || (activeItem?.kind === 'saved-set' && activeItem.data?.runnable);
  const partialFailureText = formatPrivateFailureMessage(privateState.failedSources);

  let runningIndex = 0;

  return createPortal(
    <div
      id="command-palette-backdrop"
      className="fixed inset-0 z-[80] flex items-start justify-center bg-slate-950/45 px-3 pt-[7vh] backdrop-blur-sm sm:px-4 sm:pt-[12vh] dark:bg-black/65"
    >
      <div
        id="command-palette-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleDialogKeyDown}
        className="flex w-full max-w-[40rem] flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white/95 text-slate-900 shadow-2xl shadow-slate-950/25 ring-1 ring-black/5 backdrop-blur-xl dark:border-slate-700/80 dark:bg-slate-900/95 dark:text-slate-100 dark:shadow-black/70 dark:ring-white/10"
      >
        <h2 id={titleId} className="sr-only">
          Command palette
        </h2>

        {/* Spotlight search input */}
        <div className="flex items-center gap-3 border-b border-slate-200/80 px-4 py-3.5 dark:border-slate-800">
          <MagnifyingGlassIcon
            aria-hidden="true"
            className="h-5 w-5 shrink-0 text-slate-400 dark:text-slate-400"
            strokeWidth={2}
          />
          <input
            ref={inputRef}
            id="command-palette-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-label="Search pages, saved sets, projects, and actions"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="Search pages, saved sets, projects, or actions…"
            className="min-w-0 flex-1 bg-transparent text-base font-normal text-slate-900 outline-none placeholder:text-slate-400 sm:text-[17px] dark:text-slate-50 dark:placeholder:text-slate-400"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQuery('');
                setActiveIndex(0);
                inputRef.current?.focus({ preventScroll: true });
              }}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <XMarkIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            aria-label="Close command palette"
            onClick={() => onClose(true)}
            className="shrink-0 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-sans text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <span className="hidden sm:inline">Esc</span>
            <XMarkIcon className="h-4 w-4 sm:hidden" aria-hidden="true" />
          </button>
        </div>

        {/* Screen reader live announcement */}
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {query.trim()
            ? flatItems.length === 0
              ? `No matches for ${query.trim()}`
              : `${flatItems.length} ${flatItems.length === 1 ? 'result' : 'results'} available`
            : ''}
        </div>

        {/* Visible partial-failure / on-demand error banner with Retry */}
        {(partialFailureText || actionError) && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/90 bg-amber-50/90 px-4 py-2 text-xs text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-100"
          >
            <span className="min-w-0 flex-1 break-words">
              {actionError || `${partialFailureText} Other items remain available.`}
            </span>
            {partialFailureText && (
              <button
                type="button"
                disabled={privateState.isLoading}
                onClick={() => {
                  setActionError('');
                  loadPrivateWorkOnDemand({ retryFailedOnly: true });
                }}
                className="shrink-0 rounded-md border border-amber-400/80 bg-white/80 px-2.5 py-0.5 text-xs font-semibold text-amber-950 transition-colors hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:opacity-50 dark:border-amber-700 dark:bg-amber-900/60 dark:text-amber-50 dark:hover:bg-amber-900"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {/* Grouped results listbox */}
        <div
          id={listboxId}
          role="listbox"
          aria-label="Command palette results"
          className="max-h-[min(29rem,62dvh)] overflow-y-auto overscroll-contain px-2 py-2"
        >
          {groups.length > 0 ? (
            groups.map((group) => {
              const groupLabelId = `${listboxId}-group-${group.id}`;
              return (
                <fieldset key={group.id} aria-labelledby={groupLabelId} className="m-0 mb-1.5 border-0 p-0 last:mb-0">
                  <div
                    id={groupLabelId}
                    className="flex items-center justify-between px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-400"
                  >
                    <span>{group.title}</span>
                    {group.meta && (
                      <span className="font-normal normal-case tracking-normal text-slate-400/90 dark:text-slate-500">
                        {group.meta}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {group.items.map((item) => {
                      const itemIndex = runningIndex;
                      runningIndex += 1;
                      const isActive = itemIndex === activeIndex;
                      const optId = optionIdFor(item.id);
                      return (
                        <div
                          key={item.id}
                          id={optId}
                          role="option"
                          tabIndex={-1}
                          aria-selected={isActive}
                          data-active={isActive ? 'true' : 'false'}
                          ref={(node) => {
                            if (node) optionRefs.current.set(item.id, node);
                            else optionRefs.current.delete(item.id);
                          }}
                          onMouseMove={(event) => {
                            if (
                              event.clientX === lastPointerRef.current.x &&
                              event.clientY === lastPointerRef.current.y
                            ) {
                              return;
                            }
                            lastPointerRef.current = { x: event.clientX, y: event.clientY };
                            if (activeIndex !== itemIndex) setActiveIndex(itemIndex);
                          }}
                          onMouseDown={(event) => {
                            event.preventDefault();
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              executeItem(item);
                            }
                          }}
                          onClick={() => executeItem(item)}
                          className={`flex w-full cursor-pointer select-none items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors ${
                            isActive
                              ? 'bg-brand-50/70 text-slate-900 shadow-[inset_0_0_0_1px_rgb(var(--brand-500)/0.45)] dark:bg-slate-800/95 dark:text-white dark:shadow-[inset_0_0_0_1px_rgb(var(--brand-400)/0.45)]'
                              : 'text-slate-800 hover:bg-slate-100/70 dark:text-slate-200 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <PaletteIcon name={item.icon} active={isActive} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`truncate text-sm font-medium ${
                                  item.kind === 'saved-search' ? 'font-mono text-[13px]' : ''
                                }`}
                              >
                                {item.label}
                              </span>
                              {item.isCurrent && (
                                <span className="shrink-0 rounded-full border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-300">
                                  Current
                                </span>
                              )}
                            </div>
                            {item.subtitle && (
                              <p className="m-0 truncate text-xs text-slate-500 dark:text-slate-400">
                                {item.subtitle}
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {isActive ? (
                              <>
                                {item.hint && (
                                  <span className="hidden text-[11px] font-medium text-brand-700 sm:inline dark:text-brand-300">
                                    {item.hint}
                                  </span>
                                )}
                                <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-sans text-[11px] font-medium text-slate-600 shadow-sm dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200">
                                  ↵
                                </kbd>
                              </>
                            ) : (
                              item.hint && (
                                <span className="hidden text-[11px] text-slate-400 sm:inline dark:text-slate-500">
                                  {item.hint}
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })
          ) : (
            <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
              <MagnifyingGlassIcon
                aria-hidden="true"
                className="mb-2.5 h-7 w-7 text-slate-300 dark:text-slate-600"
              />
              <p className="m-0 text-sm font-medium text-slate-800 dark:text-slate-100">
                No matches for “{query.trim()}”
              </p>
              <p className="mt-1 max-w-sm text-xs text-slate-500 dark:text-slate-400">
                Try a page name (Folding, History), an action (Light mode, Focus search), or a saved set or project name.
              </p>
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setActiveIndex(0);
                    inputRef.current?.focus({ preventScroll: true });
                  }}
                  className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Clear search
                </button>
              )}
            </div>
          )}
        </div>

        {/* Compact keyboard hints & safety status footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 bg-slate-50/90 px-4 py-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/75 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-sans text-[10px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                ↑↓
              </kbd>
              Navigate
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-sans text-[10px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                ↵
              </kbd>
              Select
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-sans text-[10px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                Esc
              </kbd>
              Close
            </span>
          </div>
          <div className="truncate">
            {openingLabel ? (
              <span>Loading “{openingLabel}”…</span>
            ) : privateState.isLoading ? (
              <span>Loading saved work…</span>
            ) : isRefillHighlight ? (
              <span>Refills Home only — never autoruns</span>
            ) : totalPrivateCount > 0 ? (
              <span>{totalPrivateCount} private saved {totalPrivateCount === 1 ? 'item' : 'items'} searchable</span>
            ) : (
              <span>Pyxis Quick Command</span>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
