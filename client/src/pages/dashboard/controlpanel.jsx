import CompoundStructure from "@/components/CompoundStructure";
import { copyToClipboard } from "@/utils/copyToClipboard";
import React from "react";
import { useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import {
  EllipsisVerticalIcon,
  ArrowDownTrayIcon,
  CheckIcon,
} from "@heroicons/react/24/outline";
import { ClockIcon } from "@heroicons/react/24/solid";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { HISTORY_BATCH, HISTORY_REFRESH_EVENT, historyMolecules, historySearchEntry, decodeSmiles, simulationHistoryRows } from "@/utils/simulationHistory";
import { LinkFragmentHistory } from "@/components/LinkFragmentHistory";
import { SearchHistory } from "@/components/SearchHistory";
import { queueSavedSearchRestore } from "@/utils/searchHistory";
import { queueSetReopen } from "@/utils/savedSets";
import { settleScroll } from "@/utils/settleScroll";
import { useAuth } from "@/context/auth";

const WorkspacePanel = React.lazy(() => import("@/components/workspace/WorkspacePanel"));

const CONTROL_PANEL_FETCH_TIMEOUT_MS = 15_000;

// Plain-markup equivalents of the Material Tailwind components this page used
// (same utility classes, conflicts already resolved), so History does not pull
// @material-tailwind/react into its chunk.
const TEXT_SMALL = "block antialiased font-sans text-sm font-light leading-normal";
const TEXT_SMALL_MONO = "block antialiased text-sm font-light leading-normal text-gray-700 font-mono dark:text-slate-400";
const BUTTON_BASE =
  "align-middle select-none font-sans font-bold text-center uppercase transition-all disabled:opacity-50 disabled:shadow-none disabled:pointer-events-none rounded-lg";
const BUTTON_FILLED_BLUE =
  "bg-blue-700 text-white shadow-md shadow-blue-500/20 hover:shadow-lg hover:shadow-blue-500/40 focus:opacity-[0.85] focus:shadow-none active:opacity-[0.85] active:shadow-none";
const BUTTON_OUTLINED_BLUE =
  "border border-blue-700 text-blue-700 hover:opacity-75 focus:ring focus:ring-blue-200 active:opacity-[0.85]";
const BUTTON_OUTLINED_GRAY =
  "border border-gray-900 text-gray-900 hover:opacity-75 focus:ring focus:ring-gray-300 active:opacity-[0.85]";
const STATUS_CHIP_GRADIENTS = {
  green: "from-green-600 to-green-400",
  blue: "from-blue-600 to-blue-400",
  red: "from-red-600 to-red-400",
  gray: "from-gray-900 to-gray-800",
};
const ALERT_TONES = {
  red: "bg-red-700",
  blue: "bg-blue-700",
};

const HISTORY_SECTIONS = {
  workspace: { label: "Projects and sets", section: "workspace", focus: "workspace-heading" },
  searches: { label: "Compound searches", section: "compound-search-history", focus: "compound-search-history-heading" },
  linker: { label: "Linker searches", section: "linker-history", focus: "linker-history-heading" },
  simulations: { label: "Past simulations", section: "past-simulations", focus: "past-simulations-heading" },
};
const sectionOfHash = (hash) =>
  Object.keys(HISTORY_SECTIONS).find((kind) => `#${HISTORY_SECTIONS[kind].section}` === hash) || "";

// The sections above keep loading and pushing the target down, so hold on to it.
function jumpToSection(kind, behavior) {
  const target = HISTORY_SECTIONS[kind];
  const heading = document.getElementById(target.focus);
  if (heading) {
    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  }
  return settleScroll(() => document.getElementById(target.section)?.scrollIntoView({ behavior, block: "start" }));
}

// The simulation filter and list length to put back when the reader returns with
// Back. In memory and tied to one session, because a filter can be a structure.
let leftHistoryView = null;

const score = (value) => (Number.isFinite(value) ? value.toFixed(3) : "N/A");

function Notice({ tone, className = "", children }) {
  return (
    <div
      role="alert"
      className={`relative flex w-full text-base px-4 py-4 rounded-lg ${ALERT_TONES[tone]} text-white ${className}`}
    >
      <div className="mr-12">{children}</div>
    </div>
  );
}

function CloseButton({ onClick }) {
  return (
    <button
      type="button"
      aria-label="Close"
      onClick={onClick}
      className="relative align-middle select-none font-sans font-medium text-center uppercase transition-all disabled:opacity-50 disabled:shadow-none disabled:pointer-events-none w-10 max-w-[40px] h-10 max-h-[40px] rounded-lg text-xs text-gray-900 hover:bg-gray-900/10 active:bg-gray-900/20 dark:text-slate-300"
    >
      <span className="absolute top-1/2 left-1/2 transform -translate-y-1/2 -translate-x-1/2">
        <span className="text-xl">×</span>
      </span>
    </button>
  );
}

function LoadingSpinner() {
  return (
    <svg
      className="text-gray-300 animate-spin h-8 w-8"
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M32 3C35.8083 3 39.5794 3.75011 43.0978 5.20749C46.6163 6.66488 49.8132 8.80101 52.5061 11.4939C55.199 14.1868 57.3351 17.3837 58.7925 20.9022C60.2499 24.4206 61 28.1917 61 32C61 35.8083 60.2499 39.5794 58.7925 43.0978C57.3351 46.6163 55.199 49.8132 52.5061 52.5061C49.8132 55.199 46.6163 57.3351 43.0978 58.7925C39.5794 60.2499 35.8083 61 32 61C28.1917 61 24.4206 60.2499 20.9022 58.7925C17.3837 57.3351 14.1868 55.199 11.4939 52.5061C8.801 49.8132 6.66487 46.6163 5.20749 43.0978C3.7501 39.5794 3 35.8083 3 32C3 28.1917 3.75011 24.4206 5.2075 20.9022C6.66489 17.3837 8.80101 14.1868 11.4939 11.4939C14.1868 8.80099 17.3838 6.66487 20.9022 5.20749C24.4206 3.7501 28.1917 3 32 3L32 3Z"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M32 3C36.5778 3 41.0906 4.08374 45.1692 6.16256C49.2477 8.24138 52.7762 11.2562 55.466 14.9605C58.1558 18.6647 59.9304 22.9531 60.6448 27.4748C61.3591 31.9965 60.9928 36.6232 59.5759 40.9762"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="text-gray-900"
      />
    </svg>
  );
}

// Disclosure menu with Material Tailwind Menu's behavior: opens to the left of
// its trigger, closes on item press, outside press, Escape and Tab, and
// returns focus to the trigger.
function HistoryMenu({ onRefresh }) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef(null);
  const triggerRef = React.useRef(null);
  const itemRef = React.useRef(null);
  const menuId = React.useId();

  React.useEffect(() => {
    if (!open) return undefined;
    itemRef.current?.focus();
    const closeOnOutsidePress = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const closeOnKey = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      } else if (event.key === "Tab") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnKey);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex">
      <button
        ref={triggerRef}
        type="button"
        aria-label="History actions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((current) => !current)}
        className="relative align-middle select-none font-sans font-medium text-center uppercase transition-all disabled:opacity-50 disabled:shadow-none disabled:pointer-events-none w-8 max-w-[32px] h-8 max-h-[32px] rounded-lg text-xs text-blue-gray-500 hover:bg-blue-gray-500/10 active:bg-blue-gray-500/30 dark:text-slate-300"
      >
        <span className="absolute top-1/2 left-1/2 transform -translate-y-1/2 -translate-x-1/2">
          <EllipsisVerticalIcon strokeWidth={3} className="h-6 w-6" />
        </span>
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          className="absolute right-full top-0 mr-[5px] min-w-[180px] p-3 border border-blue-gray-50 rounded-md shadow-lg shadow-blue-gray-500/10 font-sans text-sm font-normal text-blue-gray-500 overflow-auto focus:outline-none z-[999] bg-white dark:border dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <button
            ref={itemRef}
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setOpen(false);
              triggerRef.current?.focus();
              onRefresh();
            }}
            className="block w-full pt-[9px] pb-2 px-3 rounded-md text-start leading-tight cursor-pointer select-none transition-all hover:bg-blue-gray-50 hover:bg-opacity-80 focus:bg-blue-gray-50 focus:bg-opacity-80 active:bg-blue-gray-50 active:bg-opacity-80 hover:text-blue-gray-900 focus:text-blue-gray-900 active:text-blue-gray-900 outline-none dark:hover:bg-slate-800"
          >
            Refresh all
          </button>
        </div>
      )}
    </div>
  );
}

function AdmetCard({ title, className = "", children }) {
  return (
    <div className={`relative flex flex-col bg-clip-border rounded-xl bg-white text-gray-700 shadow-sm ${className}`}>
      <div className="relative bg-clip-border mt-4 mx-4 rounded-xl overflow-hidden bg-white text-gray-700 p-4">
        <h6 className="block antialiased tracking-normal font-sans text-base font-semibold leading-relaxed text-blue-gray-900">
          {title}
        </h6>
      </div>
      <div className="p-4 pt-0">{children}</div>
    </div>
  );
}

function AdmetRow({ label, value }) {
  return (
    <div className="flex justify-between">
      <p className={`${TEXT_SMALL} text-gray-700`}>{label}</p>
      <p className="block antialiased font-sans text-sm leading-normal text-inherit font-medium">{value}</p>
    </div>
  );
}

function CopySmiles({ text }) {
  const [feedback, setFeedback] = React.useState("");
  return (
    <button type="button" aria-live="polite" onClick={async () => {
      try {
        await copyToClipboard(text);
        setFeedback("Copied");
      } catch {
        setFeedback("Copy failed");
      }
    }}>{feedback || "Copy"}</button>
  );
}

// A native modal dialog: it holds focus, closes on Escape and hides the page
// behind it from screen readers. The parent mounts it only while it is open.
function AdmetDialog({ onClose, returnFocusTo, children }) {
  const ref = React.useRef(null);
  const pressedOutside = React.useRef(false);
  React.useEffect(() => {
    ref.current.showModal();
    return () => {
      // The button that opened it is disabled while a result loads; wait for
      // that render before handing focus back.
      window.requestAnimationFrame(() => returnFocusTo.current?.focus({ preventScroll: true }));
    };
  }, [returnFocusTo]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape already closes a modal dialog; this adds a click outside it
    <dialog
      ref={ref}
      aria-labelledby="history-admet-heading"
      onClose={onClose}
      // Dragging a text selection past the edge also ends in a click on the dialog.
      onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
      onClick={(event) => { if (pressedOutside.current && event.target === event.currentTarget) ref.current.close(); }}
      className="m-auto max-h-[80vh] w-full max-w-[min(72rem,calc(100vw-2rem))] overflow-auto rounded-lg bg-white p-0 text-gray-900 shadow-xl backdrop:bg-black/50 dark:border dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:shadow-black/30"
    >
      <div className="p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 id="history-admet-heading" className="block antialiased tracking-normal font-sans text-xl font-semibold leading-snug text-blue-gray-900 dark:text-slate-50">
            ADMET Properties
          </h2>
          <CloseButton onClick={() => ref.current.close()} />
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function ControlPanel() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const navigationType = useNavigationType();
  const { sessionKey } = useAuth();
  const [returnedTo] = React.useState(() => (navigationType === "POP"
    && leftHistoryView?.key === location.key && leftHistoryView.sessionKey === sessionKey ? leftHistoryView : null));
  const focusKind = searchParams.get("focus") || sectionOfHash(location.hash);
  const focusId = searchParams.get("id") || "";
  const focusNonce = location.state?.paletteFocusNonce || "";
  // Back returns to where the reader was, not to what the link named. Only for the
  // restored entry: a later palette jump on this page has its own location key.
  const atRestoredView = returnedTo?.key === location.key;
  const workspaceFocusTarget = React.useMemo(
    () => (!atRestoredView && (focusKind === "project" || focusKind === "set") && focusId
      ? { kind: focusKind, id: focusId, nonce: focusNonce }
      : null),
    [atRestoredView, focusKind, focusId, focusNonce]
  );

  React.useEffect(() => {
    if (!HISTORY_SECTIONS[focusKind] || atRestoredView) return undefined;
    let stop;
    const frame = window.requestAnimationFrame(() => { stop = jumpToSection(focusKind, "instant"); });
    return () => {
      window.cancelAnimationFrame(frame);
      stop?.();
    };
  }, [focusKind, focusNonce, location.key, atRestoredView]);
  const [userSimulationLogs, setUserSimulationLogs] = React.useState([]);
  const [filter, setFilter] = React.useState(returnedTo?.filter || "");
  const [visibleCount, setVisibleCount] = React.useState(returnedTo?.visibleCount || HISTORY_BATCH);
  const tableFrameRef = React.useRef(null);
  // Honest loading/error/empty states for the simulation table — a failed or
  // empty fetch used to leave the rows showing "Loading..." forever.
  const [logsLoading, setLogsLoading] = React.useState(true);
  const [logsError, setLogsError] = React.useState(null);
  const panelFetchControllerRef = React.useRef(null);
  
  const [choices, setChoices] = React.useState([]);
  const [preview, setPreview] = React.useState(null);
  const dialog = React.useRef(null);
  const trigger = React.useRef(null);

  function showMolecules(molecules, event) {
    trigger.current = event.currentTarget;
    setChoices(molecules);
    setPreview(molecules.length === 1 ? 0 : null);
    dialog.current.showModal();
  }

  function findMolecule(smiles) {
    dialog.current.close();
    queueSavedSearchRestore(historySearchEntry(smiles));
    navigate("/dashboard/simulation");
  }
  
  const admetRefreshTimerRef = React.useRef(null);
  const admetControllerRef = React.useRef(null);

  // ADMET popup state
  const [showAdmetPopup, setShowAdmetPopup] = React.useState(false);
  const [admetResponse, setAdmetData] = React.useState(null);
  const [compoundIndex, setCompoundIndex] = React.useState(0);
  const compounds = admetResponse?.admet?.compounds;
  const admetData = Array.isArray(compounds) && compounds[compoundIndex]
    ? { ...admetResponse, admet: compounds[compoundIndex], smiles: compounds[compoundIndex].smiles }
    : admetResponse;
  const [admetLoading, setAdmetLoading] = React.useState(false);
  const admetTriggerRef = React.useRef(null);
  const [currentSimulationId, setCurrentSimulationId] = React.useState('');

  // History only needs the logs. Refresh, retry and initial load all share
  // the same deadline and supersede any older request.
  const fetchUserSimulationLogs = async () => {
    const token = getAuthToken();
    if (!token) {
      setLogsLoading(false);
      return;
    }
    panelFetchControllerRef.current?.abort();
    const controller = new AbortController();
    panelFetchControllerRef.current = controller;
    const { signal } = controller;
    const timeout = window.setTimeout(() => {
      controller.abort();
      if (getAuthToken() === token) {
        setLogsError("Request timed out");
        setLogsLoading(false);
      }
    }, CONTROL_PANEL_FETCH_TIMEOUT_MS);
    signal.addEventListener("abort", () => window.clearTimeout(timeout), { once: true });
    try {
      setLogsLoading(true);
      setLogsError(null);
      const response = await fetch(API_CONFIG.buildApiUrl('/simulation-logs'), {
        signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        }
      });

      if (!response.ok) {
        throw new Error(await responseErrorText(response));
      }
      
      const data = await response.json();
      
      if (!Array.isArray(data)) throw new Error("Unexpected history response");
      if (!signal.aborted && getAuthToken() === token) setUserSimulationLogs(data);
    } catch (err) {
      if (signal.aborted || getAuthToken() !== token) return;
      console.error('Error fetching simulation logs:', err);
      setLogsError(err.message);
    } finally {
      window.clearTimeout(timeout);
      if (!signal.aborted && getAuthToken() === token) setLogsLoading(false);
    }
  };

  React.useEffect(() => {
    fetchUserSimulationLogs();
    return () => {
      panelFetchControllerRef.current?.abort();
      admetControllerRef.current?.abort();
      window.clearTimeout(admetRefreshTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    leftHistoryView = { key: location.key, sessionKey, filter, visibleCount, tableTop: tableFrameRef.current?.scrollTop || 0 };
  }, [location.key, sessionKey, filter, visibleCount]);
  const tableReady = userSimulationLogs.length > 0;
  React.useLayoutEffect(() => {
    if (tableReady && tableFrameRef.current && returnedTo?.tableTop) tableFrameRef.current.scrollTop = returnedTo.tableTop;
  }, [tableReady, returnedTo]);

  const closeAdmet = () => {
    window.clearTimeout(admetRefreshTimerRef.current);
    admetControllerRef.current?.abort();
    admetControllerRef.current = null;
    setAdmetLoading(false);
    setShowAdmetPopup(false);
  };

  // Format date for display
  const formatDate = (dateString) => {
    return new Date(dateString).toLocaleDateString() + ' ' + new Date(dateString).toLocaleTimeString();
  };

  // Get status color based on simulation or project status
  const getStatusColor = (item) => {
    if (item.status === 'completed') return 'green';
    if (item.status === 'running') return 'blue';
    if (item.status === 'failed') return 'red';
    return 'gray';
  };

  // Check if ADMET data exists for a simulation log
  const hasAdmetData = (log) => {
    return log.admet && typeof log.admet === 'object' && Object.keys(log.admet).length > 0;
  };

  // Read the server's explanatory error (e.g. 403 DEMO_MODE_DISABLED text)
  // instead of surfacing a bare status number in the popups/table.
  const responseErrorText = async (response) => {
    try {
      const body = await response.json();
      return body?.error || body?.details || `HTTP error! status: ${response.status}`;
    } catch {
      return `HTTP error! status: ${response.status}`;
    }
  };

  const { query, matches, visibleLogs } = React.useMemo(
    () => simulationHistoryRows(userSimulationLogs, filter, visibleCount),
    [userSimulationLogs, filter, visibleCount],
  );

  const exportSimulationLogs = () => {
    if (!matches.length) return;
    const csvCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const rows = matches.map((log) => [
      log.simulationKey || log.id || '',
      log.pdbid || log.pdbId || '',
      decodeSmiles(log.smiles || log.SMILES || ''),
      log.timestamp || log.createdAt || '',
      log.status || 'completed',
    ]);
    const csv = [
      ['Simulation ID', 'PDB ID', 'SMILES', 'Timestamp', 'Status'],
      ...rows,
    ].map((row) => row.map(csvCell).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `pyxis-simulations-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  // Function to fetch ADMET data from API
  const fetchAdmetData = async (simulationId, readOnly = false, remaining = 30) => {
    window.clearTimeout(admetRefreshTimerRef.current);
    const token = getAuthToken();
    if (!token) return;
    admetControllerRef.current?.abort();
    const controller = new AbortController();
    admetControllerRef.current = controller;
    const deadline = window.setTimeout(() => {
      controller.abort();
      if (admetControllerRef.current === controller && getAuthToken() === token) {
        setAdmetData({ error: "Request timed out. Check again for saved results." });
        setAdmetLoading(false);
      }
    }, CONTROL_PANEL_FETCH_TIMEOUT_MS);
    try {
      if (!readOnly) {
        setAdmetData(null);
        setCompoundIndex(0);
      }
      if (remaining === 30) setAdmetLoading(true);
      setShowAdmetPopup(true);
      setCurrentSimulationId(simulationId);
      const response = await fetch(API_CONFIG.buildApiUrl(`/simulation/${encodeURIComponent(simulationId)}/admet${readOnly ? "?readOnly=1" : ""}`), {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
        }
      });

      if (!response.ok) {
        throw new Error(await responseErrorText(response));
      }
      
      const data = await response.json();
      if (controller.signal.aborted || getAuthToken() !== token) return;
      setAdmetData(data);
      setShowAdmetPopup(true);
      
      if (data.admet) {
        // Update just this History row instead of downloading the last 500 runs again.
        setUserSimulationLogs((logs) => logs.map((log) => (log.simulationKey || log.id) === simulationId
          ? { ...log, admet: data.admet } : log));
      } else if (remaining > 0 && ['queued', 'running'].includes(data.processing?.status)) {
        admetRefreshTimerRef.current = window.setTimeout(() => {
          if (getAuthToken() === token) fetchAdmetData(simulationId, true, remaining - 1);
        }, 10000);
      }
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError' || getAuthToken() !== token) return;
      console.error('Error fetching ADMET data:', err);
      setAdmetData({ error: err.message });
      setShowAdmetPopup(true);
    } finally {
      window.clearTimeout(deadline);
      if (admetControllerRef.current === controller) {
        admetControllerRef.current = null;
        if (getAuthToken() === token) setAdmetLoading(false);
      }
    }
  };

  // Handle navigation to molstar3d with simulation data
  const handleViewInMolstar = (log) => {
    const pdbId = log.pdbid || log.pdbId;
    const simulationKey = log.simulationKey || log.id;
    
    if (pdbId) {
      // Navigate to molstar3d with query parameters for the PDB and SDF data
      const queryParams = new URLSearchParams({
        pdb: pdbId,
        simulation: simulationKey || '',
        // Add any additional parameters that molstar3d might need
        ...(log.sdfData && { sdf: log.sdfData }),
        ...(log.resultsPath && { results: log.resultsPath }),
      });
      
      navigate(`/dashboard/molstar3d?${queryParams.toString()}`);
    } else {
      // Fallback: navigate without specific data
      navigate('/dashboard/molstar3d');
    }
  };

  return (
    <div className="mt-6">
      <nav aria-label="History sections" className="mb-4 flex flex-wrap gap-2">
        {Object.entries(HISTORY_SECTIONS).map(([kind, { label }]) => (
          <button
            key={kind}
            type="button"
            onClick={() => jumpToSection(kind, "smooth")}
            className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {label}
          </button>
        ))}
      </nav>
      <React.Suspense fallback={<p role="status" className="mb-8 text-sm text-slate-600 dark:text-slate-300">Loading projects and saved sets…</p>}>
        <WorkspacePanel
          focusTarget={workspaceFocusTarget}
          onRestore={(query) => {
            queueSavedSearchRestore(query);
            navigate("/dashboard/simulation");
          }}
          onReopen={(set) => {
            queueSetReopen(set);
            navigate("/dashboard/simulation");
          }}
        />
      </React.Suspense>
      <SearchHistory
        variant="page"
        onRestore={(entry) => {
          queueSavedSearchRestore(entry);
          navigate("/dashboard/simulation");
        }}
      />
      <LinkFragmentHistory />

        <div id="past-simulations" className="scroll-mt-24 space-y-8">
          {/* User Simulation Logs Table */}
          <div className="relative flex flex-col bg-clip-border rounded-xl text-gray-700 border border-blue-gray-100 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:shadow-black/20">
            <div className="relative bg-clip-border rounded-xl bg-transparent text-gray-700 shadow-none m-0 flex flex-wrap items-center justify-between gap-2 p-[1rem] sm:p-6">
              <div>
                <h6 id="past-simulations-heading" tabIndex={-1} className="block antialiased tracking-normal font-sans text-base font-semibold leading-relaxed text-blue-gray-900 mb-1 focus:outline-none dark:text-slate-50">
                  Past simulations
                </h6>
                <p className="antialiased font-sans text-sm leading-normal flex items-center gap-1 font-normal text-blue-gray-600 dark:text-slate-400">
                  <ClockIcon strokeWidth={3} className="h-4 w-4 text-blue-gray-200 dark:text-slate-600" />
                  <span role="status">
                    {logsLoading ? "Loading…" : logsError && !userSimulationLogs.length ? "History unavailable" :
                      `Showing ${visibleLogs.length} of ${matches.length} ${query ? "matches" : "recent simulations"}`}
                  </span>
                </p>
                <p className={`${TEXT_SMALL} mt-1 text-blue-gray-500 dark:text-slate-400`}>
                  <button
                    type="button"
                    onClick={() => navigate('/dashboard/simulation')}
                    className="text-blue-700 underline transition-colors hover:text-blue-800 hover:no-underline dark:text-brand-300 dark:hover:text-brand-200"
                  >
                    Run a new simulation
                  </button>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={matches.length === 0}
                  onClick={exportSimulationLogs}
                  className={`${BUTTON_BASE} ${BUTTON_OUTLINED_GRAY} text-xs py-2 px-4 flex items-center gap-2 dark:border-slate-600 dark:text-slate-200`}
                >
                  <ArrowDownTrayIcon className="h-4 w-4" />
                  {query ? "Export matches" : "Export all"}
                </button>
                <HistoryMenu onRefresh={() => {
                  fetchUserSimulationLogs();
                  window.dispatchEvent(new Event(HISTORY_REFRESH_EVENT));
                }} />
              </div>
            </div>
            {userSimulationLogs.length > 0 && (
              <label className="mx-4 mb-3 flex flex-col gap-1 text-sm font-medium text-blue-gray-800 dark:text-slate-100">
                Filter recent simulations
                <input
                  id="history-sim-filter"
                  type="search"
                  placeholder="Simulation ID, PDB ID, status or SMILES"
                  className="w-full rounded-lg border border-slate-300 bg-transparent px-2 py-2 text-sm dark:border-slate-600"
                  value={filter}
                  onChange={(event) => {
                    setFilter(event.target.value);
                    setVisibleCount(HISTORY_BATCH);
                  }}
                />
              </label>
            )}
            {logsError ? (
              <div className="px-4 pb-4">
              <Notice tone="red">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <p className={`${TEXT_SMALL} text-inherit`}>
                    Could not load simulation history: {logsError}
                  </p>
                  <button
                    type="button"
                    className="w-fit shrink-0 text-sm font-semibold underline"
                    onClick={() => fetchUserSimulationLogs()}
                  >
                    Retry
                  </button>
                </div>
              </Notice>
              </div>
            ) : !visibleLogs.length && (
              <p className="px-4 pb-8 pt-2 text-center text-sm text-slate-700 dark:text-slate-200">
                {logsLoading ? "Loading simulation logs..."
                  : query ? "No recent simulations match this filter."
                    : "No simulation runs yet — run one from Home to see its history here."}
              </p>
            )}
            {visibleLogs.length > 0 && (
            <div
              ref={tableFrameRef}
              className="overflow-x-auto px-0 pt-0 pb-2"
              onScroll={(event) => { if (leftHistoryView) leftHistoryView.tableTop = event.currentTarget.scrollTop; }}
              style={{ maxHeight: "70vh", overflowY: "auto" }}>
              <table className="w-full min-w-[640px] table-auto" id="results">
                <thead className="sticky top-0 z-10 bg-white shadow-sm dark:bg-slate-900 dark:shadow-black/20">
                  <tr>
                    {["Simulation ID", "PDB ID", "SMILES", "Timestamp", "Status", "Result", "Price", "ADMET"].map((el, index) => (
                      <th 
                        key={el} 
                        className="border-b border-blue-gray-50 bg-white px-5 py-3 text-left dark:border-slate-800 dark:bg-slate-900"
                        style={index === 1 ? { width: '60px', minWidth: '60px', maxWidth: '60px', padding: '12px 4px' } : {}}
                        title={el === "ADMET" ? "ADMET-AI is a simple, fast, and accurate web interface for predicting the Absorption, Distribution, Metabolism, Excretion, and Toxicity (ADMET) properties of molecules using machine learning models" : ""}
                      >
                        <p className="block antialiased font-sans text-[12px] font-medium uppercase text-blue-gray-600 dark:text-slate-300">
                          {el}
                        </p>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleLogs.map((log, key) => {
                      const className = `py-3 px-5 ${key === visibleLogs.length - 1 ? "" : "border-b border-blue-gray-50"}`;
                      const molecules = historyMolecules(log.smiles || log.SMILES);
                      const status = log.status || 'completed';
                      
                      return (
                        <tr key={log.simulationKey || log.id || key} className="transition-colors hover:bg-blue-gray-50 dark:hover:bg-slate-800/60">
                          <td className={className}>
                            <p className="block antialiased text-sm font-light text-blue-gray-900 font-mono dark:text-slate-100">
                              {log.simulationKey?.substring(0, 12) || log.id || 'N/A'}
                            </p>
                          </td>
                          <td 
                            className={className} 
                            style={{ width: '60px', minWidth: '60px', maxWidth: '60px', padding: '12px 4px' }}
                          >
                            <p className="block antialiased font-mono text-xs font-medium text-blue-gray-600 dark:text-slate-300" style={{ fontSize: '12px', lineHeight: '1.3' }}>
                              {(log.pdbid || log.pdbId || 'N/A').toString().substring(0, 10)}
                            </p>
                          </td>
                          <td className={className}>
                            {molecules.length ? (
                              <>
                                <p className="max-w-[15ch] truncate font-mono text-xs" title={molecules.join(", ")}>{molecules.join(", ")}</p>
                                <div className="flex gap-3 text-xs text-blue-700 dark:text-blue-200">
                                  <CopySmiles key={molecules.join(",")} text={molecules.join("\n")} />
                                  <button type="button" onClick={(event) => showMolecules(molecules, event)}>Preview</button>
                                </div>
                              </>
                            ) : "—"}
                          </td>
                          <td className={className}>
                            <p className="block antialiased font-sans text-sm font-medium text-blue-gray-600 dark:text-slate-300">
                              {formatDate(log.timestamp || log.createdAt)}
                            </p>
                          </td>
                          <td className={className}>
                            <div className={`relative grid items-center font-sans uppercase whitespace-nowrap select-none bg-gradient-to-tr ${STATUS_CHIP_GRADIENTS[getStatusColor({ status })]} text-white rounded-lg py-0.5 px-2 text-[12px] font-medium w-fit`}>
                              <span>{status.charAt(0).toUpperCase() + status.slice(1)}</span>
                            </div>
                          </td>
                          <td className={className}>
                            <button
                              type="button"
                              onClick={() => handleViewInMolstar(log)}
                              disabled={!log.simulationKey && !log.id}
                              className={`${BUTTON_BASE} ${BUTTON_FILLED_BLUE} px-3 py-1 text-sm`}
                            >
                              Open
                            </button>
                          </td>
                          <td className={className}>
                            {molecules.length > 0 && (
                              <button type="button"
                                onClick={(event) => molecules.length === 1 ? findMolecule(molecules[0]) : showMolecules(molecules, event)}
                                title="Fill a Stock similarity search on Home. Choose Exact there when available."
                                className={`${BUTTON_BASE} ${BUTTON_OUTLINED_BLUE} px-2 py-1 text-sm dark:border-blue-400 dark:text-blue-200`}
                              >
                                Find &amp; price
                              </button>
                            )}
                          </td>
                          <td className={className}>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const simulationId = log.simulationKey || log.id;
                                if (simulationId) {
                                  admetTriggerRef.current = e.currentTarget;
                                  fetchAdmetData(simulationId);
                                }
                              }}
                              disabled={admetLoading || !log.simulationKey && !log.id}
                              className={`${BUTTON_BASE} ${BUTTON_OUTLINED_BLUE} flex items-center gap-1 px-2 py-1 text-sm dark:border-blue-400 dark:text-blue-200`}
                              title={hasAdmetData(log) ? "ADMET data available" : "Click to calculate ADMET"}
                            >
                              {admetLoading && (currentSimulationId === (log.simulationKey || log.id)) ? (
                                'Loading...'
                              ) : (
                                <>
                                  {hasAdmetData(log) ? (
                                    <CheckIcon className="h-3 w-3 text-green-600" />
                                  ) : (
                                    <span className="text-red-700 font-bold text-xs dark:text-red-300">O</span>
                                  )}
                                  ADMET
                                </>
                              )}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
            )}
            {visibleLogs.length < matches.length && (
              <div className="flex justify-center gap-4 py-3 text-sm font-semibold text-brand-700 dark:text-brand-200">
                <button type="button" onClick={() => setVisibleCount((count) => count + HISTORY_BATCH)}>
                  Show more
                </button>
                <button type="button" onClick={() => setVisibleCount(matches.length)}>
                  Show all ({matches.length})
                </button>
              </div>
            )}
          </div>
        </div>

      <dialog ref={dialog} aria-labelledby="history-molecules"
        className="m-auto max-h-[80vh] w-[min(32rem,92vw)] overflow-auto rounded-xl bg-white p-5 text-slate-900 backdrop:bg-black/50 dark:bg-slate-900 dark:text-white"
        onClose={() => {
          setChoices([]);
          setPreview(null);
          trigger.current?.focus();
        }}>
        <div className="flex items-center justify-between">
          <h2 id="history-molecules" className="font-semibold">Run molecules</h2>
          <button type="button" onClick={() => dialog.current.close()}>Close</button>
        </div>
        <p className="my-3 text-sm">Search fills in Stock similarity on Home. Choose Exact if available to check identity, then press Search.</p>
        <ol className="divide-y">
          {choices.map((smiles, index) => (
            <li key={index} className="space-y-2 py-3">
              <code className="break-all">{smiles}</code>
              <div className="flex gap-4 text-sm text-blue-700 dark:text-blue-200">
                <CopySmiles text={smiles} />
                <button type="button" onClick={() => setPreview(index)}>Preview</button>
                <button type="button" onClick={() => findMolecule(smiles)}>Search</button>
              </div>
              {preview === index && <CompoundStructure smiles={smiles} code={smiles} />}
            </li>
          ))}
        </ol>
      </dialog>

      {showAdmetPopup && (
        <AdmetDialog onClose={closeAdmet} returnFocusTo={admetTriggerRef}>
          <div className="mb-4">
            <p className={TEXT_SMALL_MONO}>
              Simulation ID: {currentSimulationId}
            </p>
            {Array.isArray(compounds) && compounds.length > 1 && (
              <label className="my-2 block text-sm">
                Compound
                <select className="ml-2 max-w-full rounded border bg-white p-2 dark:bg-slate-800"
                  value={compoundIndex} onChange={(event) => setCompoundIndex(Number(event.target.value))}>
                  {compounds.map((entry, index) => (
                    <option key={index} value={index}>{index + 1} of {compounds.length} · {entry.smiles}</option>
                  ))}
                </select>
              </label>
            )}
            {admetData?.simulationKey && admetData.simulationKey !== currentSimulationId && (
              <p className={TEXT_SMALL_MONO}>
                Simulation Key: {admetData.simulationKey}
              </p>
            )}
            {admetData?.smiles && (
              <p className={TEXT_SMALL_MONO}>
                SMILES: {Array.isArray(admetData.smiles) ? admetData.smiles.join(', ') : admetData.smiles}
              </p>
            )}
          </div>

          {admetLoading ? (
            <div role="status" className="flex items-center justify-center py-8">
              <LoadingSpinner />
              <p className="block antialiased font-sans text-base font-light leading-relaxed text-inherit ml-2">Loading ADMET data...</p>
            </div>
          ) : admetData?.error ? (
            <Notice tone="red">
              Error: {admetData.error}
            </Notice>
          ) : admetData?.admet ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Molecular Properties */}
              <AdmetCard title="Molecular Properties">
                <div className="space-y-2">
                  <AdmetRow label="Molecular Weight:" value={admetData.admet.molecular_weight ?? 'N/A'} />
                  <AdmetRow label="LogP:" value={admetData.admet.logP ?? 'N/A'} />
                  <AdmetRow label="TPSA:" value={admetData.admet.tpsa ?? 'N/A'} />
                  <AdmetRow label="H-Bond Acceptors:" value={admetData.admet.hydrogen_bond_acceptors ?? 'N/A'} />
                  <AdmetRow label="H-Bond Donors:" value={admetData.admet.hydrogen_bond_donors ?? 'N/A'} />
                  <AdmetRow label="Lipinski:" value={admetData.admet.Lipinski ?? 'N/A'} />
                  <AdmetRow label="QED:" value={score(admetData.admet.QED)} />
                  <AdmetRow label="Stereo Centers:" value={admetData.admet.stereo_centers ?? 'N/A'} />
                </div>
              </AdmetCard>

              {/* Toxicity Predictions */}
              <AdmetCard title="Toxicity Predictions">
                <div className="space-y-2">
                  <AdmetRow label="AMES:" value={score(admetData.admet.AMES)} />
                  <AdmetRow label="Carcinogens:" value={score(admetData.admet.Carcinogens_Lagunin)} />
                  <AdmetRow label="Clinical Toxicity:" value={score(admetData.admet.ClinTox)} />
                  <AdmetRow label="DILI:" value={score(admetData.admet.DILI)} />
                  <AdmetRow label="Skin Reaction:" value={score(admetData.admet.Skin_Reaction)} />
                  <AdmetRow label="hERG:" value={score(admetData.admet.hERG)} />
                </div>
              </AdmetCard>

              {/* Pharmacokinetics */}
              <AdmetCard title="Pharmacokinetics">
                <div className="space-y-2">
                  <AdmetRow label="BBB Martins:" value={score(admetData.admet.BBB_Martins)} />
                  <AdmetRow label="Bioavailability:" value={score(admetData.admet.Bioavailability_Ma)} />
                  <AdmetRow label="HIA Hou:" value={score(admetData.admet.HIA_Hou)} />
                  <AdmetRow label="PAMPA NCATS:" value={score(admetData.admet.PAMPA_NCATS)} />
                  <AdmetRow label="Pgp Broccatelli:" value={score(admetData.admet.Pgp_Broccatelli)} />
                  <AdmetRow label="Caco2 Wang:" value={score(admetData.admet.Caco2_Wang)} />
                </div>
              </AdmetCard>

              {/* CYP Enzyme Interactions */}
              <AdmetCard title="CYP Enzyme Interactions">
                <div className="space-y-2">
                  <AdmetRow label="CYP1A2 Veith:" value={score(admetData.admet.CYP1A2_Veith)} />
                  <AdmetRow label="CYP2C19 Veith:" value={score(admetData.admet.CYP2C19_Veith)} />
                  <AdmetRow label="CYP2C9 Substrate:" value={score(admetData.admet.CYP2C9_Substrate_CarbonMangels)} />
                  <AdmetRow label="CYP2C9 Veith:" value={score(admetData.admet.CYP2C9_Veith)} />
                  <AdmetRow label="CYP2D6 Substrate:" value={score(admetData.admet.CYP2D6_Substrate_CarbonMangels)} />
                  <AdmetRow label="CYP2D6 Veith:" value={score(admetData.admet.CYP2D6_Veith)} />
                  <AdmetRow label="CYP3A4 Substrate:" value={score(admetData.admet.CYP3A4_Substrate_CarbonMangels)} />
                  <AdmetRow label="CYP3A4 Veith:" value={score(admetData.admet.CYP3A4_Veith)} />
                </div>
              </AdmetCard>

              {/* Additional Properties */}
              <AdmetCard title="Additional Properties" className="lg:col-span-2">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <AdmetRow label="LD50 Zhu:" value={score(admetData.admet.LD50_Zhu)} />
                    <AdmetRow label="Lipophilicity:" value={score(admetData.admet.Lipophilicity_AstraZeneca)} />
                    <AdmetRow label="Solubility:" value={score(admetData.admet.Solubility_AqSolDB)} />
                    <AdmetRow label="VDss Lombardo:" value={score(admetData.admet.VDss_Lombardo)} />
                  </div>
                  <div className="space-y-2">
                    <AdmetRow label="Clearance Hepatocyte:" value={score(admetData.admet.Clearance_Hepatocyte_AZ)} />
                    <AdmetRow label="Clearance Microsome:" value={score(admetData.admet.Clearance_Microsome_AZ)} />
                    <AdmetRow label="Half Life Obach:" value={score(admetData.admet.Half_Life_Obach)} />
                    <AdmetRow label="PPBR AZ:" value={score(admetData.admet.PPBR_AZ)} />
                  </div>
                </div>
              </AdmetCard>
            </div>
          ) : (
            <Notice tone={admetData?.processing?.status === "error" ? "red" : "blue"}>
              <span role="status">{admetData?.processing?.message || "No saved result yet."}</span>
            </Notice>
          )}
          {!admetLoading && !admetData?.admet && (
            <button type="button" className="mt-4 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              onClick={() => fetchAdmetData(currentSimulationId, true)}>
              Check for saved results
            </button>
          )}
        </AdmetDialog>
      )}
    </div>
  );
}

export default ControlPanel;
