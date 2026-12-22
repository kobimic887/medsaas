import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { getAuthToken } from '@/utils/constants';
import { planSet, setPayload } from '@/utils/savedSets';
import { createSet, listProjects } from '@/utils/workspaceApi';
import { DemoStorageNotice, NameAndNote, PRIMARY, ProjectSelect, SECONDARY } from './fields';

const compounds = (count) => `${count} checked compound${count === 1 ? '' : 's'}`;

/** Saves the frozen `draft`; later changes on Home never alter what is stored. */
export default function SaveSetDialog({ draft, onClose, onSaved }) {
  const dialogRef = useRef(null);
  const headingId = useId();
  const hasRows = draft.rows.length > 0;
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [projectId, setProjectId] = useState('');
  const [includeRows, setIncludeRows] = useState(hasRows);
  const [projects, setProjects] = useState([]);
  const [projectState, setProjectState] = useState('loading');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    const token = getAuthToken();
    if (!token) return undefined;
    const controller = new AbortController();
    setProjectState('loading');
    listProjects({ controller, summary: true, token })
      .then((items) => {
        if (!controller.signal.aborted && getAuthToken() === token) {
          setProjects(items);
          setProjectState('ready');
        }
      })
      .catch((failure) => {
        if (failure.name !== 'AbortError' && getAuthToken() === token) setProjectState('failed');
      });
    return () => controller.abort();
  }, [attempt]);

  const plan = useMemo(() => planSet(draft, includeRows), [draft, includeRows]);
  const submit = async (event) => {
    event.preventDefault();
    if (saving || plan.error || !name.trim()) return;
    setSaving(true);
    setError('');
    try {
      onSaved(await createSet(setPayload(draft, { name, note, projectId, includeRows })));
    } catch (failure) {
      setError(failure.message);
      setSaving(false);
    }
  };

  // A browser closes a dialog on repeated Escape even when cancel is prevented.
  // Reopen it during a save, or a failed save would go unseen.
  const handleClose = () => {
    if (saving) dialogRef.current?.showModal();
    else onClose();
  };

  return (
    <dialog ref={dialogRef} aria-labelledby={headingId} onClose={handleClose} onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}
      className="m-auto max-h-[90vh] w-[min(30rem,calc(100vw-2rem))] overflow-auto rounded-2xl border border-slate-200 bg-white p-[1.25rem] text-slate-900 shadow-xl backdrop:bg-black/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-50">
      <form onSubmit={submit} className="flex flex-col gap-[1rem]">
        <div>
          <h2 id={headingId} className="text-lg font-semibold">{includeRows ? 'Save compound set' : 'Save search'}</h2>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Stores {includeRows ? `${compounds(draft.rows.length)} and ` : ''}the search that produced these results. Prices and offers are not saved.
          </p>
        </div>
        <DemoStorageNotice />
        <NameAndNote name={name} note={note} onName={setName} onNote={setNote} placeholder="e.g. Kinase hits, round 1" />
        <div>
          <ProjectSelect projects={projects} value={projectId} onChange={setProjectId} disabled={projectState !== 'ready'} />
          {projectState === 'loading' && <p role="status" className="mt-1 text-xs text-slate-500 dark:text-slate-400">Loading projects…</p>}
          {projectState === 'ready' && !projects.length && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">You can create projects in History and move this set later.</p>}
          {projectState === 'failed' && (
            <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">
              Projects could not be loaded. You can still save without one. <button type="button" className="underline" onClick={() => setAttempt((value) => value + 1)}>Retry</button>
            </p>
          )}
        </div>
        {hasRows && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={includeRows} onChange={(event) => setIncludeRows(event.target.checked)} className="h-4 w-4 accent-teal-700" />
            Include the {compounds(draft.rows.length)}
          </label>
        )}
        {plan.error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{plan.error}</p>}
        {plan.labelsOmitted && <p role="status" className="text-sm text-amber-800 dark:text-amber-300">All {compounds(draft.rows.length)} will be saved and can be reopened, but there is no room for their codes: History will list them by row number.</p>}
        {includeRows && draft.skipped > 0 && <p role="alert" className="text-sm text-amber-800 dark:text-amber-300">{draft.skipped} checked {draft.skipped === 1 ? 'row has' : 'rows have'} no stable ID and will not be saved.</p>}
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">Not saved: {error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={SECONDARY} disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={saving || Boolean(plan.error) || !name.trim()}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </dialog>
  );
}
