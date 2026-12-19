import { SET_NAME_MAX, SET_NOTE_MAX } from '@/utils/savedSets';
import { useAuth } from '@/context/auth';

const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500';
export const INPUT = 'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-50';
export const LABEL = 'mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300';
export const PRIMARY = `inline-flex items-center justify-center rounded-lg bg-brand-500 px-3 py-1.5 text-sm font-semibold text-slate-950 hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
export const SECONDARY = `inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800 ${FOCUS}`;
export const DANGER = `inline-flex items-center justify-center rounded-lg bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;

export function NameAndNote({ name, note, onName, onNote, placeholder }) {
  return (
    <>
      <label className="block">
        <span className={LABEL}>Name</span>
        {/* biome-ignore lint/a11y/noAutofocus: the form opens from a button press */}
        <input autoFocus required maxLength={SET_NAME_MAX} value={name} onChange={(event) => onName(event.target.value)} placeholder={placeholder} className={INPUT} />
      </label>
      <label className="block">
        <span className={LABEL}>Note (optional)</span>
        <textarea rows={3} maxLength={SET_NOTE_MAX} value={note} onChange={(event) => onNote(event.target.value)} className={INPUT} />
      </label>
    </>
  );
}

export function ProjectSelect({ projects, value, onChange, disabled }) {
  return (
    <label className="block">
      <span className={LABEL}>Project (optional)</span>
      <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} className={INPUT}>
        <option value="">No project</option>
        {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>
    </label>
  );
}

export function DemoStorageNotice() {
  const { user } = useAuth();
  if (!user?.demo) return null;
  return (
    <p role="note" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      Demo storage is temporary. Projects and saved sets are deleted when the demo service restarts, and other demo visitors can see them. Do not save real research here.
    </p>
  );
}
