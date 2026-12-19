import { describeSavedRow } from '@/utils/savedSets';

/** Outcome of "Run and reopen" above the Home results. */
export function ReopenReport({ reopen, onDismiss }) {
  if (!reopen) return null;
  const { set, phase, report, reason } = reopen;
  const total = set.rows.length;
  const failed = phase === 'failed';
  const missing = report?.missing || [];
  const changed = missing.filter((row) => row.changed).length;
  const absent = missing.length - changed;
  const incomplete = failed || missing.length > 0 || Boolean(report?.pageError);
  return (
    <div role={failed ? 'alert' : 'status'}
      className={`mb-3 flex items-start justify-between gap-3 rounded-xl border p-3 text-sm ${incomplete ? 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100' : 'border-slate-200 bg-white dark:border-slate-700'}`}>
      <div className="min-w-0 break-words">
        {failed && <p><strong>“{set.name}” was not reopened.</strong> {reason}</p>}
        {!failed && phase !== 'done' && <p>Reopening “{set.name}”: {phase === 'running' ? 'running its search…' : 'checking that the collection is available…'}</p>}
        {phase === 'done' && (
          <>
            <p className="font-semibold">
              {total === 0 ? `“${set.name}” was run again. It has no saved compounds to select.` : `“${set.name}”: ${total - missing.length} of ${total} saved compounds returned and selected.`}
            </p>
            {report.pageError && <p className="mt-1">{report.pageError}</p>}
            {missing.length > 0 && (
              <>
                {absent > 0 && (
                  <p className="mt-1">
                    {absent} not found in the first {report.loaded} results.{' '}
                    {report.hasMore || report.pageError ? 'They may rank lower; compounds loaded later are not selected automatically.' : 'The search now returns no further results, so the collection may have changed.'}
                  </p>
                )}
                {changed > 0 && <p className="mt-1">{changed} not selected because the collection now has a different code or structure under the saved row number.</p>}
                <details className="mt-1">
                  <summary className="cursor-pointer">Show compounds that were not selected</summary>
                  <ul className="mt-1 max-h-48 list-disc overflow-auto pl-6">
                    {missing.map((row) => <li key={`${row.collection}:${row.id}`}>{describeSavedRow(row)}</li>)}
                  </ul>
                </details>
              </>
            )}
          </>
        )}
      </div>
      {(failed || phase === 'done') && <button type="button" aria-label="Dismiss reopen report" onClick={onDismiss} className="px-2 text-lg leading-none">×</button>}
    </div>
  );
}
