import { useEffect, useRef, useState } from "react";
import {
  AdjustmentsHorizontalIcon,
  BeakerIcon,
  MagnifyingGlassIcon,
  SparklesIcon,
} from "@heroicons/react/24/outline";
// getAuthToken reads access_token first and falls back to auth_token. Reading
// auth_token directly worked only because sign-in happens to write both keys —
// and a miss here does not fail softly: /tanimoto/* is authenticated, so a
// request with no bearer token gets a same-origin 401, which the global
// interceptor treats as a dead session and signs the user out.
import { API_CONFIG, getAuthToken } from "@/utils/constants";

import { FIELD_INPUT, FIELD_LABEL, Spinner } from "../../components/plainControls";
import { downloadText, similarityCsv } from "../../utils/scientificDownloads";

// Plain elements with the utility classes Material Tailwind would render, so this
// page does not load that library.
const TEXT_SMALL = "block antialiased font-sans text-sm leading-normal";
const NOTICE = "relative flex w-full text-base px-4 py-4 rounded-lg";

export function DeepSimilarity() {
  const [searchType, setSearchType] = useState("exact");
  const [searchQuery, setSearchQuery] = useState("");
  const [threshold, setThreshold] = useState(0.5);
  const [fingerprintType, setFingerprintType] = useState("morgan");
  const [similarityMetric, setSimilarityMetric] = useState("tanimoto");
  const [datasets, setDatasets] = useState([]);
  const [datasetId, setDatasetId] = useState("");
  const [datasetsLoading, setDatasetsLoading] = useState(true);
  const [datasetsError, setDatasetsError] = useState("");
  const [datasetAttempt, setDatasetAttempt] = useState(0);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // idle | ok | empty | error
  const [searchStatus, setSearchStatus] = useState("idle");
  const [submitted, setSubmitted] = useState({});
  const queryForm = useRef(null);
  const searchControllerRef = useRef(null);

  useEffect(() => () => searchControllerRef.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    setDatasetsLoading(true);
    setDatasetsError("");
    const token = getAuthToken();
    fetch(API_CONFIG.buildUrl("/tanimoto/v1/datasets"), {
      signal: controller.signal,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok || !Array.isArray(data?.datasets)) {
        throw new Error("Could not load datasets. You can still search all datasets.");
      }
      if (!controller.signal.aborted) setDatasets(data.datasets);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setDatasetsError("Could not load datasets. You can still search all datasets.");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setDatasetsLoading(false);
    });
    return () => controller.abort();
  }, [datasetAttempt]);

  const handleSearch = async () => {
    const query = searchQuery.trim();
    if (!query) return;

    searchControllerRef.current?.abort();
    const controller = new AbortController();
    searchControllerRef.current = controller;

    setLoading(true);
    setError("");
    setResults([]);
    setSearchStatus("idle");
    setSubmitted({
      query, mode: searchType, datasetId,
      ...(searchType === "similarity" && { fingerprint: fingerprintType, metric: similarityMetric, threshold }),
    });

    try {
      let url = "";
      const token = getAuthToken();
      const smiles = encodeURIComponent(query);

      if (searchType === "exact") {
        url = API_CONFIG.buildUrl(`/tanimoto/v1/search/exact?smiles=${smiles}`);
      } else if (searchType === "similarity") {
        url = API_CONFIG.buildUrl(`/tanimoto/v1/search/similarity?smiles=${smiles}&threshold=${threshold}&fingerprint_type=${fingerprintType}&similarity_metric=${similarityMetric}`);
      } else if (searchType === "substructure") {
        url = API_CONFIG.buildUrl(`/tanimoto/v1/search/substructure?smiles=${smiles}`);
      }

      if (datasetId) url += `&dataset_id=${encodeURIComponent(datasetId)}`;

      const res = await fetch(url, {
        method: "GET",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `Search failed (HTTP ${res.status})`);
      }

      if (controller.signal.aborted) return;
      const rows = data?.results || [];
      setResults(rows);
      setSearchStatus(rows.length > 0 ? "ok" : "empty");
    } catch (err) {
      if (controller.signal.aborted || err.name === "AbortError") return;
      setError(err.message);
      setSearchStatus("error");
    } finally {
      if (searchControllerRef.current === controller) {
        searchControllerRef.current = null;
        setLoading(false);
      }
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] py-2">
      <div className="relative flex flex-col bg-clip-border text-gray-700 w-full overflow-hidden rounded-2xl border border-blue-gray-100 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="relative bg-clip-border overflow-hidden text-gray-700 rounded-none border-b border-blue-gray-100 bg-white px-6 py-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start gap-4">
            <div className="mt-0.5 rounded-xl bg-brand-100 p-2.5 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
              <BeakerIcon className="h-6 w-6" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h5 className="block antialiased tracking-normal font-sans text-xl font-semibold text-blue-gray-900 dark:text-slate-100">
                Deep Similarity Search
              </h5>
              <p className="block antialiased font-sans text-sm font-normal leading-relaxed text-gray-700 mt-1 max-w-3xl dark:text-slate-400">
                Search the molecular corpus by exact match, structural similarity, or substructure.
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-5 p-5 sm:p-6">
          <div className="space-y-2">
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-blue-gray-700 dark:text-slate-300">Dataset</span>
              <select
                aria-label="Dataset"
                value={datasetId}
                disabled={datasetsLoading}
                onChange={(event) => {
                  searchControllerRef.current?.abort();
                  searchControllerRef.current = null;
                  setLoading(false);
                  setDatasetId(event.target.value);
                  setResults([]);
                  setError("");
                  setSearchStatus("idle");
                }}
                className="min-h-11 w-full rounded-lg border border-blue-gray-200 bg-white px-3 text-sm text-blue-gray-800 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="">All datasets</option>
                {datasets.map((dataset) => (
                  <option key={dataset.id} value={String(dataset.id)}>
                    {dataset.name}{Number.isFinite(dataset.row_count) ? ` (${dataset.row_count.toLocaleString()} compounds)` : ""}
                  </option>
                ))}
              </select>
            </label>
            {datasetsLoading && <p role="status" className="text-sm text-blue-gray-500">Loading datasets…</p>}
            {datasetsError && (
              <div role="alert" className="text-sm text-red-600 dark:text-red-400">
                {datasetsError}{" "}
                <button type="button" className="underline" onClick={() => setDatasetAttempt((attempt) => attempt + 1)}>Retry</button>
              </div>
            )}
            {!datasetsLoading && !datasetsError && datasets.length === 0 && (
              <p className="text-sm text-blue-gray-500">No datasets are available yet.</p>
            )}
          </div>
          <form ref={queryForm}
            className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_10rem_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              handleSearch();
            }}
          >
            <div className="min-w-0">
              <div className="relative w-full min-w-[200px] h-10">
                <input
                  id="similarity-query"
                  placeholder=" "
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  className={`${FIELD_INPUT} !border-blue-gray-200 dark:!border-slate-700`}
                />
                <label htmlFor="similarity-query" className={`${FIELD_LABEL} dark:before:border-slate-700 dark:after:border-slate-700`}>Search query (SMILES) </label>
              </div>
            </div>
            <label className="flex min-h-11 flex-col justify-center rounded-lg border border-blue-gray-200 px-3 dark:border-slate-700">
              <span className="mb-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-blue-gray-500 dark:text-slate-500">
                Search mode
              </span>
              <select
                aria-label="Search mode"
                value={searchType}
                onChange={(event) => setSearchType(event.target.value)}
                className="w-full bg-transparent text-sm font-medium text-blue-gray-800 outline-none dark:text-slate-200"
              >
                <option value="exact">Exact</option>
                <option value="similarity">Similarity</option>
                <option value="substructure">Substructure</option>
              </select>
            </label>
            <button
              type="submit"
              disabled={loading || !searchQuery.trim()}
              className="align-middle select-none font-sans font-bold text-center uppercase transition-all disabled:opacity-50 disabled:shadow-none disabled:pointer-events-none rounded-lg text-xs py-3 shadow-md shadow-gray-900/10 hover:shadow-lg hover:shadow-gray-900/20 focus:opacity-[0.85] focus:shadow-none active:opacity-[0.85] active:shadow-none flex min-h-11 items-center justify-center gap-2 bg-brand-500 px-6 text-white hover:bg-brand-600"
            >
              {loading ? <Spinner /> : <MagnifyingGlassIcon className="h-4 w-4" />}
              {loading ? "Searching" : "Search"}
            </button>
          </form>

          {searchType === "similarity" && (
            <section className="rounded-xl border border-blue-gray-100 bg-blue-gray-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/50" aria-label="Similarity options">
              <div className="mb-3 flex items-center gap-2">
                <AdjustmentsHorizontalIcon className="h-4 w-4 text-blue-gray-500 dark:text-slate-400" aria-hidden="true" />
                <p className={`${TEXT_SMALL} font-semibold text-blue-gray-900 dark:text-slate-200`}>
                  Similarity options
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(12rem,1fr)_minmax(12rem,1fr)_minmax(12rem,1fr)]">
                <label className="block">
                  <div className="mb-1 flex items-center justify-between text-xs font-medium text-blue-gray-600 dark:text-slate-400">
                    <span>Threshold</span>
                    <span className="rounded-md bg-white px-2 py-0.5 font-semibold text-blue-gray-800 dark:bg-slate-800 dark:text-slate-200">{threshold.toFixed(1)}</span>
                  </div>
                  <input
                    aria-label="Similarity threshold"
                    type="range"
                    min="0.1"
                    max="1.0"
                    step="0.1"
                    value={threshold}
                    onChange={(event) => setThreshold(parseFloat(event.target.value))}
                    className="h-2 w-full cursor-pointer accent-brand-500"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-blue-gray-600 dark:text-slate-400">Fingerprint</span>
                  <select
                    value={fingerprintType}
                    onChange={(event) => setFingerprintType(event.target.value)}
                    className="h-10 w-full rounded-lg border border-blue-gray-200 bg-white px-3 text-sm text-blue-gray-800 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="morgan">Morgan (ECFP4)</option>
                    <option value="maccs">MACCS</option>
                    <option value="feat_morgan">Feature Morgan (FCFP4)</option>
                    <option value="atom_pair">Atom Pair</option>
                    <option value="torsion">Topological Torsion</option>
                    <option value="rdkit">RDKit</option>
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-blue-gray-600 dark:text-slate-400">Metric</span>
                  <select
                    value={similarityMetric}
                    onChange={(event) => setSimilarityMetric(event.target.value)}
                    className="h-10 w-full rounded-lg border border-blue-gray-200 bg-white px-3 text-sm text-blue-gray-800 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="tanimoto">Tanimoto</option>
                    <option value="dice">Dice</option>
                  </select>
                </label>
              </div>
            </section>
          )}

          {error && (
            <div role="alert" className={`${NOTICE} bg-red-500 text-white border border-red-200 dark:border-red-900/60`}>
              <div className="mr-12">{error}</div>
            </div>
          )}

          {searchStatus === "idle" && !loading && (
            <div className="rounded-xl border border-dashed border-blue-gray-200 bg-blue-gray-50/40 px-5 py-10 text-center dark:border-slate-700 dark:bg-slate-950/30">
              <SparklesIcon className="mx-auto h-8 w-8 text-blue-gray-400 dark:text-slate-500" aria-hidden="true" />
              <h6 className="block antialiased tracking-normal font-sans text-base font-semibold leading-relaxed text-blue-gray-900 mt-3 dark:text-slate-200">Ready to search</h6>
              <p className={`${TEXT_SMALL} font-light text-gray-700 mt-1 dark:text-slate-400`}>
                Enter a valid SMILES query above to explore the corpus.
              </p>
            </div>
          )}

          {searchStatus === "ok" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-gray-100 pb-3 dark:border-slate-800">
              <p className={`${TEXT_SMALL} font-medium text-blue-gray-900 dark:text-slate-300`}>
                {results.length} result{results.length !== 1 ? "s" : ""}
              </p>
              <p className={`${TEXT_SMALL} font-light text-gray-700 dark:text-slate-500`}>{submitted.mode} · <span className="break-all">{submitted.query}</span></p>
              <button type="button" className="text-sm font-medium text-blue-700 dark:text-blue-300"
                onClick={() => downloadText("similarity-results.csv", similarityCsv(results, submitted), "text/csv")}>
                Download CSV
              </button>
            </div>
          )}

          {searchStatus === "empty" && (
            <div role="alert" className={`${NOTICE} bg-amber-500 text-black border border-amber-200 dark:border-amber-900/60`}>
              <div className="mr-12">
                No matches for <span className="font-mono font-semibold">{submitted.query}</span>. The query parsed successfully, but nothing in the catalogue matched it.
                {submitted.mode === "similarity" && " Try lowering the similarity threshold."}
              </div>
            </div>
          )}

          {results.length > 0 && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {results.map((item, index) => (
                <article key={`${item.molecule_id}-${index}`} className="min-w-0 rounded-xl border border-blue-gray-100 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="flex items-start justify-between gap-3">
                    <p className={`${TEXT_SMALL} truncate font-semibold text-blue-gray-900 dark:text-slate-200`}>
                      {item.molecule_id || "Molecule"}
                    </p>
                    {item.similarity !== undefined && item.similarity !== null && (
                      <span className="shrink-0 rounded-full bg-brand-100 px-2.5 py-1 text-xs font-bold text-brand-800 dark:bg-brand-500/15 dark:text-brand-300">
                        {(item.similarity * 100).toFixed(1)}%
                      </span>
                    )}
                  </div>
                  <code className="mt-3 block max-h-16 overflow-auto break-all rounded-lg bg-blue-gray-50 px-3 py-2 text-xs leading-relaxed text-blue-gray-700 dark:bg-slate-900 dark:text-slate-300">
                    {item.canonical_smiles || "No canonical SMILES returned"}
                  </code>
                  {item.canonical_smiles && (
                    <button type="button" className="mt-2 text-sm font-medium text-blue-700 dark:text-blue-300"
                      onClick={() => {
                        setSearchQuery(item.canonical_smiles);
                        queryForm.current?.querySelector("input")?.focus();
                      }}>
                      Use as query
                    </button>
                  )}
                  {(item.metadata?.compound_id || item.metadata?.molecular_formula || item.metadata?.monoisotopic_mass || item.metadata?.activity_score != null) && (
                    <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-blue-gray-100 pt-3 text-xs dark:border-slate-800">
                      {item.metadata?.compound_id && <div><dt className="text-blue-gray-500 dark:text-slate-500">Compound</dt><dd className="truncate font-medium text-blue-gray-800 dark:text-slate-300">{item.metadata.compound_id}</dd></div>}
                      {item.metadata?.molecular_formula && <div><dt className="text-blue-gray-500 dark:text-slate-500">Formula</dt><dd className="truncate font-medium text-blue-gray-800 dark:text-slate-300">{item.metadata.molecular_formula}</dd></div>}
                      {item.metadata?.monoisotopic_mass && <div><dt className="text-blue-gray-500 dark:text-slate-500">Mass</dt><dd className="truncate font-medium text-blue-gray-800 dark:text-slate-300">{item.metadata.monoisotopic_mass}</dd></div>}
                      {item.metadata?.activity_score != null && <div><dt className="text-blue-gray-500 dark:text-slate-500">Activity</dt><dd className="truncate font-medium text-blue-gray-800 dark:text-slate-300">{item.metadata.activity_score}</dd></div>}
                    </dl>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default DeepSimilarity;
