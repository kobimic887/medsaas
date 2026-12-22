import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDownTrayIcon,
  DocumentTextIcon,
  PrinterIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  buildComparisonViewModel,
  buildMultiCohortHistogram,
  buildScatterDataset,
  resolveChartFieldIds,
} from './resultChartData';
import {
  buildReportModel,
  describeSearchSource,
  renderReportHtml,
  renderReportJson,
  renderReportMarkdown,
} from './resultReport';

function triggerDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function slugifyFilename(title) {
  const clean = String(title || 'pyxis-report')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return `${clean || 'pyxis-report'}-${stamp}`;
}

function printStandaloneHtml(html) {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.title = 'Printable Pyxis Discovery Report';
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.right = '0';
  iframe.style.bottom = '0';

  const cleanup = () => {
    window.setTimeout(() => iframe.remove(), 500);
  };

  iframe.onload = () => {
    try {
      const win = iframe.contentWindow;
      if (!win || typeof win.print !== 'function') throw new Error('Print unavailable');
      win.addEventListener('afterprint', cleanup, { once: true });
      win.focus();
      win.print();
      window.setTimeout(cleanup, 60_000);
    } catch {
      cleanup();
      const blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
      window.open(blobUrl, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);
    }
  };

  iframe.srcdoc = html;
  document.body.appendChild(iframe);
}

export default function ResultReportModal({
  open,
  onClose,
  draft = null,
  onDraftChange = null,
  topMolecules,
  filteredIndices,
  visibleSmartsIndices,
  selectedMolecules,
  moleculeSelectionId,
  descriptorsBySmiles,
  columnLayout,
  tableFamily,
  searchSource,
  searchType,
  macrocycleLabel,
  macrocycleResultMethodLabel,
  snapFpLabel,
  snapMetricLabel,
  ownedSearchSummary,
  smartsSnapshot,
  activeNumericFilters,
  codeFilter, collectionFilter,
  sort,
  currency,
  provenanceExtras,
  comparisonMode,
  onComparisonModeChange,
  comparisonOptions: providedComparisonOptions = null,
  comparisonSummary: providedComparisonSummary = null,
  numericFields = [],
  pinnedBaseline = null,
  histogramFieldId = '',
  scatterXFieldId = '',
  scatterYFieldId = '',
  histogram: providedHistogram = null,
  histogramField: providedHistogramField = null,
  scatter: providedScatter = null,
  scatterXField: providedScatterXField = null,
  scatterYField: providedScatterYField = null,
  onExportFilteredCsv,
  exportingCsv,
  descriptorStatus,
  showMessage,
}) {
  const uid = useId();
  const titleInputRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const defaultTitle = useMemo(() => {
    const sourceText = describeSearchSource(searchSource, macrocycleLabel);
    const date = new Date().toISOString().slice(0, 10);
    return `Pyxis Discovery — ${sourceText} (${date})`;
  }, [searchSource, macrocycleLabel]);

  const [localDraft, setLocalDraft] = useState(() => ({
    title: draft?.title ?? defaultTitle,
    project: draft?.project || '',
    author: draft?.author || '',
    notes: draft?.notes || '',
  }));
  const currentDraft = draft && onDraftChange ? {
    title: draft.title ?? defaultTitle,
    project: draft.project || '',
    author: draft.author || '',
    notes: draft.notes || '',
  } : localDraft;
  const updateDraft = (patch) => {
    const next = { ...currentDraft, ...patch };
    if (onDraftChange) onDraftChange(next);
    else setLocalDraft(next);
  };
  const { title, project, author, notes } = currentDraft;
  const [rowLimit, setRowLimit] = useState(100);
  const [includeProvenance, setIncludeProvenance] = useState(true);
  const [includeStats, setIncludeStats] = useState(true);
  const [includeComparison, setIncludeComparison] = useState(true);
  const [includeCharts, setIncludeCharts] = useState(true);
  const [includeTable, setIncludeTable] = useState(true);

  // Runs once per opening. Every keystroke re-renders the parent with a new onClose;
  // depending on it moved focus to the title in the middle of a note.
  useEffect(() => {
    if (!open) return undefined;
    const priorFocus = document.activeElement;
    titleInputRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (priorFocus && typeof priorFocus.focus === 'function') priorFocus.focus();
    };
  }, [open]);

  const computedComparison = useMemo(() => {
    if (!open || (providedComparisonOptions && providedComparisonSummary)) return null;
    return buildComparisonViewModel({
      topMolecules,
      filteredIndices,
      numericFields,
      descriptorsBySmiles,
      selectedMolecules,
      moleculeSelectionId,
      currency,
      searchType,
      searchSource,
      macrocycleLabel,
      smartsSnapshot,
      comparisonMode,
      activeBaseline: pinnedBaseline,
    });
  }, [
    open, providedComparisonOptions, providedComparisonSummary,
    topMolecules, filteredIndices, numericFields, descriptorsBySmiles,
    selectedMolecules, moleculeSelectionId, currency, searchType,
    searchSource, macrocycleLabel, smartsSnapshot, comparisonMode, pinnedBaseline,
  ]);

  const comparisonOptions = providedComparisonOptions || computedComparison?.comparisonOptions || [];
  const comparisonSummary = providedComparisonSummary || computedComparison?.comparisonSummary || null;
  const cohorts = computedComparison?.cohorts || [];
  const effectiveComparisonMode = computedComparison ? computedComparison.effectiveComparisonMode : comparisonMode;

  useEffect(() => {
    if (computedComparison && computedComparison.effectiveComparisonMode !== comparisonMode) {
      onComparisonModeChange?.(computedComparison.effectiveComparisonMode);
    }
  }, [computedComparison, comparisonMode, onComparisonModeChange]);

  const resolvedAxes = useMemo(
    () => resolveChartFieldIds(numericFields, { histogramFieldId, scatterXFieldId, scatterYFieldId }),
    [numericFields, histogramFieldId, scatterXFieldId, scatterYFieldId],
  );
  const histogramField = providedHistogramField || numericFields.find((f) => f.id === resolvedAxes.histogramFieldId) || numericFields[0] || null;
  const scatterXField = providedScatterXField || numericFields.find((f) => f.id === resolvedAxes.scatterXFieldId) || numericFields[0] || null;
  const scatterYField = providedScatterYField || numericFields.find((f) => f.id === resolvedAxes.scatterYFieldId) || numericFields[Math.min(1, numericFields.length - 1)] || null;

  const histogram = useMemo(() => {
    if (providedHistogram) return providedHistogram;
    if (!open || !histogramField || cohorts.length === 0) return null;
    return buildMultiCohortHistogram(
      cohorts.map((c) => ({
        key: c.key,
        label: c.label,
        color: c.color,
        values: c.items.map((item) => item.metrics?.[histogramField.id] ?? null),
      })),
      { binCount: 12 },
    );
  }, [providedHistogram, open, histogramField, cohorts]);

  const scatter = useMemo(() => {
    if (providedScatter) return providedScatter;
    if (!open || !scatterXField || !scatterYField || cohorts.length === 0) return null;
    return buildScatterDataset(cohorts, scatterXField.id, scatterYField.id);
  }, [providedScatter, open, scatterXField, scatterYField, cohorts]);

  const activeComparisonOption = comparisonOptions.find((o) => o.id === effectiveComparisonMode);
  const rdkitVersion = typeof window !== 'undefined' && typeof window.rdkitModule?.version === 'function'
    ? window.rdkitModule.version()
    : '';

  const reportModel = useMemo(() => {
    if (!open) return null;
    return buildReportModel({
      title,
      notes,
      project,
      author,
      topMolecules,
      filteredIndices,
      visibleSmartsIndices,
      selectedMolecules,
      moleculeSelectionId,
      descriptorsBySmiles,
      columnLayout,
      tableFamily,
      searchSource,
      searchType,
      macrocycleLabel,
      macrocycleResultMethodLabel,
      snapFpLabel,
      snapMetricLabel,
      ownedSearchSummary,
      smartsSnapshot,
      activeNumericFilters,
      codeFilter, collectionFilter,
      sort,
      currency,
      rdkitVersion,
      provenanceExtras,
      comparison: comparisonSummary && comparisonSummary.cohorts.length >= 2 ? comparisonSummary : null,
      comparisonModeLabel: activeComparisonOption?.label || '',
      histogram,
      histogramField,
      scatter,
      scatterXField,
      scatterYField,
      rowLimit: rowLimit === 0 ? null : rowLimit,
    });
  }, [
    open, title, notes, project, author, topMolecules, filteredIndices, visibleSmartsIndices,
    selectedMolecules, moleculeSelectionId, descriptorsBySmiles, columnLayout, tableFamily,
    searchSource, searchType, macrocycleLabel, macrocycleResultMethodLabel, snapFpLabel,
    snapMetricLabel, ownedSearchSummary, smartsSnapshot, activeNumericFilters, codeFilter, collectionFilter,
    sort, currency, rdkitVersion, provenanceExtras, comparisonSummary, activeComparisonOption,
    histogram, histogramField, scatter, scatterXField, scatterYField, rowLimit,
  ]);

  if (!open || !reportModel) return null;

  const htmlOptions = { includeProvenance, includeStats, includeComparison, includeCharts, includeTable };

  const handlePrint = () => {
    const html = renderReportHtml(reportModel, htmlOptions);
    printStandaloneHtml(html);
  };

  const handleDownloadHtml = () => {
    const html = renderReportHtml(reportModel, htmlOptions);
    triggerDownload(html, `${slugifyFilename(reportModel.title)}.html`, 'text/html;charset=utf-8');
    showMessage?.('Downloaded annotated HTML report.');
  };

  const handleDownloadMarkdown = () => {
    const md = renderReportMarkdown(reportModel);
    triggerDownload(md, `${slugifyFilename(reportModel.title)}.md`, 'text/markdown;charset=utf-8');
    showMessage?.('Downloaded Markdown report.');
  };

  const handleDownloadJson = () => {
    const json = renderReportJson(reportModel);
    triggerDownload(json, `${slugifyFilename(reportModel.title)}.json`, 'application/json;charset=utf-8');
    showMessage?.('Downloaded structured JSON report.');
  };

  const previewRows = reportModel.tableRows.slice(0, 8);
  const nonEmptyStats = reportModel.summaryStats.filter((entry) => entry.stats.count > 0);

  return (
    <div className="pyxis-no-print fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6">
      <button
        type="button"
        aria-label="Close report dialog backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-heading`}
        className="relative z-10 flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-700">
          <div className="flex items-center gap-2">
            <DocumentTextIcon className="h-5 w-5 text-teal-700 dark:text-brand-400" aria-hidden="true" />
            <div>
              <h2 id={`${uid}-heading`} className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Annotated Results Report
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Covers all {reportModel.totalFilteredRows} currently filtered rows with provenance, notes, and comparison data.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close report dialog"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-12">
          {/* Left column: configuration */}
          <div className="space-y-4 lg:col-span-5">
            {descriptorStatus?.loading && (
              <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100">
                Calculating RDKit descriptors ({descriptorStatus.resolvedCount + descriptorStatus.failedCount}/{descriptorStatus.totalCount})… wait a moment for complete summary metrics.
              </p>
            )}
            {!descriptorStatus?.loading && descriptorStatus?.canRetry && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-100">
                <span>
                  RDKit descriptors could not be loaded locally. Check your connection and retry.
                </span>
                {typeof descriptorStatus.retry === 'function' && (
                  <button
                    type="button"
                    onClick={descriptorStatus.retry}
                    className="shrink-0 rounded-md border border-amber-700 bg-white px-2.5 py-1 text-xs font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-amber-400 dark:bg-slate-900 dark:text-amber-100"
                  >
                    Retry descriptors
                  </button>
                )}
              </div>
            )}
            {!descriptorStatus?.loading && !descriptorStatus?.canRetry && descriptorStatus?.invalidCount > 0 && (
              <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
                {descriptorStatus.invalidCount} {descriptorStatus.invalidCount === 1 ? 'structure could not be parsed by RDKit and is' : 'structures could not be parsed by RDKit and are'} left blank.
              </p>
            )}

            <div className="space-y-3">
              <div>
                <label htmlFor={`${uid}-title`} className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Report title
                </label>
                <input
                  ref={titleInputRef}
                  id={`${uid}-title`}
                  type="text"
                  value={title}
                  onChange={(e) => updateDraft({ title: e.target.value.slice(0, 180) })}
                  placeholder="Enter a title for this compound report…"
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-50"
                />
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label htmlFor={`${uid}-project`} className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Project / target <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <input
                    id={`${uid}-project`}
                    type="text"
                    value={project}
                    onChange={(e) => updateDraft({ project: e.target.value.slice(0, 100) })}
                    placeholder="e.g. Mpro hit expansion"
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-50"
                  />
                </div>
                <div>
                  <label htmlFor={`${uid}-author`} className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Prepared by <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <input
                    id={`${uid}-author`}
                    type="text"
                    value={author}
                    onChange={(e) => updateDraft({ author: e.target.value.slice(0, 100) })}
                    placeholder="Researcher or team"
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-50"
                  />
                </div>
              </div>

              <div>
                <label htmlFor={`${uid}-notes`} className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Annotations &amp; notes
                </label>
                <textarea
                  id={`${uid}-notes`}
                  rows={4}
                  value={notes}
                  onChange={(e) => updateDraft({ notes: e.target.value.slice(0, 4000) })}
                  placeholder="Record filter rationale, SAR observations, docking follow-ups, or purchasing notes…"
                  className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs leading-relaxed text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-50"
                />
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label htmlFor={`${uid}-cmp`} className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Comparison data
                  </label>
                  <select
                    id={`${uid}-cmp`}
                    value={effectiveComparisonMode}
                    onChange={(e) => onComparisonModeChange(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {comparisonOptions.map((opt) => (
                      <option key={opt.id} value={opt.id} disabled={opt.disabled}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`${uid}-limit`} className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Print/HTML table rows
                  </label>
                  <select
                    id={`${uid}-limit`}
                    value={rowLimit}
                    onChange={(e) => setRowLimit(Number(e.target.value))}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value={25}>Top 25 filtered</option>
                    <option value={50}>Top 50 filtered</option>
                    <option value={100}>Top 100 filtered</option>
                    <option value={0}>All {reportModel.totalFilteredRows} filtered</option>
                  </select>
                </div>
              </div>

              <fieldset className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                <legend className="px-1 text-xs font-semibold text-slate-700 dark:text-slate-200">Include sections (Print / HTML)</legend>
                <div className="mt-1 grid grid-cols-2 gap-2 text-xs text-slate-700 dark:text-slate-200">
                  {[
                    ['prov', 'Provenance', includeProvenance, setIncludeProvenance],
                    ['stats', 'Summary metrics', includeStats, setIncludeStats],
                    ['comp', 'Comparison table', includeComparison, setIncludeComparison],
                    ['charts', 'Embedded charts', includeCharts, setIncludeCharts],
                    ['table', 'Filtered results', includeTable, setIncludeTable],
                  ].map(([key, label, value, setter]) => (
                    <label key={key} htmlFor={`${uid}-sec-${key}`} className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        id={`${uid}-sec-${key}`}
                        type="checkbox"
                        checked={value}
                        onChange={(e) => setter(e.target.checked)}
                        className="h-3.5 w-3.5 accent-teal-700"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
          </div>

          {/* Right column: live preview */}
          <div className="flex flex-col rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-950/60 lg:col-span-7">
            <div className="mb-3 border-b-2 border-brand-500 pb-2">
              <div className="text-[10px] font-bold uppercase tracking-widest text-teal-700 dark:text-brand-400">
                Live Report Preview · Pyxis Discovery
              </div>
              <h3 className="mt-0.5 text-base font-bold text-slate-900 dark:text-slate-50">{reportModel.title}</h3>
              <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-slate-500 dark:text-slate-400">
                {reportModel.project && <span>Project: {reportModel.project}</span>}
                {reportModel.author && <span>By: {reportModel.author}</span>}
                <span>{reportModel.totalFilteredRows} filtered compounds</span>
              </div>
            </div>

            <div className="space-y-3 text-xs">
              {reportModel.notes && (
                <div className="rounded-lg border border-brand-200 bg-brand-50 p-2.5 text-slate-800 dark:border-brand-700 dark:bg-slate-900 dark:text-slate-100">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-brand-300">Notes</div>
                  <p className="whitespace-pre-wrap leading-relaxed">{reportModel.notes}</p>
                </div>
              )}

              {includeProvenance && (
                <div className="rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900">
                  <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-teal-700 dark:text-brand-400">Provenance</div>
                  <dl className="grid gap-1.5 sm:grid-cols-2">
                    {reportModel.provenance.slice(0, 8).map((entry) => (
                      <div key={entry.label} className="min-w-0">
                        <dt className="text-[10px] uppercase text-slate-400">{entry.label}</dt>
                        <dd className="truncate font-medium text-slate-800 dark:text-slate-100" title={entry.value}>{entry.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}

              {includeComparison && reportModel.comparison && (
                <div className="rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900">
                  <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-teal-700 dark:text-brand-400">
                    Comparison · {reportModel.comparison.modeLabel}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {reportModel.comparison.cohorts.map((cohort) => (
                      <span key={cohort.key} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] dark:bg-slate-800">
                        <span className="h-2 w-2 rounded-full" style={{ background: cohort.color }} aria-hidden="true" />
                        <span>{cohort.label} (n={cohort.count})</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {includeStats && nonEmptyStats.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900">
                  <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-teal-700 dark:text-brand-400">Summary metrics</div>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {nonEmptyStats.slice(0, 6).map((entry) => (
                      <div key={entry.fieldId} className="rounded bg-slate-50 px-2 py-1 dark:bg-slate-950">
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">{entry.label}{entry.unit ? ` (${entry.unit})` : ''}</div>
                        <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          med {entry.stats.median === null ? '—' : entry.stats.median.toFixed(entry.decimals)} · n={entry.stats.count}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {includeTable && (
                <div className="rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900">
                  <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-wide text-teal-700 dark:text-brand-400">
                    <span>Results table preview ({reportModel.tableRows.length}{reportModel.truncatedTable ? ` of ${reportModel.totalFilteredRows}` : ''} in print)</span>
                    <span className="font-normal normal-case text-slate-400">{reportModel.columns.length} columns</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400">
                        <tr>
                          {reportModel.columns.slice(0, 6).map((col) => (
                            <th key={col.id} className="px-1.5 py-1 font-semibold">{col.label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {previewRows.map((row) => (
                          <tr key={`${row.selectionId}-${row.originalIndex}`} className="border-b border-slate-100 dark:border-slate-800">
                            {reportModel.columns.slice(0, 6).map((col) => (
                              <td key={col.id} className="max-w-[10rem] truncate px-1.5 py-1 font-mono text-slate-700 dark:text-slate-200">
                                {row.cells[col.id] || '—'}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {reportModel.tableRows.length > previewRows.length && (
                    <p className="mt-1.5 text-[11px] text-slate-400">
                      + {reportModel.tableRows.length - previewRows.length} more rows included in print/HTML (and all {reportModel.totalFilteredRows} in Markdown/JSON/CSV).
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-700 dark:bg-slate-950">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Standalone exports contain no scripts or external dependencies.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:bg-brand-500 dark:text-slate-950 dark:hover:bg-brand-400"
            >
              <PrinterIcon className="h-4 w-4" aria-hidden="true" />
              <span>Print / Save PDF</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadHtml}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
            >
              <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>HTML</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
            >
              <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Markdown</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadJson}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
            >
              <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>JSON</span>
            </button>
            {onExportFilteredCsv && (
              <button
                type="button"
                disabled={exportingCsv}
                onClick={onExportFilteredCsv}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              >
                <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{exportingCsv ? 'CSV…' : 'Filtered CSV'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
