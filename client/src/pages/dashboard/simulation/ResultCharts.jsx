import { useEffect, useId, useMemo, useState } from 'react';
import { BookmarkIcon, CheckCircleIcon, FunnelIcon } from '@heroicons/react/24/outline';
import {
  buildComparisonViewModel,
  buildMultiCohortHistogram,
  buildScatterDataset,
  resolveChartFieldIds,
} from './resultChartData';
import { formatNumericMetric, numericFieldUnit } from './resultTableColumns';

function formatAxisTick(value, decimals = 2) {
  if (!Number.isFinite(value)) return '';
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return decimals === 0 ? String(Math.round(value)) : Number(value.toFixed(Math.min(2, decimals))).toString();
}

function fmtStat(value, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return decimals === 0 ? String(Math.round(value)) : value.toFixed(decimals);
}

function fmtDelta(value, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${decimals === 0 ? value.toFixed(1) : value.toFixed(decimals)}`;
}

const REFERENCE_GUIDES = {
  tpsa: [
    { value: 90, label: '90 Å² (CNS ref)' },
    { value: 140, label: '140 Å² (oral ref)' },
  ],
  clogp: [
    { value: 5, label: 'cLogP 5' },
  ],
};

function DistributionHistogramCard({
  cohorts,
  numericFields,
  metricId,
  onMetricChange,
  currency,
  onApplyBinFilter,
}) {
  const uid = useId();
  const [binCount, setBinCount] = useState(12);
  const [activeBinIdx, setActiveBinIdx] = useState(null);

  const field = numericFields.find((f) => f.id === metricId) || numericFields[0];
  const unit = numericFieldUnit(field, currency);

  const histogram = useMemo(() => {
    if (!field) return null;
    return buildMultiCohortHistogram(
      cohorts.map((cohort) => ({
        key: cohort.key,
        label: cohort.label,
        color: cohort.color,
        values: cohort.items.map((item) => item.metrics?.[field.id] ?? null),
      })),
      { binCount },
    );
  }, [cohorts, field, binCount]);

  if (!field || !histogram) return null;

  const multi = histogram.cohorts.length > 1;
  const maxY = multi ? Math.max(histogram.maxPct, 1) : Math.max(histogram.maxCount, 1);
  const primaryStats = histogram.cohorts[0]?.stats;
  const activeBin = activeBinIdx !== null ? histogram.bins[activeBinIdx] || null : null;

  const width = 560;
  const height = 220;
  const padL = 44;
  const padR = 14;
  const padT = 16;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const binSpan = histogram.bins.length > 0 ? plotW / histogram.bins.length : plotW;
  const groupGap = 3;
  const barW = Math.max(3, (binSpan - groupGap * 2) / Math.max(1, histogram.cohorts.length));

  const xPosForValue = (val) => {
    if (histogram.min === null || histogram.max === null || !Number.isFinite(val)) return null;
    if (histogram.max === histogram.min) return padL + plotW / 2;
    return padL + ((val - histogram.min) / (histogram.max - histogram.min)) * plotW;
  };

  const medianX = primaryStats?.median !== null ? xPosForValue(primaryStats.median) : null;
  const meanX = primaryStats?.mean !== null ? xPosForValue(primaryStats.mean) : null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            Distribution · {field.label}{unit ? ` (${unit})` : ''}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {multi ? 'Normalized to % of each cohort for direct shape comparison.' : 'Select any bar to filter the results table to that bin range.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={`${uid}-metric`} className="sr-only">Histogram property</label>
          <select
            id={`${uid}-metric`}
            value={field.id}
            onChange={(e) => { setActiveBinIdx(null); onMetricChange(e.target.value); }}
            className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
          >
            {numericFields.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}{numericFieldUnit(entry, currency) ? ` (${numericFieldUnit(entry, currency)})` : ''}
              </option>
            ))}
          </select>
          <label htmlFor={`${uid}-bins`} className="sr-only">Bin count</label>
          <select
            id={`${uid}-bins`}
            value={binCount}
            onChange={(e) => { setActiveBinIdx(null); setBinCount(Number(e.target.value)); }}
            className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
          >
            {[8, 12, 16, 20].map((n) => <option key={n} value={n}>{n} bins</option>)}
          </select>
        </div>
      </div>

      {histogram.bins.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 px-4 py-10 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          No finite values available for {field.label} in the current dataset.
        </div>
      ) : (
        <>
          <div className="relative">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              aria-label={`${field.label} distribution histogram across ${histogram.bins.length} bins`}
              className="pyxis-result-chart-svg text-slate-600 dark:text-slate-300"
            >
              <title>{`${field.label} distribution histogram`}</title>
              {/* Horizontal gridlines */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padT + plotH * (1 - frac);
                const tick = maxY * frac;
                return (
                  <g key={frac}>
                    <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="currentColor" strokeOpacity={frac === 0 ? 0.35 : 0.12} strokeWidth="1" />
                    <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.75">
                      {multi ? `${Math.round(tick)}%` : Math.round(tick)}
                    </text>
                  </g>
                );
              })}

              {/* Bars */}
              {histogram.bins.map((bin, bIdx) => {
                const x0 = padL + bIdx * binSpan + groupGap;
                const isSelectedBin = activeBinIdx === bIdx;
                return (
                  <g key={bin.index}>
                    {isSelectedBin && (
                      <rect
                        x={padL + bIdx * binSpan}
                        y={padT}
                        width={binSpan}
                        height={plotH}
                        fill="rgb(var(--brand-500))"
                        fillOpacity="0.12"
                      />
                    )}
                    {histogram.cohorts.map((cohort, cIdx) => {
                      const val = multi ? (bin.pcts[cohort.key] || 0) : (bin.counts[cohort.key] || 0);
                      const h = (val / maxY) * plotH;
                      const y = padT + plotH - h;
                      const x = x0 + cIdx * barW;
                      return (
                        <rect
                          key={cohort.key}
                          className="pyxis-result-chart-bar"
                          x={x}
                          y={y}
                          width={Math.max(1.5, barW - 1)}
                          height={Math.max(0, h)}
                          rx="2"
                          fill={cohort.color}
                          fillOpacity={isSelectedBin ? 1 : multi ? 0.8 : 0.88}
                        />
                      );
                    })}
                  </g>
                );
              })}

              {/* Primary median & mean markers */}
              {medianX !== null && (
                <line x1={medianX} y1={padT} x2={medianX} y2={padT + plotH} stroke="#072824" strokeDasharray="3 3" strokeWidth="1.25" opacity="0.65" />
              )}
              {meanX !== null && (
                <line x1={meanX} y1={padT} x2={meanX} y2={padT + plotH} stroke="#b4b239" strokeDasharray="2 2" strokeWidth="1.5" />
              )}

              {/* X-axis tick labels */}
              <text x={padL} y={height - 14} textAnchor="start" fontSize="10" fill="currentColor" opacity="0.8">
                {formatAxisTick(histogram.min, field.decimals)}
              </text>
              {histogram.max > histogram.min && (
                <text x={padL + plotW / 2} y={height - 14} textAnchor="middle" fontSize="10" fill="currentColor" opacity="0.8">
                  {formatAxisTick((histogram.min + histogram.max) / 2, field.decimals)}
                </text>
              )}
              <text x={width - padR} y={height - 14} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.8">
                {formatAxisTick(histogram.max, field.decimals)}
              </text>
            </svg>

            {/* Accessible interactive button overlay aligned over each bin */}
            <div
              className="pointer-events-none absolute"
              style={{
                left: `${(padL / width) * 100}%`,
                right: `${(padR / width) * 100}%`,
                top: `${(padT / height) * 100}%`,
                bottom: `${(padB / height) * 100}%`,
              }}
            >
              <div className="flex h-full w-full">
                {histogram.bins.map((bin, bIdx) => {
                  const primaryCount = bin.counts[histogram.cohorts[0]?.key] || 0;
                  const rangeLabel = `${formatNumericMetric(field, bin.min, currency)} to ${formatNumericMetric(field, bin.max, currency)}`;
                  return (
                    <button
                      key={bin.index}
                      type="button"
                      className="pointer-events-auto h-full flex-1 bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-500"
                      aria-label={`Filter ${field.label} to ${rangeLabel} (${primaryCount} compounds)`}
                      onMouseEnter={() => setActiveBinIdx(bIdx)}
                      onMouseLeave={() => setActiveBinIdx((prev) => (prev === bIdx ? null : prev))}
                      onFocus={() => setActiveBinIdx(bIdx)}
                      onBlur={() => setActiveBinIdx((prev) => (prev === bIdx ? null : prev))}
                      onClick={() => onApplyBinFilter(field.id, bin.min, bin.max, field.decimals)}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          {/* Active bin readout or legend */}
          <div className="mt-2 flex min-h-[1.75rem] flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs dark:bg-slate-950/70">
            {activeBin ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-50">
                  {formatNumericMetric(field, activeBin.min, currency)} – {formatNumericMetric(field, activeBin.max, currency)}
                </span>
                {histogram.cohorts.map((cohort) => (
                  <span key={cohort.key} className="inline-flex items-center gap-1 tabular-nums text-slate-700 dark:text-slate-200">
                    <span className="inline-block h-2 w-2 rounded-sm" style={{ background: cohort.color }} aria-hidden="true" />
                    <span>{cohort.label}: {activeBin.counts[cohort.key]} ({(activeBin.pcts[cohort.key] || 0).toFixed(1)}%)</span>
                  </span>
                ))}
                <span className="inline-flex items-center gap-1 text-teal-700 dark:text-brand-300">
                  <FunnelIcon className="h-3 w-3" aria-hidden="true" />
                  Click bar to filter
                </span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
                {histogram.cohorts.map((cohort) => (
                  <span key={cohort.key} className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: cohort.color }} aria-hidden="true" />
                    <span>{cohort.label} (n={cohort.stats.count})</span>
                  </span>
                ))}
                <span className="text-[11px] text-slate-400">Dashed lines: dark = median, gold = mean</span>
              </div>
            )}
          </div>

          {/* Primary summary strip */}
          {primaryStats && (
            <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-2.5 text-xs dark:border-slate-800 sm:grid-cols-7">
              {[
                ['Valid n', String(primaryStats.count)],
                ['Missing', String(primaryStats.missing)],
                ['Min', fmtStat(primaryStats.min, field.decimals)],
                ['Median', fmtStat(primaryStats.median, field.decimals)],
                ['Mean', fmtStat(primaryStats.mean, field.decimals)],
                ['P90', fmtStat(primaryStats.p90, field.decimals)],
                ['Max', fmtStat(primaryStats.max, field.decimals)],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-[10px] uppercase tracking-wide text-slate-400">{label}</dt>
                  <dd className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">{value}</dd>
                </div>
              ))}
            </dl>
          )}

          {/* Screen-reader / keyboard accessible data table */}
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200">
              View bin data table
            </summary>
            <div className="mt-2 max-h-48 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800 dark:text-slate-300">
                  <tr>
                    <th className="px-2 py-1.5">Range</th>
                    {histogram.cohorts.map((c) => <th key={c.key} className="px-2 py-1.5 text-right">{c.label}</th>)}
                    <th className="px-2 py-1.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {histogram.bins.map((bin) => (
                    <tr key={bin.index} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="px-2 py-1 font-mono tabular-nums">{formatNumericMetric(field, bin.min, currency)} – {formatNumericMetric(field, bin.max, currency)}</td>
                      {histogram.cohorts.map((c) => (
                        <td key={c.key} className="px-2 py-1 text-right font-mono tabular-nums">
                          {bin.counts[c.key]} ({(bin.pcts[c.key] || 0).toFixed(1)}%)
                        </td>
                      ))}
                      <td className="px-2 py-1 text-right">
                        <button
                          type="button"
                          onClick={() => onApplyBinFilter(field.id, bin.min, bin.max, field.decimals)}
                          className="font-medium text-teal-700 underline hover:text-teal-900 dark:text-brand-300"
                        >
                          Filter
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

function PropertyScatterCard({
  cohorts,
  numericFields,
  xFieldId,
  yFieldId,
  onXChange,
  onYChange,
  currency,
  topMolecules,
  onToggleSelectRow,
  structurePreviewTrigger,
  previewExpanded,
}) {
  const uid = useId();
  const [showGuides, setShowGuides] = useState(true);
  const [inspectedPoint, setInspectedPoint] = useState(null);

  const xField = numericFields.find((f) => f.id === xFieldId) || numericFields[0];
  const yField = numericFields.find((f) => f.id === yFieldId) || numericFields[Math.min(1, numericFields.length - 1)];

  const scatter = useMemo(() => {
    if (!xField || !yField) return { points: [], skippedMissing: 0, xDomain: null, yDomain: null };
    return buildScatterDataset(cohorts, xField.id, yField.id);
  }, [cohorts, xField, yField]);

  if (!xField || !yField) return null;

  const width = 560;
  const height = 240;
  const padL = 48;
  const padR = 16;
  const padT = 16;
  const padB = 36;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const [xLo, xHi] = scatter.xDomain || [0, 1];
  const [yLo, yHi] = scatter.yDomain || [0, 1];
  const sx = (v) => padL + ((v - xLo) / (xHi - xLo || 1)) * plotW;
  const sy = (v) => padT + plotH - ((v - yLo) / (yHi - yLo || 1)) * plotH;

  const xGuides = showGuides ? (REFERENCE_GUIDES[xField.id] || []).filter((g) => g.value >= xLo && g.value <= xHi) : [];
  const yGuides = showGuides ? (REFERENCE_GUIDES[yField.id] || []).filter((g) => g.value >= yLo && g.value <= yHi) : [];
  // Keep keyboard-focusable overlay buttons bounded so large datasets stay snappy.
  const interactivePoints = scatter.points.slice(0, 200);
  const activePoint = inspectedPoint
    ? scatter.points.find((pt) => pt.id === inspectedPoint.id && pt.cohortKey === inspectedPoint.cohortKey) || null
    : null;
  const inspectedLiveMol = activePoint && activePoint.cohortKey !== 'baseline'
    ? topMolecules[activePoint.idx] || null
    : null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            Property Space · {xField.label} vs {yField.label}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {scatter.points.length} plotted{scatter.skippedMissing > 0 ? ` · ${scatter.skippedMissing} skipped (missing X or Y)` : ''}. Select a dot to inspect or toggle selection.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor={`${uid}-x`} className="text-[11px] font-medium text-slate-500 dark:text-slate-400">X</label>
          <select
            id={`${uid}-x`}
            value={xField.id}
            onChange={(e) => { setInspectedPoint(null); onXChange(e.target.value); }}
            className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
          >
            {numericFields.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
          <label htmlFor={`${uid}-y`} className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Y</label>
          <select
            id={`${uid}-y`}
            value={yField.id}
            onChange={(e) => { setInspectedPoint(null); onYChange(e.target.value); }}
            className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
          >
            {numericFields.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
          {(REFERENCE_GUIDES[xField.id] || REFERENCE_GUIDES[yField.id]) && (
            <label htmlFor={`${uid}-guides`} className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] text-slate-600 dark:border-slate-700 dark:text-slate-300">
              <input
                id={`${uid}-guides`}
                type="checkbox"
                checked={showGuides}
                onChange={(e) => setShowGuides(e.target.checked)}
                className="h-3.5 w-3.5 accent-teal-700"
              />
              <span>Ref guides</span>
            </label>
          )}
        </div>
      </div>

      {scatter.points.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 px-4 py-10 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          No compounds have finite values for both {xField.label} and {yField.label}.
        </div>
      ) : (
        <>
          <div className="relative">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              aria-label={`Scatter plot of ${xField.label} versus ${yField.label} for ${scatter.points.length} compounds`}
              className="pyxis-result-chart-svg text-slate-600 dark:text-slate-300"
            >
              <title>{`${xField.label} vs ${yField.label} scatter plot`}</title>
              <rect x={padL} y={padT} width={plotW} height={plotH} fill="currentColor" fillOpacity="0.03" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1" />

              {/* Subtle grid ticks */}
              {[0, 0.5, 1].map((frac) => {
                const gx = padL + plotW * frac;
                const gy = padT + plotH * (1 - frac);
                const xTick = xLo + (xHi - xLo) * frac;
                const yTick = yLo + (yHi - yLo) * frac;
                return (
                  <g key={frac}>
                    <line x1={gx} y1={padT} x2={gx} y2={padT + plotH} stroke="currentColor" strokeOpacity="0.08" />
                    <line x1={padL} y1={gy} x2={padL + plotW} y2={gy} stroke="currentColor" strokeOpacity="0.08" />
                    <text x={gx} y={height - 16} textAnchor={frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle'} fontSize="10" fill="currentColor" opacity="0.75">
                      {formatAxisTick(xTick, xField.decimals)}
                    </text>
                    <text x={padL - 6} y={gy + 3} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.75">
                      {formatAxisTick(yTick, yField.decimals)}
                    </text>
                  </g>
                );
              })}

              {/* Reference guides */}
              {xGuides.map((guide) => {
                const gx = sx(guide.value);
                return (
                  <g key={guide.label}>
                    <line x1={gx} y1={padT} x2={gx} y2={padT + plotH} stroke="#b4b239" strokeDasharray="4 3" strokeWidth="1.2" opacity="0.85" />
                    <text x={gx + 3} y={padT + 11} fontSize="9" fill="#97951f">{guide.label}</text>
                  </g>
                );
              })}
              {yGuides.map((guide) => {
                const gy = sy(guide.value);
                return (
                  <g key={guide.label}>
                    <line x1={padL} y1={gy} x2={padL + plotW} y2={gy} stroke="#b4b239" strokeDasharray="4 3" strokeWidth="1.2" opacity="0.85" />
                    <text x={padL + 4} y={gy - 3} fontSize="9" fill="#97951f">{guide.label}</text>
                  </g>
                );
              })}

              {/* Data points */}
              {scatter.points.map((pt, index) => {
                const isInspected = activePoint && activePoint.id === pt.id && activePoint.cohortKey === pt.cohortKey;
                return (
                  <circle
                    key={`${pt.cohortKey}-${pt.id}-${index}`}
                    className="pyxis-result-chart-point"
                    cx={sx(pt.x)}
                    cy={sy(pt.y)}
                    r={isInspected ? 6 : pt.selected ? 4.8 : 3.4}
                    fill={pt.color}
                    fillOpacity={isInspected ? 1 : 0.76}
                    stroke={isInspected ? '#072824' : pt.selected ? '#ffffff' : 'none'}
                    strokeWidth={isInspected ? 2 : pt.selected ? 1.4 : 0}
                  />
                );
              })}

              {/* Axis captions */}
              <text x={padL + plotW / 2} y={height - 2} textAnchor="middle" fontSize="10" fontWeight="600" fill="currentColor">
                {xField.label}{numericFieldUnit(xField, currency) ? ` (${numericFieldUnit(xField, currency)})` : ''}
              </text>
            </svg>

            {/* Keyboard-accessible point hit buttons */}
            <div className="pointer-events-none absolute inset-0">
              {interactivePoints.map((pt, index) => {
                const leftPct = (sx(pt.x) / width) * 100;
                const topPct = (sy(pt.y) / height) * 100;
                return (
                  <button
                    key={`${pt.cohortKey}-${pt.id}-${index}`}
                    type="button"
                    aria-label={`${pt.code} (${pt.cohortLabel}): ${xField.label} ${formatNumericMetric(xField, pt.x, currency)}, ${yField.label} ${formatNumericMetric(yField, pt.y, currency)}`}
                    onMouseEnter={() => setInspectedPoint(pt)}
                    onFocus={() => setInspectedPoint(pt)}
                    onClick={() => setInspectedPoint(pt)}
                    style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                    className="pointer-events-auto absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
                  />
                );
              })}
            </div>
          </div>

          {/* Compound inspector bar */}
          <div className="mt-2 flex min-h-[2.25rem] flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-xs dark:bg-slate-950/70">
            {activePoint ? (
              <>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-900 dark:text-slate-50">
                    <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: activePoint.color }} aria-hidden="true" />
                    {activePoint.code}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">{activePoint.cohortLabel}</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {xField.label}: {formatNumericMetric(xField, activePoint.x, currency)}
                  </span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {yField.label}: {formatNumericMetric(yField, activePoint.y, currency)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {activePoint.smiles && structurePreviewTrigger && (
                    <button
                      type="button"
                      className="font-medium text-slate-700 underline hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
                      {...structurePreviewTrigger(activePoint.smiles, activePoint.code, {
                        expanded: previewExpanded ? previewExpanded(activePoint.smiles, activePoint.code) : false,
                      })}
                    >
                      Preview structure
                    </button>
                  )}
                  {inspectedLiveMol && onToggleSelectRow && (
                    <button
                      type="button"
                      onClick={() => onToggleSelectRow(inspectedLiveMol, activePoint.idx, !activePoint.selected)}
                      className="inline-flex items-center gap-1 rounded-md border border-teal-700 bg-teal-700 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-teal-800 dark:border-brand-500 dark:bg-brand-500 dark:text-slate-950"
                    >
                      <CheckCircleIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{activePoint.selected ? 'Deselect' : 'Select'}</span>
                    </button>
                  )}
                </div>
              </>
            ) : (
              <span className="text-slate-500 dark:text-slate-400">
                Hover or focus a point to inspect exact values{scatter.points.length > 200 ? ' (first 200 ranked points are interactive overlays; all points are plotted).' : '.'}
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export default function ResultCharts({
  cohorts: providedCohorts = null,
  comparisonMode,
  onComparisonModeChange,
  comparisonOptions: providedComparisonOptions = null,
  comparisonSummary: providedComparisonSummary = null,
  numericFields,
  descriptorsBySmiles = null,
  selectedMolecules = null,
  moleculeSelectionId = null,
  searchSource = 'stock',
  searchType = 'similarity',
  macrocycleLabel = '',
  histogramFieldId,
  onHistogramFieldChange,
  scatterXFieldId,
  onScatterXFieldChange,
  scatterYFieldId,
  onScatterYFieldChange,
  currency,
  onApplyBinFilter,
  availableCollections,
  collectionFilter,
  onToggleCollection,
  smartsSnapshot,
  filteredIndices,
  topMolecules,
  onToggleSelectRow,
  structurePreviewTrigger,
  previewExpanded,
  pinnedBaseline,
  onPinBaseline,
}) {
  const uid = useId();

  const computedComparison = useMemo(() => {
    if (providedCohorts && providedComparisonOptions && providedComparisonSummary) return null;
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
    providedCohorts, providedComparisonOptions, providedComparisonSummary,
    topMolecules, filteredIndices, numericFields, descriptorsBySmiles,
    selectedMolecules, moleculeSelectionId, currency, searchType,
    searchSource, macrocycleLabel, smartsSnapshot, comparisonMode, pinnedBaseline,
  ]);

  const cohorts = providedCohorts || computedComparison?.cohorts || [];
  const comparisonOptions = providedComparisonOptions || computedComparison?.comparisonOptions || [];
  const comparisonSummary = providedComparisonSummary || computedComparison?.comparisonSummary || { cohorts: [], metrics: [] };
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

  // Compute SMARTS match breakdown for currently filtered rows when SMARTS is active.
  const smartsBreakdown = useMemo(() => {
    if (!smartsSnapshot?.annotations) return null;
    let matched = 0;
    let noMatch = 0;
    let unknown = 0;
    for (const idx of filteredIndices) {
      const entry = smartsSnapshot.annotations[idx];
      if (!entry || entry.state === 'unknown') unknown += 1;
      else if (entry.state === 'no-match') noMatch += 1;
      else matched += 1;
    }
    const total = Math.max(1, filteredIndices.length);
    return [
      { label: 'SMARTS matched', count: matched, pct: (matched / total) * 100, color: '#7c3aed' },
      { label: 'No pattern matched', count: noMatch, pct: (noMatch / total) * 100, color: '#93aeaa' },
      { label: 'Unknown (unparseable)', count: unknown, pct: (unknown / total) * 100, color: '#d97706' },
    ];
  }, [smartsSnapshot, filteredIndices]);

  const totalCollectionRows = Math.max(1, availableCollections.reduce((sum, entry) => sum + entry.count, 0));

  return (
    <div className="mb-4 space-y-4">
      {/* Comparison mode header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={`${uid}-compare`} className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
            Comparison view
          </label>
          <select
            id={`${uid}-compare`}
            value={effectiveComparisonMode}
            onChange={(e) => onComparisonModeChange(e.target.value)}
            className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
          >
            {comparisonOptions.map((opt) => (
              <option key={opt.id} value={opt.id} disabled={opt.disabled}>
                {opt.label}{opt.disabled && opt.hint ? ` — ${opt.hint}` : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {cohorts.map((cohort) => (
            <span
              key={cohort.key}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: cohort.color }} aria-hidden="true" />
              <span>{cohort.label}</span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">n={cohort.items.length}</span>
            </span>
          ))}
          {!pinnedBaseline && (
            <button
              type="button"
              onClick={onPinBaseline}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
            >
              <BookmarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Pin for cross-search comparison</span>
            </button>
          )}
        </div>
      </div>

      {/* Primary charts grid */}
      <div className="grid gap-4 xl:grid-cols-2">
        <DistributionHistogramCard
          cohorts={cohorts}
          numericFields={numericFields}
          metricId={resolvedAxes.histogramFieldId}
          onMetricChange={onHistogramFieldChange}
          currency={currency}
          onApplyBinFilter={onApplyBinFilter}
        />

        <PropertyScatterCard
          cohorts={cohorts}
          numericFields={numericFields}
          xFieldId={resolvedAxes.scatterXFieldId}
          yFieldId={resolvedAxes.scatterYFieldId}
          onXChange={onScatterXFieldChange}
          onYChange={onScatterYFieldChange}
          currency={currency}
          topMolecules={topMolecules}
          onToggleSelectRow={onToggleSelectRow}
          structurePreviewTrigger={structurePreviewTrigger}
          previewExpanded={previewExpanded}
        />
      </div>

      {/* Secondary breakdown + comparison delta table */}
      <div className="grid gap-4 lg:grid-cols-12">
        {(availableCollections.length > 0 || smartsBreakdown) && (
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 lg:col-span-5">
            <h3 className="mb-1 text-sm font-semibold text-slate-900 dark:text-slate-50">Collection &amp; annotation breakdown</h3>
            <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
              {availableCollections.length > 1 ? 'Select a collection bar to filter the table.' : 'Breakdown of loaded compounds.'}
            </p>
            <div className="space-y-2">
              {availableCollections.map((entry) => {
                const pct = (entry.count / totalCollectionRows) * 100;
                const active = collectionFilter.has(entry.key);
                return (
                  <button
                    key={entry.key}
                    type="button"
                    disabled={availableCollections.length <= 1}
                    aria-pressed={active}
                    onClick={() => availableCollections.length > 1 && onToggleCollection(entry.key)}
                    className={`block w-full rounded-lg border p-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-default ${active ? 'border-teal-700 bg-teal-50/70 dark:border-brand-500 dark:bg-slate-800' : 'border-slate-100 bg-slate-50/60 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/50'}`}
                  >
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800 dark:text-slate-100">{entry.label}</span>
                      <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">{entry.count} ({pct.toFixed(1)}%)</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden="true">
                      <div className="h-full rounded-full bg-teal-700 dark:bg-brand-500" style={{ width: `${Math.max(2, pct)}%` }} />
                    </div>
                  </button>
                );
              })}
            </div>

            {smartsBreakdown && (
              <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Multi-SMARTS status (filtered rows)</h4>
                <div className="space-y-1.5">
                  {smartsBreakdown.map((item) => (
                    <div key={item.label} className="text-xs">
                      <div className="mb-0.5 flex items-center justify-between">
                        <span className="text-slate-700 dark:text-slate-200">{item.label}</span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">{item.count} ({item.pct.toFixed(1)}%)</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden="true">
                        <div className="h-full rounded-full" style={{ width: `${item.pct}%`, background: item.color }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        <section className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 ${(availableCollections.length > 0 || smartsBreakdown) ? 'lg:col-span-7' : 'lg:col-span-12'}`}>
          <h3 className="mb-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
            {comparisonSummary.cohorts.length >= 2 ? 'Side-by-side cohort comparison' : 'Filtered dataset metrics'}
          </h3>
          <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
            Mean (median) computed over valid finite values only; missing/unparseable structures are counted separately.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-3 font-semibold">Property</th>
                  {comparisonSummary.cohorts.map((cohort) => (
                    <th key={cohort.key} className="px-2 py-2 text-right font-semibold">
                      <span className="inline-flex items-center justify-end gap-1">
                        <span className="h-2 w-2 rounded-full" style={{ background: cohort.color }} aria-hidden="true" />
                        <span>{cohort.label}</span>
                      </span>
                    </th>
                  ))}
                  {comparisonSummary.cohorts.length === 2 && (
                    <>
                      <th className="px-2 py-2 text-right font-semibold">Δ Mean</th>
                      <th className="pl-2 py-2 text-right font-semibold">Δ Median</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {comparisonSummary.metrics.map((metric) => {
                  const unit = metric.unit === 'currency' ? currency.toUpperCase() : metric.unit;
                  const anyData = metric.byCohort.some((c) => c.stats.count > 0);
                  if (!anyData) return null;
                  return (
                    <tr key={metric.fieldId} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="py-2 pr-3 font-medium text-slate-800 dark:text-slate-100">
                        {metric.label}{unit ? <span className="ml-1 font-normal text-slate-400">({unit})</span> : null}
                      </td>
                      {metric.byCohort.map((c) => (
                        <td key={c.key} className="px-2 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                          <span>{fmtStat(c.stats.mean, metric.decimals)}</span>
                          <span className="ml-1 text-slate-400">({fmtStat(c.stats.median, metric.decimals)})</span>
                        </td>
                      ))}
                      {comparisonSummary.cohorts.length === 2 && (
                        <>
                          <td className="px-2 py-2 text-right font-mono font-semibold tabular-nums text-teal-800 dark:text-brand-300">
                            {fmtDelta(metric.meanDelta, metric.decimals)}
                          </td>
                          <td className="pl-2 py-2 text-right font-mono font-semibold tabular-nums text-teal-800 dark:text-brand-300">
                            {fmtDelta(metric.medianDelta, metric.decimals)}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
