import { downloadText, pubmedRis } from "../../utils/scientificDownloads";
import React from "react";
import { FIELD_INPUT, FIELD_LABEL, Spinner } from "@/components/plainControls";
import { MagnifyingGlassIcon, ArrowTopRightOnSquareIcon } from "@heroicons/react/24/solid";
import { API_CONFIG, getAuthToken } from "@/utils/constants";

/**
 * PubMed literature search.
 *
 * Reads the same bearer token every other authed call uses. A same-origin 401 clears the
 * session, so the token has to be attached here rather than left to the browser.
 */
const authedFetch = (url, signal) => {
  const token = getAuthToken();
  return fetch(url, {
    signal,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
};

function literatureErrorMessage(status, data) {
  if (typeof data?.error === "string" && data.error.trim()) return data.error.trim();
  if (status === 429) return "Too many literature searches. Wait a minute and try again.";
  if (status === 502 || status === 503) {
    return "PubMed is not answering right now. Try again shortly.";
  }
  if (status === 400) return "Enter a shorter or clearer search term.";
  if (status === 403) return "You do not have access to literature search right now.";
  return `Search failed (HTTP ${status})`;
}

// Plain elements with the utility classes Material Tailwind would render, so this
// page does not load that library.
const CARD =
  "relative flex flex-col bg-clip-border rounded-xl text-gray-700 border border-blue-gray-100 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100";
const CARD_HEADER = "relative bg-clip-border mt-4 mx-4 overflow-hidden text-gray-700 rounded-none bg-white dark:bg-slate-900";
const TEXT_SMALL = "block antialiased font-sans text-sm font-light leading-normal text-gray-700 dark:text-slate-400";
const CHIP =
  "relative grid items-center font-sans font-bold uppercase whitespace-nowrap select-none bg-gray-900/10 text-gray-900 py-1 px-2 text-xs rounded-md cb-activity-chip";
const NOTICE_TONES = { blue: "bg-blue-500", red: "bg-red-500" };

function Notice({ tone, role = "alert", children }) {
  return (
    <div role={role} className={`relative flex w-full text-base px-4 py-4 rounded-lg text-white mt-4 ${NOTICE_TONES[tone]}`}>
      <div className="mr-12">{children}</div>
    </div>
  );
}

// Starting points rather than decoration: a chemist arriving here with nothing typed
// still gets to see what the page does in one click.
const EXAMPLE_QUERIES = [
  "glioblastoma temozolomide resistance",
  "EGFR inhibitor drug design",
  "molecular docking AutoDock validation",
];

export function Literature() {
  const [query, setQuery] = React.useState("");
  const [articles, setArticles] = React.useState([]);
  const [total, setTotal] = React.useState(0);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  // idle | ok | empty | error so an empty result reads as "nothing matched" rather than as a
  // silent failure — the mistake the Tanimoto page used to make.
  const [status, setStatus] = React.useState("idle");
  const [searchedFor, setSearchedFor] = React.useState("");
  const searchControllerRef = React.useRef(null);
  const searchSeqRef = React.useRef(0);

  React.useEffect(() => () => {
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
  }, []);

  const runSearch = async (term) => {
    const trimmed = (term ?? query).trim();
    if (!trimmed) {
      setError("Enter something to search for");
      setStatus("error");
      return;
    }
    searchControllerRef.current?.abort();
    const controller = new AbortController();
    searchControllerRef.current = controller;
    const seq = ++searchSeqRef.current;
    setLoading(true);
    setError("");
    setArticles([]);
    setTotal(0);
    setStatus("idle");
    setSearchedFor(trimmed);
    try {
      const response = await authedFetch(
        API_CONFIG.buildApiUrl(`/pubmed/search?q=${encodeURIComponent(trimmed)}&retmax=20`),
        controller.signal
      );
      const data = await response.json().catch(() => null);
      if (seq !== searchSeqRef.current) return;
      if (!response.ok) {
        throw Object.assign(new Error(literatureErrorMessage(response.status, data)), {
          status: response.status,
        });
      }
      const nextArticles = Array.isArray(data?.articles) ? data.articles : [];
      setArticles(nextArticles);
      setTotal(typeof data?.total === "number" ? data.total : nextArticles.length);
      setStatus(nextArticles.length > 0 ? "ok" : "empty");
    } catch (err) {
      if (err.name === "AbortError") return;
      if (seq !== searchSeqRef.current) return;
      setError(err.message || "Search failed");
      setArticles([]);
      setTotal(0);
      setStatus("error");
    } finally {
      if (searchControllerRef.current === controller) {
        searchControllerRef.current = null;
      }
      if (seq === searchSeqRef.current) {
        setLoading(false);
      }
    }
  };

  return (
    <div className="mt-12 mb-8 flex flex-col gap-6">
      <div className={CARD}>
        <div className={`${CARD_HEADER} pb-2`}>
          <h5 className="block antialiased tracking-normal font-sans text-xl font-semibold leading-snug text-blue-gray-900 dark:text-slate-100">
            Literature Search
          </h5>
          <p className={`mt-1 ${TEXT_SMALL}`}>
            Search PubMed for published work on a target, compound or disease. Free and
            unmetered — no simulation credits are used.
          </p>
        </div>
        {/* pt-4: the floating label sits above the field edge; pt-0 let it
            collide with the description. items-end keeps Search level with the input. */}
        <div className="p-6 pt-4 bg-white dark:bg-slate-900">
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              runSearch();
            }}
          >
            <div className="flex-1 literature-search-input">
              <div className="relative w-full min-w-[200px] h-10">
                <input
                  id="literature-query"
                  placeholder=" "
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  disabled={loading}
                  className={FIELD_INPUT}
                />
                <label htmlFor="literature-query" className={FIELD_LABEL}>Target, compound or disease </label>
              </div>
            </div>
            <button
              type="submit"
              className="align-middle select-none font-sans font-bold text-center uppercase transition-all disabled:opacity-50 disabled:shadow-none disabled:pointer-events-none rounded-lg text-xs py-3 px-6 bg-gray-900 text-white shadow-md shadow-gray-900/10 hover:shadow-lg hover:shadow-gray-900/20 focus:opacity-[0.85] focus:shadow-none active:opacity-[0.85] active:shadow-none flex h-10 shrink-0 items-center justify-center gap-2 sm:mb-px"
              disabled={loading}
              aria-busy={loading}
            >
              {loading ? <Spinner /> : <MagnifyingGlassIcon className="h-4 w-4" />}
              Search
            </button>
          </form>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <p className={TEXT_SMALL}>
              Try:
            </p>
            {EXAMPLE_QUERIES.map((example) => (
              <button
                key={example}
                type="button"
                disabled={loading}
                className="rounded-full border border-blue-gray-100 px-3 py-1 text-xs text-blue-gray-700 hover:border-brand-400 hover:text-brand-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
                onClick={() => {
                  setQuery(example);
                  runSearch(example);
                }}
              >
                {example}
              </button>
            ))}
          </div>

          <div className="sr-only" role="status" aria-live="polite">
            {loading ? `Searching PubMed for ${searchedFor}` : ""}
            {!loading && status === "empty" ? `No articles matched ${searchedFor}` : ""}
            {!loading && status === "error" && error ? error : ""}
            {!loading && status === "ok" ? `${articles.length} articles shown` : ""}
          </div>

          {loading && (
            <Notice tone="blue" role="status">
              Searching PubMed for “{searchedFor}”…
            </Notice>
          )}

          {error && (
            <Notice tone="red">
              {error}
            </Notice>
          )}

          {status === "empty" && !loading && (
            <Notice tone="blue">
              No PubMed articles matched “{searchedFor}”. Try broader or fewer terms.
            </Notice>
          )}
        </div>
      </div>

      {status === "ok" && !loading && (
        <div className={CARD}>
          <div className={CARD_HEADER}>
            <div className="flex flex-wrap items-center gap-3">
              <h6 className="block antialiased tracking-normal font-sans text-base font-semibold leading-relaxed text-blue-gray-900 dark:text-slate-100">
                Results
              </h6>
              <div className={CHIP}><span>{`${articles.length} shown of ${total.toLocaleString()}`}</span></div>
              <button type="button" className="text-sm font-medium text-blue-700 dark:text-blue-300"
                onClick={() => downloadText("pubmed.ris", pubmedRis(articles), "application/x-research-info-systems")}>
                Export shown citations (.ris)
              </button>
            </div>
          </div>
          <div className="p-6 pt-0 flex flex-col gap-4">
            {articles.map((article) => (
              <div
                key={article.pmid}
                className="rounded-md border border-blue-gray-100 p-4 dark:border-slate-800"
              >
                <a
                  href={article.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-start gap-2 font-medium text-blue-gray-800 hover:text-brand-700 dark:text-slate-100"
                >
                  {article.title}
                  <ArrowTopRightOnSquareIcon className="mt-1 h-4 w-4 shrink-0 opacity-60" />
                </a>
                {article.authors?.length > 0 && (
                  <p className={`mt-1 ${TEXT_SMALL}`}>
                    {article.authors.slice(0, 6).join(", ")}
                    {article.authors.length > 6 ? ", et al." : ""}
                  </p>
                )}
                <p className={`mt-1 ${TEXT_SMALL}`}>
                  {[article.journal, article.pubdate].filter(Boolean).join(" · ")}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <div className={CHIP}><span>{`PMID ${article.pmid}`}</span></div>
                  {article.doi && (
                    <a
                      href={`https://doi.org/${article.doi}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-blue-gray-600 underline hover:text-brand-700 dark:text-slate-400"
                    >
                      doi:{article.doi}
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

Literature.displayName = "/src/pages/dashboard/literature.jsx";

export default Literature;
