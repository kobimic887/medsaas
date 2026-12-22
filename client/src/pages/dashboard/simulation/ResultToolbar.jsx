import { useId, useState } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowDownTrayIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  BookmarkIcon,
  ChartBarIcon,
  DocumentTextIcon,
  FunnelIcon,
  TableCellsIcon,
  ViewColumnsIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { BookmarkIcon as BookmarkSolidIcon } from '@heroicons/react/24/solid';
import {
  TABLE_FAMILIES,
  columnPresetsForFamily,
  columnsForFamily,
  numericFieldById,
  numericFieldUnit,
  quickFilterPresets,
} from './resultTableColumns';

const BTN_BASE = 'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-50';
const BTN_NEUTRAL = `${BTN_BASE} border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-500 dark:hover:bg-slate-800`;
const BTN_ACTIVE = `${BTN_BASE} border-teal-700 bg-teal-700 text-white hover:bg-teal-800 dark:border-brand-500 dark:bg-brand-500 dark:text-slate-950`;

export function ResultToolbar({
  tableFamily,
  searchType,
  currency,
  viewMode,
  onViewModeChange,
  sort,
  onSortChange,
  columnLayout,
  visibleColumns,
  onToggleColumn,
  onMoveColumn,
  onApplyColumnPreset,
  onResetColumns,
  numericFields,
  numericFilters,
  activeNumericFilters,
  filterErrors,
  excludedMissingByField,
  onNumericFilterChange,
  onClearNumericFilter,
  availableCollections,
  collectionFilter,
  codeFilter = '',
  missingCodes = [],
  onCodeFilterChange,
  onToggleCollection,
  onClearAllFilters,
  filteredCount,
  totalBaseCount,
  hiddenSelectedCount,
  descriptorStatus,
  pinnedBaseline,
  onPinBaseline,
  onClearBaseline,
  onOpenReport,
  onExportFilteredCsv,
  exportingCsv,
}) {
  const uid = useId();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);

  const allColumns = columnsForFamily(tableFamily, { searchType });
  const columnById = new Map(allColumns.map((col) => [col.id, col]));
  const orderedColumns = columnLayout.order.map((id) => columnById.get(id)).filter(Boolean);
  const visibleSet = new Set(columnLayout.visible);
  const presets = columnPresetsForFamily(tableFamily);
  const filterPresets = quickFilterPresets(tableFamily, { searchType });

  const sortableColumns = allColumns.filter((col) => col.sortable && col.sortField && !(col.id === 'similarity' && searchType !== 'similarity'));
  const activeFilterCount = activeNumericFilters.length + (codeFilter.trim() ? 1 : 0) + (collectionFilter.size > 0 ? 1 : 0);
  const hasAnyTransform = activeFilterCount > 0 || Boolean(sort?.field);
  const totalExcludedMissing = Object.values(excludedMissingByField || {}).reduce((sum, n) => sum + n, 0);

  return (
    <div className="pyxis-no-print mb-3 space-y-2">
      {/* Main action bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        {/* View mode switch */}
        <div className="flex flex-wrap items-center gap-2">
          <fieldset className="m-0 inline-flex border-0 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-950">
            <legend className="sr-only">Results view mode</legend>
            {[
              { id: 'table', label: 'Table', Icon: TableCellsIcon },
              { id: 'charts', label: 'Charts', Icon: ChartBarIcon },
              { id: 'split', label: 'Split', Icon: ViewColumnsIcon },
            ].map(({ id, label, Icon }) => {
              const active = viewMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onViewModeChange(id)}
                  className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${active ? 'bg-slate-900 text-white shadow-sm dark:bg-brand-500 dark:text-slate-950' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'}`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </fieldset>

          <span className="text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300" aria-live="polite">
            {filteredCount === totalBaseCount
              ? `${filteredCount} rows`
              : `${filteredCount} of ${totalBaseCount} rows`}
          </span>
        </div>

        {/* Sort, Filter, Columns, Compare, Export, Report */}
        <div className="flex flex-wrap items-center gap-1.5">
          <input type="search" aria-label="Filter loaded results by compound code"
            placeholder="Find code or paste list" value={codeFilter}
            title="Find part of a code, or paste multiple codes separated by commas, tabs or lines for exact matches"
            onPaste={(event) => {
              const codes = event.clipboardData.getData('text').split(/[\r\n\t,]+/).map((code) => code.trim()).filter(Boolean);
              if (codes.length < 2) return;
              event.preventDefault();
              onCodeFilterChange(codes.join(', '));
            }}
            onChange={(event) => onCodeFilterChange(event.target.value)}
            className="w-44 max-w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
          {codeFilter.includes(',') && <span className="text-xs text-slate-500">Exact code list</span>}
          {/* Quick Sort */}
          <div className="inline-flex items-center gap-1">
            <label htmlFor={`${uid}-sort`} className="sr-only">Sort results by</label>
            <select
              id={`${uid}-sort`}
              value={sort?.field || ''}
              onChange={(e) => {
                const field = e.target.value;
                if (!field) {
                  onSortChange(null);
                  return;
                }
                const col = sortableColumns.find((c) => c.sortField === field);
                onSortChange({ field, direction: col?.defaultSortDir || 'asc' });
              }}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="">Sort: Default rank</option>
              {sortableColumns.map((col) => (
                <option key={col.id} value={col.sortField}>
                  Sort: {col.shortLabel || col.label}
                </option>
              ))}
            </select>
            {sort?.field && (
              <button
                type="button"
                className={BTN_NEUTRAL}
                onClick={() => onSortChange({ field: sort.field, direction: sort.direction === 'asc' ? 'desc' : 'asc' })}
                aria-label={`Change sort direction, currently ${sort.direction === 'asc' ? 'ascending' : 'descending'}`}
                title={sort.direction === 'asc' ? 'Ascending (click to reverse)' : 'Descending (click to reverse)'}
              >
                {sort.direction === 'asc' ? '↑ Asc' : '↓ Desc'}
              </button>
            )}
          </div>

          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls={`${uid}-filters-panel`}
            onClick={() => { setFiltersOpen((v) => !v); setColumnsOpen(false); }}
            className={filtersOpen || activeFilterCount > 0 ? BTN_ACTIVE : BTN_NEUTRAL}
          >
            <FunnelIcon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px] font-bold tabular-nums">
                {activeFilterCount}
              </span>
            )}
          </button>

          <button
            type="button"
            aria-expanded={columnsOpen}
            aria-controls={`${uid}-columns-panel`}
            onClick={() => { setColumnsOpen((v) => !v); setFiltersOpen(false); }}
            className={columnsOpen ? BTN_ACTIVE : BTN_NEUTRAL}
          >
            <AdjustmentsHorizontalIcon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Columns</span>
            <span className="text-[11px] opacity-80 tabular-nums">
              {visibleColumns.length}/{allColumns.length}
            </span>
          </button>

          {pinnedBaseline ? (
            <div className="inline-flex items-center overflow-hidden rounded-lg border border-brand-500 bg-brand-50 text-xs dark:border-brand-400 dark:bg-slate-800">
              <button
                type="button"
                onClick={onPinBaseline}
                title={`Baseline pinned (${pinnedBaseline.count} rows). Click to update baseline to current filtered results.`}
                className="inline-flex h-8 items-center gap-1 px-2 font-medium text-slate-900 hover:bg-brand-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-brand-200 dark:hover:bg-slate-700"
              >
                <BookmarkSolidIcon className="h-3.5 w-3.5 text-brand-700 dark:text-brand-400" aria-hidden="true" />
                <span>Baseline ({pinnedBaseline.count})</span>
              </button>
              <button
                type="button"
                onClick={onClearBaseline}
                aria-label="Clear pinned comparison baseline"
                title="Clear pinned baseline"
                className="inline-flex h-8 items-center border-l border-brand-300 px-1.5 text-slate-600 hover:bg-brand-100 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <XMarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onPinBaseline}
              disabled={filteredCount === 0}
              title="Snapshot the current filtered dataset to compare against another search or filter state"
              className={BTN_NEUTRAL}
            >
              <BookmarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Pin baseline</span>
            </button>
          )}

          {tableFamily !== TABLE_FAMILIES.CATALOG && typeof onExportFilteredCsv === 'function' && (
            <button
              type="button"
              onClick={onExportFilteredCsv}
              disabled={exportingCsv || filteredCount === 0}
              title="Export all currently filtered and sorted rows (including rows beyond the rendered batch) with RDKit descriptors"
              className={BTN_NEUTRAL}
            >
              <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{exportingCsv ? 'Exporting…' : 'Filtered CSV'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenReport}
            disabled={filteredCount === 0}
            title="Create a printable or exportable annotated report with title, notes, provenance, and comparison data"
            className={`${BTN_BASE} border-slate-900 bg-slate-900 text-white hover:bg-slate-800 dark:border-brand-500 dark:bg-brand-500 dark:text-slate-950 dark:hover:bg-brand-400`}
          >
            <DocumentTextIcon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Report</span>
          </button>
        </div>
      </div>

      {/* Active filter / sort pills */}
      {hasAnyTransform && (
        <section className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="Active filters and sorting">
          {sort?.field && (
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2.5 py-0.5 text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
              <span>Sorted: {sortableColumns.find((c) => c.sortField === sort.field)?.shortLabel || sort.field} {sort.direction === 'asc' ? '↑' : '↓'}</span>
              <button
                type="button"
                aria-label="Reset sort order"
                onClick={() => onSortChange(null)}
                className="rounded-full p-0.5 hover:bg-slate-200 dark:hover:bg-slate-700"
              >
                <XMarkIcon className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          )}
          {[...collectionFilter].map((key) => {
            const entry = availableCollections.find((c) => c.key === key);
            return (
              <span key={key} className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-2.5 py-0.5 text-teal-900 dark:border-teal-700 dark:bg-slate-800 dark:text-teal-200">
                <span>Collection: {entry?.label || key}</span>
                <button
                  type="button"
                  aria-label={`Remove ${entry?.label || key} collection filter`}
                  onClick={() => onToggleCollection(key)}
                  className="rounded-full p-0.5 hover:bg-teal-100 dark:hover:bg-slate-700"
                >
                  <XMarkIcon className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            );
          })}
          {activeNumericFilters.map((filter) => {
            const field = numericFieldById(tableFamily, filter.fieldId, { searchType });
            const unit = numericFieldUnit(field, currency);
            const suffix = unit ? ` ${unit}` : '';
            const bound = filter.min !== null && filter.max !== null
              ? `${filter.min}–${filter.max}${suffix}`
              : filter.min !== null
                ? `≥ ${filter.min}${suffix}`
                : `≤ ${filter.max}${suffix}`;
            return (
              <span key={filter.fieldId} className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-2.5 py-0.5 text-teal-900 dark:border-teal-700 dark:bg-slate-800 dark:text-teal-200">
                <span>{field?.label || filter.fieldId}: {bound}{filter.includeMissing ? ' (+missing)' : ''}</span>
                <button
                  type="button"
                  aria-label={`Remove ${field?.label || filter.fieldId} filter`}
                  onClick={() => onClearNumericFilter(filter.fieldId)}
                  className="rounded-full p-0.5 hover:bg-teal-100 dark:hover:bg-slate-700"
                >
                  <XMarkIcon className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            );
          })}
          <button
            type="button"
            onClick={onClearAllFilters}
            className="px-1.5 py-0.5 font-medium text-slate-600 underline hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
          >
            Reset all
          </button>
        </section>
      )}

      {/* Honest status notices */}
      {descriptorStatus?.loading && (
        <p role="status" aria-live="polite" className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
          Calculating RDKit descriptors locally across loaded rows ({descriptorStatus.resolvedCount + descriptorStatus.failedCount} / {descriptorStatus.totalCount})…
        </p>
      )}
      {!descriptorStatus?.loading && descriptorStatus?.canRetry && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-100">
          <span>
            RDKit descriptors could not be loaded locally
            {descriptorStatus.transientFailedCount > 0 ? ` (${descriptorStatus.transientFailedCount} ${descriptorStatus.transientFailedCount === 1 ? 'structure' : 'structures'} affected)` : ''}.
            {' '}Check your connection and retry.
          </span>
          {typeof descriptorStatus.retry === 'function' && (
            <button
              type="button"
              onClick={descriptorStatus.retry}
              className="shrink-0 rounded-md border border-amber-700 bg-white px-2.5 py-1 text-xs font-semibold text-amber-950 transition-colors hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:border-amber-400 dark:bg-slate-900 dark:text-amber-100 dark:hover:bg-slate-800"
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
      {totalExcludedMissing > 0 && (
        <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
          {totalExcludedMissing} {totalExcludedMissing === 1 ? 'row' : 'rows'} with missing or unparseable values excluded by active numeric filters. Enable “Include missing” inside Filters to retain them.
        </p>
      )}
      {missingCodes.length > 0 && (
        <p role="status" className="break-words text-xs text-amber-900 dark:text-amber-100">
          {missingCodes.length} listed {missingCodes.length === 1 ? 'code is' : 'codes are'} not in the loaded results: {missingCodes.slice(0, 10).join(', ')}{missingCodes.length > 10 ? ` and ${missingCodes.length - 10} more` : ''}
        </p>
      )}
      {hiddenSelectedCount > 0 && (
        <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
          {hiddenSelectedCount} selected {hiddenSelectedCount === 1 ? 'row is' : 'rows are'} hidden by local filters and remain included in docking and orders.
        </p>
      )}

      {/* Collapsible Numeric & Collection Filters Drawer */}
      {filtersOpen && (
        <section
          id={`${uid}-filters-panel`}
          aria-label="Numeric and collection filters"
          className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-50">Numeric &amp; collection filters</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Filters apply across all {totalBaseCount} loaded rows (not just the rendered batch). Unparseable values are never guessed as zero.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {activeFilterCount > 0 && (
                <button type="button" onClick={onClearAllFilters} className="text-xs font-semibold text-slate-600 underline hover:text-slate-900 dark:text-slate-300">
                  Clear filters
                </button>
              )}
              <button type="button" onClick={() => setFiltersOpen(false)} aria-label="Close filters panel" className={BTN_NEUTRAL}>
                Done
              </button>
            </div>
          </div>

          {availableCollections.length > 1 && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5 border-b border-slate-100 pb-3 dark:border-slate-800">
              <span className="mr-1 text-xs font-semibold text-slate-600 dark:text-slate-300">Collections:</span>
              {availableCollections.map((col) => {
                const selected = collectionFilter.has(col.key);
                return (
                  <button
                    key={col.key}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onToggleCollection(col.key)}
                    className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${selected ? 'border-teal-700 bg-teal-700 text-white dark:border-brand-500 dark:bg-brand-500 dark:text-slate-950' : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'}`}
                  >
                    {col.label} ({col.count})
                  </button>
                );
              })}
            </div>
          )}

          {filterPresets.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-semibold text-slate-600 dark:text-slate-300">Quick ranges:</span>
              {filterPresets.map((preset) => {
                const current = numericFilters[preset.field];
                const isApplied = current && String(current.min ?? '') === preset.min && String(current.max ?? '') === preset.max;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={Boolean(isApplied)}
                    onClick={() => {
                      if (isApplied) onClearNumericFilter(preset.field);
                      else onNumericFilterChange(preset.field, { min: preset.min, max: preset.max, includeMissing: false });
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${isApplied ? 'border-teal-700 bg-teal-50 text-teal-900 dark:border-brand-400 dark:bg-slate-800 dark:text-brand-200' : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200'}`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {numericFields.map((field) => {
              const entry = numericFilters[field.id] || { min: '', max: '', includeMissing: false };
              const error = filterErrors[field.id] || '';
              const unit = numericFieldUnit(field, currency);
              const missingExcluded = excludedMissingByField[field.id] || 0;
              const minId = `${uid}-min-${field.id}`;
              const maxId = `${uid}-max-${field.id}`;
              const incId = `${uid}-inc-${field.id}`;
              return (
                <div key={field.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 dark:border-slate-700 dark:bg-slate-950/60">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      {field.label}{unit ? <span className="ml-1 font-normal text-slate-500 dark:text-slate-400">({unit})</span> : null}
                    </span>
                    {(entry.min !== '' || entry.max !== '') && (
                      <button
                        type="button"
                        onClick={() => onClearNumericFilter(field.id)}
                        className="text-[11px] font-medium text-slate-500 underline hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label htmlFor={minId} className="sr-only">{field.label} minimum</label>
                      <input
                        id={minId}
                        type="number"
                        inputMode="decimal"
                        step={field.step || 'any'}
                        placeholder="Min"
                        value={entry.min ?? ''}
                        onChange={(e) => onNumericFilterChange(field.id, { ...entry, min: e.target.value })}
                        className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 font-mono text-xs text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-50"
                      />
                    </div>
                    <div>
                      <label htmlFor={maxId} className="sr-only">{field.label} maximum</label>
                      <input
                        id={maxId}
                        type="number"
                        inputMode="decimal"
                        step={field.step || 'any'}
                        placeholder="Max"
                        value={entry.max ?? ''}
                        onChange={(e) => onNumericFilterChange(field.id, { ...entry, max: e.target.value })}
                        className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 font-mono text-xs text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-50"
                      />
                    </div>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <label htmlFor={incId} className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        id={incId}
                        type="checkbox"
                        checked={Boolean(entry.includeMissing)}
                        onChange={(e) => onNumericFilterChange(field.id, { ...entry, includeMissing: e.target.checked })}
                        className="h-3.5 w-3.5 accent-teal-700"
                      />
                      <span>Include missing</span>
                    </label>
                    {missingExcluded > 0 && <span className="tabular-nums">{missingExcluded} missing hidden</span>}
                  </div>
                  {error && <p role="alert" className="mt-1 text-[11px] font-medium text-red-700 dark:text-red-300">{error}</p>}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Collapsible Column Customizer Drawer */}
      {columnsOpen && (
        <section
          id={`${uid}-columns-panel`}
          aria-label="Configure visible columns"
          className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-50">Visible columns &amp; order</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {tableFamily === TABLE_FAMILIES.OWNED
                  ? 'Show, hide, or reorder columns. Formula, MW, and SMILES remain omitted from owned tables; hover or select any ID for an exact RDKit preview.'
                  : 'Show, hide, or reorder result table columns.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onApplyColumnPreset(preset.visible)}
                  className={BTN_NEUTRAL}
                >
                  {preset.label}
                </button>
              ))}
              <button type="button" onClick={onResetColumns} className="px-2 text-xs font-medium text-slate-600 underline hover:text-slate-900 dark:text-slate-300">
                Reset
              </button>
              <button type="button" onClick={() => setColumnsOpen(false)} aria-label="Close columns panel" className={BTN_ACTIVE}>
                Done
              </button>
            </div>
          </div>

          <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {orderedColumns.map((col, idx) => {
              const checked = visibleSet.has(col.id);
              const boxId = `${uid}-col-${col.id}`;
              return (
                <div
                  key={col.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950/60"
                >
                  <label htmlFor={boxId} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      id={boxId}
                      type="checkbox"
                      checked={checked}
                      disabled={col.locked}
                      onChange={() => onToggleColumn(col.id)}
                      className="h-3.5 w-3.5 shrink-0 accent-teal-700 disabled:cursor-not-allowed"
                    />
                    <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                      {col.id === 'similarity' && searchType !== 'similarity' ? 'Match' : col.label}
                    </span>
                    {col.locked && <span className="shrink-0 text-[10px] text-slate-400">Pinned</span>}
                  </label>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => onMoveColumn(col.id, -1)}
                      aria-label={`Move ${col.label} left`}
                      title="Move earlier"
                      className="rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
                    >
                      <ArrowLeftIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === orderedColumns.length - 1}
                      onClick={() => onMoveColumn(col.id, 1)}
                      aria-label={`Move ${col.label} right`}
                      title="Move later"
                      className="rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
                    >
                      <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
