import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAuthToken } from '@/utils/constants';
import { searchSourceLabel } from '@/utils/searchHistory';
import { OWNED_SEARCH_MODES } from '@/utils/ownedSearch';
import { HISTORY_REFRESH_EVENT } from '@/utils/simulationHistory';
import { describeSavedRow, isRunnableQuery, savedRowLabels } from '@/utils/savedSets';
import {
  deleteProject,
  deleteSet,
  getProject,
  getSet,
  isFullProject,
  isFullSet,
  listProjects,
  listSets,
  saveProject,
  setRowCount,
  setSummaryRowLabels,
  updateSet,
} from '@/utils/workspaceApi';
import { DANGER, DemoStorageNotice, INPUT, LABEL, NameAndNote, PRIMARY, ProjectSelect, SECONDARY } from './fields';

const LINKS_MAX = 50;
const ERROR_TEXT = 'text-sm text-red-700 dark:text-red-300';
const MUTED = 'text-xs text-slate-500 dark:text-slate-300';
const TEXT_BUTTON = 'rounded text-sm font-semibold text-brand-700 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:opacity-50 dark:text-brand-200';
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const date = (value) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toLocaleDateString();
};
const focusSoon = (id) => window.requestAnimationFrame(() => document.getElementById(id)?.focus());

// The server only accepts https and /dashboard/ links; check again before
// rendering an href so stored data can never become a script URL.
function ProjectLink({ link }) {
  const className = 'break-all text-brand-700 underline dark:text-brand-200';
  if (link.url.startsWith('/dashboard/')) return <Link to={link.url} className={className}>{link.label}</Link>;
  if (/^https:\/\//i.test(link.url)) return <a href={link.url} target="_blank" rel="noopener noreferrer" className={className}>{link.label}<span className="sr-only"> (opens in a new tab)</span></a>;
  return <span className="break-all">{link.label}</span>;
}

function useSubmit(action) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (event) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    // On success the parent removes this form, so only a failure resets it.
    try { await action(); }
    catch (failure) { setError(failure.message); setBusy(false); }
  };
  return { busy, error, run };
}

function ProjectForm({ project, onSubmit, onCancel }) {
  const initialLinks = Array.isArray(project?.links) ? project.links : [];
  const nextKey = useRef(initialLinks.length);
  const [name, setName] = useState(project?.name || '');
  const [note, setNote] = useState(project?.note || '');
  const [links, setLinks] = useState(() => initialLinks.map((link, key) => ({ ...link, key })));
  const { busy, error, run } = useSubmit(() => onSubmit({ name: name.trim(), note, links: links.map(({ label, url }) => ({ label: label.trim(), url: url.trim() })) }));
  const change = (key, patch) => setLinks((items) => items.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  return (
    <form onSubmit={run} aria-label={project ? `Edit project ${project.name}` : 'New project'} className="flex flex-col gap-3 rounded-lg border border-slate-300 p-3 dark:border-slate-600">
      <NameAndNote name={name} note={note} onName={setName} onNote={setNote} placeholder="e.g. EGFR degraders" />
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className={LABEL}>File and result links</legend>
        <p className={MUTED}>Use an https address, or a Pyxis page path starting with /dashboard/.</p>
        {links.map((link, index) => (
          <div key={link.key} className="flex flex-col gap-2 sm:flex-row">
            <input required maxLength={120} aria-label={`Link ${index + 1} label`} placeholder="Label" value={link.label} onChange={(event) => change(link.key, { label: event.target.value })} className={`${INPUT} sm:w-1/3`} />
            <input required maxLength={2000} aria-label={`Link ${index + 1} address`} placeholder="https://… or /dashboard/…" pattern="\s*(https://|/dashboard/).+" title="Start with https:// or /dashboard/" value={link.url} onChange={(event) => change(link.key, { url: event.target.value })} className={INPUT} />
            <button type="button" aria-label={`Remove link ${index + 1}`} onClick={() => setLinks((items) => items.filter((item) => item.key !== link.key))} className={SECONDARY}>Remove</button>
          </div>
        ))}
        {links.length < LINKS_MAX && <button type="button" className={`${SECONDARY} self-start`} onClick={() => { nextKey.current += 1; setLinks((items) => [...items, { key: nextKey.current, label: '', url: '' }]); }}>Add link</button>}
      </fieldset>
      {error && <p role="alert" className={ERROR_TEXT}>Not saved: {error}</p>}
      <div className="flex gap-2">
        <button type="submit" className={PRIMARY} disabled={busy || !name.trim()}>{busy ? 'Saving…' : project ? 'Save changes' : 'Create project'}</button>
        <button type="button" className={SECONDARY} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function SetForm({ set, projects, onSubmit, onCancel }) {
  const [name, setName] = useState(set.name);
  const [note, setNote] = useState(set.note);
  const [projectId, setProjectId] = useState(set.projectId || '');
  const { busy, error, run } = useSubmit(() => onSubmit({ name: name.trim(), note, projectId: projectId || null }));
  return (
    <form onSubmit={run} aria-label={`Edit saved set ${set.name}`} className="flex flex-col gap-3 rounded-lg border border-slate-300 p-3 dark:border-slate-600">
      <NameAndNote name={name} note={note} onName={setName} onNote={setNote} />
      <ProjectSelect projects={projects} value={projectId} onChange={setProjectId} />
      {error && <p role="alert" className={ERROR_TEXT}>Not saved: {error}</p>}
      <div className="flex gap-2">
        <button type="submit" className={PRIMARY} disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save changes'}</button>
        <button type="button" className={SECONDARY} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function ConfirmDelete({ name, detail, onConfirm, onCancel }) {
  const { busy, error, run } = useSubmit(onConfirm);
  return (
    <fieldset aria-label={`Confirm deleting ${name}`} onKeyDown={(event) => { if (event.key === 'Escape' && !busy) onCancel(); }} className="mt-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-red-300 p-3 dark:border-red-800">
      <p className="min-w-0 flex-1 break-words text-sm">Delete “{name}”? {detail}</p>
      <button type="button" className={DANGER} disabled={busy} onClick={run}>{busy ? 'Deleting…' : 'Delete'}</button>
      {/* biome-ignore lint/a11y/noAutofocus: focus moves to the safe choice of a prompt the user opened */}
      <button type="button" autoFocus className={SECONDARY} disabled={busy} onClick={onCancel}>Keep</button>
      {error && <p role="alert" className={`${ERROR_TEXT} w-full`}>{error}</p>}
    </fieldset>
  );
}

function setSummary(set) {
  const count = setRowCount(set);
  const parts = [plural(count, 'compound')];
  if (isFullSet(set) && isRunnableQuery(set.query)) {
    const mode = OWNED_SEARCH_MODES.find(({ value }) => value === set.query.mode)?.label;
    parts.push(searchSourceLabel(set.query.source));
    parts.push(set.query.mode === 'similarity' && Number.isFinite(set.query.settings?.threshold) ? `${mode} ≥ ${set.query.settings.threshold.toFixed(1)}` : mode);
  }
  return [...parts, date(set.updatedAt)].filter(Boolean).join(' · ');
}

const setCanTryRun = (set) => (isFullSet(set) ? isRunnableQuery(set.query) : Boolean(set?.hasQuery));

const setFilterLabels = (set) => setSummaryRowLabels(set) ?? (isFullSet(set) ? savedRowLabels(set) : []);

const matchesText = (set, text) => !text || [
  set.name,
  set.note,
  ...(Array.isArray(set.query?.queries) ? set.query.queries : []),
  ...setFilterLabels(set),
].some((value) => String(value).toLowerCase().includes(text));

/** Projects and named saved sets in History. */
export default function WorkspacePanel({ onRestore, onReopen, focusTarget = null }) {
  const [state, setState] = useState({ status: 'loading', projects: [], sets: [], error: '' });
  const [projectFilter, setProjectFilter] = useState('all');
  const [text, setText] = useState('');
  // One open form or delete prompt at a time: { kind, action, id }.
  const [open, setOpen] = useState(null);
  const [notice, setNotice] = useState('');
  const [highlightedId, setHighlightedId] = useState('');
  const [projectDetailStatus, setProjectDetailStatus] = useState({});
  const [setDetailStatus, setSetDetailStatus] = useState({});
  const [expandedProjectLinks, setExpandedProjectLinks] = useState(() => new Set());
  const [setActionPending, setSetActionPending] = useState(null);
  const [setActionError, setSetActionError] = useState({});

  const controllerRef = useRef(null);
  const detailControllersRef = useRef(new Map());
  const loadVersionRef = useRef(0);
  const launchSeqRef = useRef(0);
  const lastAppliedFocusRef = useRef('');
  const highlightTimerRef = useRef(null);

  const abortDetailFetches = useCallback(() => {
    for (const controller of detailControllersRef.current.values()) {
      controller.abort();
    }
    detailControllersRef.current.clear();
  }, []);

  const load = useCallback(async () => {
    const token = getAuthToken();
    controllerRef.current?.abort();
    abortDetailFetches();
    loadVersionRef.current += 1;
    launchSeqRef.current += 1;
    const version = loadVersionRef.current;

    if (!token) {
      setState({ status: 'failed', projects: [], sets: [], error: 'Authentication required.' });
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setProjectDetailStatus({});
    setSetDetailStatus({});
    setExpandedProjectLinks(new Set());
    setSetActionPending(null);
    setSetActionError({});
    setState((previous) => ({ ...previous, status: 'loading', error: '' }));

    try {
      const [projects, sets] = await Promise.all([
        listProjects({ controller, summary: true, token }),
        listSets({ controller, summary: true, token }),
      ]);
      if (controllerRef.current !== controller || loadVersionRef.current !== version || getAuthToken() !== token) return;
      controllerRef.current = null;
      setState({ status: 'ready', projects, sets, error: '' });
      setProjectFilter((current) => (current === 'all' || current === 'none' || projects.some(({ id }) => id === current) ? current : 'all'));
    } catch (error) {
      if (controllerRef.current !== controller || loadVersionRef.current !== version || getAuthToken() !== token) return;
      controller.abort();
      controllerRef.current = null;
      setState((previous) => ({ ...previous, status: 'failed', error: error.message }));
    }
  }, [abortDetailFetches]);

  useEffect(() => {
    load();
    return () => {
      loadVersionRef.current += 1;
      launchSeqRef.current += 1;
      controllerRef.current?.abort();
      controllerRef.current = null;
      abortDetailFetches();
      window.clearTimeout(highlightTimerRef.current);
    };
  }, [load, abortDetailFetches]);

  // Reloading swaps projects for summaries without links, which would close an
  // open project form, lose what was typed and leave it on "Loading…" for good.
  const editingProject = open?.kind === 'project' && open.action === 'edit';
  useEffect(() => {
    if (editingProject) return undefined;
    window.addEventListener(HISTORY_REFRESH_EVENT, load);
    return () => window.removeEventListener(HISTORY_REFRESH_EVENT, load);
  }, [editingProject, load]);

  const fetchProjectDetail = useCallback(async (id) => {
    const token = getAuthToken();
    if (!token || !id) return null;
    const version = loadVersionRef.current;
    const key = `project:${id}`;
    detailControllersRef.current.get(key)?.abort();
    const controller = new AbortController();
    detailControllersRef.current.set(key, controller);
    setProjectDetailStatus((previous) => ({ ...previous, [id]: { status: 'loading', error: '' } }));

    try {
      const fullProject = await getProject(id, { signal: controller.signal, token });
      if (
        controller.signal.aborted
        || detailControllersRef.current.get(key) !== controller
        || loadVersionRef.current !== version
        || getAuthToken() !== token
      ) {
        return null;
      }
      detailControllersRef.current.delete(key);
      setState((previous) => ({
        ...previous,
        projects: previous.projects.map((project) => (project.id === fullProject.id ? fullProject : project)),
      }));
      setProjectDetailStatus((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      return fullProject;
    } catch (error) {
      if (
        controller.signal.aborted
        || detailControllersRef.current.get(key) !== controller
        || loadVersionRef.current !== version
        || getAuthToken() !== token
      ) {
        return null;
      }
      detailControllersRef.current.delete(key);
      setProjectDetailStatus((previous) => ({
        ...previous,
        [id]: { status: 'failed', error: error.message || 'Could not load project details.' },
      }));
      return null;
    }
  }, []);

  const fetchSetDetail = useCallback(async (id) => {
    const token = getAuthToken();
    if (!token || !id) return null;
    const version = loadVersionRef.current;
    const key = `set:${id}`;
    detailControllersRef.current.get(key)?.abort();
    const controller = new AbortController();
    detailControllersRef.current.set(key, controller);
    setSetDetailStatus((previous) => ({ ...previous, [id]: { status: 'loading', error: '' } }));

    try {
      const fullSet = await getSet(id, { signal: controller.signal, token });
      if (
        controller.signal.aborted
        || detailControllersRef.current.get(key) !== controller
        || loadVersionRef.current !== version
        || getAuthToken() !== token
      ) {
        return null;
      }
      detailControllersRef.current.delete(key);
      setState((previous) => ({
        ...previous,
        sets: previous.sets.map((set) => (set.id === fullSet.id ? fullSet : set)),
      }));
      setSetDetailStatus((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      return fullSet;
    } catch (error) {
      if (
        controller.signal.aborted
        || detailControllersRef.current.get(key) !== controller
        || loadVersionRef.current !== version
        || getAuthToken() !== token
      ) {
        return null;
      }
      detailControllersRef.current.delete(key);
      setSetDetailStatus((previous) => ({
        ...previous,
        [id]: { status: 'failed', error: error.message || 'Could not load saved set details.' },
      }));
      return null;
    }
  }, []);

  const { projects, sets, status } = state;

  // Focus and highlight an exact project or saved set requested via Command Palette.
  useEffect(() => {
    if (status !== 'ready' || !focusTarget?.id) return undefined;
    const { kind, id, nonce } = focusTarget;
    const focusKey = `${kind}:${id}:${nonce || ''}`;
    if (lastAppliedFocusRef.current === focusKey) return undefined;

    let domId = '';
    let highlightKey = '';
    if (kind === 'project') {
      const match = projects.find((project) => project.id === id);
      if (match) {
        setProjectFilter(id);
        setText('');
        domId = `project-item-${id}`;
        highlightKey = `project:${id}`;
        if (!isFullProject(match)) {
          fetchProjectDetail(id);
        }
      }
    } else if (kind === 'set' && sets.some((set) => set.id === id)) {
      setProjectFilter('all');
      setText('');
      domId = `set-item-${id}`;
      highlightKey = `set:${id}`;
    }
    if (!domId) return undefined;
    lastAppliedFocusRef.current = focusKey;
    setHighlightedId(highlightKey);
    window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => setHighlightedId(''), 4000);
    const frame = window.requestAnimationFrame(() => {
      const element = document.getElementById(domId);
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      element?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [status, focusTarget, projects, sets, fetchProjectDetail]);

  const startEditProject = (project) => {
    setOpen({ kind: 'project', action: 'edit', id: project.id });
    if (!isFullProject(project)) {
      fetchProjectDetail(project.id);
    }
  };

  const handleSetLaunch = async (set, mode) => {
    setSetActionError((previous) => {
      if (!previous[set.id]) return previous;
      const next = { ...previous };
      delete next[set.id];
      return next;
    });

    if (isFullSet(set)) {
      if (!isRunnableQuery(set.query)) return;
      if (mode === 'reopen') onReopen(set);
      else onRestore(set.query);
      return;
    }

    const token = getAuthToken();
    const version = loadVersionRef.current;
    const launchSeq = ++launchSeqRef.current;
    setSetActionPending({ id: set.id, mode });
    const fullSet = await fetchSetDetail(set.id);
    if (loadVersionRef.current !== version || launchSeqRef.current !== launchSeq || getAuthToken() !== token) return;
    setSetActionPending((current) => (current?.id === set.id && current?.mode === mode ? null : current));
    if (!fullSet) {
      setSetActionError((previous) => ({
        ...previous,
        [set.id]: 'Could not load saved set details. Please try again.',
      }));
      return;
    }
    if (!isRunnableQuery(fullSet.query)) {
      return;
    }
    if (mode === 'reopen') onReopen(fullSet);
    else onRestore(fullSet.query);
  };

  const isOpen = (kind, action, id) => open?.kind === kind && open.action === action && open.id === id;
  const close = (focusId) => { setOpen(null); focusSoon(focusId); };
  // A list or detail read that started before this change would bring the old
  // name, or a deleted item, back.
  const dropOlderReads = (key, id) => {
    const detailKey = `${key === 'projects' ? 'project' : 'set'}:${id}`;
    detailControllersRef.current.get(detailKey)?.abort();
    detailControllersRef.current.delete(detailKey);
    if (controllerRef.current) load();
  };
  const store = (key, saved, message, focusId) => {
    setState((previous) => ({ ...previous, [key]: [saved, ...previous[key].filter(({ id }) => id !== saved.id)] }));
    dropOlderReads(key, saved.id);
    setNotice(message);
    close(focusId);
  };
  const drop = (key, item) => {
    setState((previous) => ({ ...previous, [key]: previous[key].filter(({ id }) => id !== item.id) }));
    dropOlderReads(key, item.id);
    if (item.id === projectFilter) setProjectFilter('all');
    setNotice(`Deleted “${item.name}”.`);
    close('workspace-heading');
  };

  const countIn = (id) => sets.filter((set) => set.projectId === id).length;
  const needle = text.trim().toLowerCase();
  const shown = sets.filter((set) => (projectFilter === 'all' || (projectFilter === 'none' ? !set.projectId : set.projectId === projectFilter)) && matchesText(set, needle));
  const loaded = status === 'ready' || projects.length > 0 || sets.length > 0;

  return (
    <section id="workspace" aria-labelledby="workspace-heading" className="mb-8 scroll-mt-24 rounded-xl border border-blue-gray-100 bg-white p-5 text-slate-900 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="workspace-heading" tabIndex={-1} className="text-lg font-semibold text-blue-gray-900 focus:outline-none dark:text-white">Projects and saved sets</h2>
        <button type="button" className={TEXT_BUTTON} disabled={status === 'loading' || editingProject} title={editingProject ? 'Save or cancel the project you are editing first' : undefined} onClick={load}>Refresh sets</button>
      </div>
      <p className={`mt-1 ${MUTED}`}>Named searches and checked compounds you saved from Home. They stay until you delete them.</p>
      <div className="mt-2"><DemoStorageNotice /></div>
      <p role="status" className="sr-only">{notice}</p>
      {status === 'loading' && !loaded && <p role="status" className="mt-3 text-sm">Loading projects and saved sets…</p>}
      {status === 'failed' && <p role="alert" className={`mt-3 ${ERROR_TEXT}`}>Projects and saved sets could not be loaded: {state.error} <button type="button" className="underline" onClick={load}>Retry</button></p>}

      {loaded && (
        <div className="mt-3 grid gap-[1.5rem] lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div className="min-w-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Projects ({projects.length})</h3>
              <button type="button" id="project-new" className={SECONDARY} onClick={() => setOpen({ kind: 'project', action: 'new' })}>New project</button>
            </div>
            {isOpen('project', 'new') && <ProjectForm onCancel={() => close('project-new')} onSubmit={async (body) => store('projects', await saveProject(null, body), `Created project “${body.name}”.`, 'project-new')} />}
            {!projects.length && !isOpen('project', 'new') && <p className={MUTED}>No projects yet. Use a project to group saved sets, notes and links.</p>}
            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
              {projects.map((project) => {
                const full = isFullProject(project);
                const detail = projectDetailStatus[project.id];
                const linksExpanded = expandedProjectLinks.has(project.id);
                return (
                  <li
                    key={project.id}
                    id={`project-item-${project.id}`}
                    tabIndex={-1}
                    className={`py-3 transition-colors focus:outline-none ${
                      highlightedId === `project:${project.id}`
                        ? 'rounded-lg bg-brand-50/70 px-2 ring-2 ring-brand-500/60 dark:bg-brand-900/20 dark:ring-brand-400/60'
                        : ''
                    }`}
                  >
                    {isOpen('project', 'edit', project.id) ? (
                      full ? (
                        <ProjectForm project={project} onCancel={() => close(`project-edit-${project.id}`)} onSubmit={async (body) => store('projects', await saveProject(project.id, body), `Updated project “${body.name}”.`, `project-edit-${project.id}`)} />
                      ) : detail?.status === 'failed' ? (
                        <div className="flex flex-col gap-2 rounded-lg border border-red-300 p-3 dark:border-red-800">
                          <p role="alert" className={ERROR_TEXT}>
                            Could not load project links before editing: {detail.error}
                          </p>
                          <div className="flex gap-2">
                            <button type="button" className={PRIMARY} onClick={() => fetchProjectDetail(project.id)}>Retry</button>
                            <button type="button" className={SECONDARY} onClick={() => close(`project-edit-${project.id}`)}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-300 p-3 dark:border-slate-600">
                          <p role="status" className="text-sm">Loading project details…</p>
                          <button type="button" className={SECONDARY} onClick={() => close(`project-edit-${project.id}`)}>Cancel</button>
                        </div>
                      )
                    ) : (
                      <>
                        <p className="break-words text-sm font-semibold">{project.name}</p>
                        {project.note && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{project.note}</p>}
                        {full ? (
                          project.links.length > 0 ? (
                            <ul aria-label={`Links in ${project.name}`} className="mt-1 list-disc pl-6 text-sm">
                              {project.links.map((link, index) => <li key={`${index}:${link.url}`}><ProjectLink link={link} /></li>)}
                            </ul>
                          ) : linksExpanded ? (
                            <p className={`mt-1 ${MUTED}`}>No links saved on this project.</p>
                          ) : null
                        ) : (
                          <details
                            className="mt-1 text-sm"
                            onToggle={(event) => {
                              if (event.currentTarget.open) {
                                setExpandedProjectLinks((prev) => new Set(prev).add(project.id));
                                // The loaded links replace this control, so keep keyboard focus on the project.
                                const hadFocus = event.currentTarget.contains(document.activeElement);
                                fetchProjectDetail(project.id).then((loadedProject) => {
                                  if (loadedProject && hadFocus) window.requestAnimationFrame(() => {
                                    if (document.activeElement === document.body) document.getElementById(`project-item-${project.id}`)?.focus();
                                  });
                                });
                              }
                            }}
                          >
                            <summary className="cursor-pointer">Show links</summary>
                            {detail?.status === 'failed' ? (
                              <p role="alert" className={`mt-1 ${ERROR_TEXT}`}>
                                Could not load links: {detail.error}{' '}
                                <button type="button" className="underline" onClick={() => fetchProjectDetail(project.id)}>Retry</button>
                              </p>
                            ) : (
                              <p role="status" className={`mt-1 ${MUTED}`}>Loading links…</p>
                            )}
                          </details>
                        )}
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                          <button type="button" className={TEXT_BUTTON} aria-pressed={projectFilter === project.id} onClick={() => setProjectFilter((current) => (current === project.id ? 'all' : project.id))}>{plural(countIn(project.id), 'set')}<span className="sr-only"> in {project.name}</span></button>
                          <button type="button" className={TEXT_BUTTON} id={`project-edit-${project.id}`} aria-label={`Edit project ${project.name}`} onClick={() => startEditProject(project)}>Edit</button>
                          <button type="button" className={TEXT_BUTTON} id={`project-delete-${project.id}`} aria-label={`Delete project ${project.name}`} onClick={() => setOpen({ kind: 'project', action: 'delete', id: project.id })}>Delete</button>
                        </div>
                        {isOpen('project', 'delete', project.id) && (
                          <ConfirmDelete name={project.name} detail={countIn(project.id) ? 'Move or delete its saved sets first.' : 'Its note and links are removed.'}
                            onCancel={() => close(`project-delete-${project.id}`)} onConfirm={async () => { await deleteProject(project.id); drop('projects', project); }} />
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="min-w-0">
            <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
              <h3 className="text-sm font-semibold">Saved sets ({shown.length === sets.length ? sets.length : `${shown.length} of ${sets.length}`})</h3>
              {sets.length > 0 && (
                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                  <input type="search" aria-label="Filter saved sets" placeholder="Name, note, query or compound" value={text} onChange={(event) => setText(event.target.value)} className={INPUT} />
                  <select aria-label="Show sets from project" value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)} className={INPUT}>
                    <option value="all">All projects</option>
                    <option value="none">No project</option>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </div>
              )}
            </div>
            {!sets.length && <p className={MUTED}>No saved sets yet. On Home, run a search, check the compounds to keep and choose Save. <Link to="/dashboard/simulation" className="underline">Open Home</Link></p>}
            {sets.length > 0 && !shown.length && <p className={MUTED}>No saved sets match this filter.</p>}
            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
              {shown.map((set) => {
                const full = isFullSet(set);
                const runnable = setCanTryRun(set);
                const rowCount = setRowCount(set);
                const labels = full ? savedRowLabels(set) : [];
                const detail = setDetailStatus[set.id];
                const isActionBusy = setActionPending?.id === set.id;
                const actionError = setActionError[set.id] || '';
                const project = projects.find(({ id }) => id === set.projectId);
                return (
                  <li
                    key={set.id}
                    id={`set-item-${set.id}`}
                    tabIndex={-1}
                    className={`py-3 transition-colors focus:outline-none ${
                      highlightedId === `set:${set.id}`
                        ? 'rounded-lg bg-brand-50/70 px-2 ring-2 ring-brand-500/60 dark:bg-brand-900/20 dark:ring-brand-400/60'
                        : ''
                    }`}
                  >
                    {isOpen('set', 'edit', set.id) ? (
                      <SetForm set={set} projects={projects} onCancel={() => close(`set-edit-${set.id}`)} onSubmit={async (body) => store('sets', await updateSet(set.id, body), `Updated “${body.name}”.`, `set-edit-${set.id}`)} />
                    ) : (
                      <>
                        <p className="break-words text-sm font-semibold">{set.name}{project && <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">{project.name}</span>}</p>
                        <p className={MUTED}>{setSummary(set)}</p>
                        {full && runnable && <p className="truncate font-mono text-xs" title={set.query.queries.join('\n')}>{set.query.queries[0]}{set.query.queries.length > 1 ? ` +${set.query.queries.length - 1}` : ''}</p>}
                        {set.note && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{set.note}</p>}
                        {rowCount > 0 && (
                          <details
                            className="mt-1 text-sm"
                            onToggle={(event) => {
                              if (event.currentTarget.open && !full) {
                                fetchSetDetail(set.id);
                              }
                            }}
                          >
                            <summary className="cursor-pointer">Show compounds</summary>
                            {full ? (
                              <ol className="mt-1 max-h-48 list-decimal overflow-auto pl-[2.5rem] text-xs">
                                {set.rows.map((row, index) => <li key={`${row.collection}:${row.id}`}>{describeSavedRow({ ...row, label: labels[index] })}</li>)}
                              </ol>
                            ) : detail?.status === 'failed' ? (
                              <p role="alert" className={`mt-1 ${ERROR_TEXT}`}>
                                Could not load compounds: {detail.error}{' '}
                                <button type="button" className="underline" onClick={() => fetchSetDetail(set.id)}>Retry</button>
                              </p>
                            ) : (
                              <p role="status" className={`mt-1 ${MUTED}`}>Loading compounds…</p>
                            )}
                          </details>
                        )}
                        {!runnable && <p className={`mt-1 ${MUTED}`}>This set has no search that Home can run.</p>}
                        {actionError && <p role="alert" className={`mt-1 ${ERROR_TEXT}`}>{actionError}</p>}
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                          <button type="button" className={PRIMARY} disabled={!runnable || isActionBusy} aria-label={`Run and reopen ${set.name}`} onClick={() => handleSetLaunch(set, 'reopen')}>
                            {isActionBusy && setActionPending?.mode === 'reopen' ? 'Loading…' : 'Run and reopen'}
                          </button>
                          <button type="button" className={TEXT_BUTTON} disabled={!runnable || isActionBusy} aria-label={`Load search from ${set.name} without running it`} onClick={() => handleSetLaunch(set, 'restore')}>
                            {isActionBusy && setActionPending?.mode === 'restore' ? 'Loading…' : 'Load search only'}
                          </button>
                          <button type="button" className={TEXT_BUTTON} id={`set-edit-${set.id}`} aria-label={`Edit or move ${set.name}`} onClick={() => setOpen({ kind: 'set', action: 'edit', id: set.id })}>Edit or move</button>
                          <button type="button" className={TEXT_BUTTON} id={`set-delete-${set.id}`} aria-label={`Delete saved set ${set.name}`} onClick={() => setOpen({ kind: 'set', action: 'delete', id: set.id })}>Delete</button>
                        </div>
                        {isOpen('set', 'delete', set.id) && (
                          <ConfirmDelete name={set.name} detail="This cannot be undone." onCancel={() => close(`set-delete-${set.id}`)} onConfirm={async () => { await deleteSet(set.id); drop('sets', set); }} />
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
