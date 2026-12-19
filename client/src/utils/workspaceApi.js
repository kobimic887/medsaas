import { API_CONFIG, getAuthToken } from './constants.js';
import { WORKSPACE_CHANGED_EVENT } from './commandPaletteStorage.js';
// Generic authenticated JSON request with a timeout and server error messages.
import { linkFragmentsRequest } from './linkFragmentsRequest.js';

const DEFAULT_WORKSPACE_TIMEOUT_MS = 15_000;

export const isFullProject = (project) => Boolean(project && typeof project === 'object' && Array.isArray(project.links));
export const isFullSet = (set) => Boolean(set && typeof set === 'object' && Array.isArray(set.rows) && set.query && typeof set.query === 'object');
export const setRowCount = (set) => (
  Array.isArray(set?.rows)
    ? set.rows.length
    : (Number.isInteger(set?.rowCount) && set.rowCount >= 0 ? set.rowCount : 0)
);
export const setSummaryRowLabels = (set) => (
  Array.isArray(set?.rowLabels)
    ? set.rowLabels.filter((entry) => typeof entry === 'string' && entry.trim())
    : null
);

function notifyWorkspaceChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
}

function normalizeOptions(controllerOrOptions) {
  if (!controllerOrOptions) return {};
  if (typeof AbortController !== 'undefined' && controllerOrOptions instanceof AbortController) {
    return { signal: controllerOrOptions.signal };
  }
  if (controllerOrOptions.signal) return controllerOrOptions;
  if (controllerOrOptions.controller?.signal) {
    return { ...controllerOrOptions, signal: controllerOrOptions.controller.signal };
  }
  return controllerOrOptions;
}

// Each request owns its own AbortController so a timeout in one request never
// aborts sibling requests sharing a parent AbortController/signal.
async function request(path, { method, body, signal, timeout = DEFAULT_WORKSPACE_TIMEOUT_MS, token } = {}) {
  const localController = new AbortController();
  const onParentAbort = () => localController.abort();
  if (signal?.aborted) {
    localController.abort();
  } else if (signal) {
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const activeToken = token ?? getAuthToken();
  try {
    return await linkFragmentsRequest(API_CONFIG.buildApiUrl(`/workspace${path}`), {
      controller: localController,
      token: activeToken,
      method,
      body,
      timeout,
    });
  } catch (error) {
    if (method && error.code === 'TIMEOUT') {
      error.message = 'The server did not answer in time. The change may have been saved; refresh History before trying again.';
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
  }
}

const list = (value) => {
  if (!Array.isArray(value)) throw new Error('Unexpected workspace response.');
  return value;
};
const record = (value) => {
  if (!value?.id) throw new Error('Unexpected workspace response. Refresh History before trying again.');
  return value;
};
const at = (kind, id) => `/${kind}/${encodeURIComponent(id)}`;

export const listProjects = async (controllerOrOptions) => {
  const { summary = false, signal, timeout, token } = normalizeOptions(controllerOrOptions);
  const path = summary ? '/projects?summary=1' : '/projects';
  return list((await request(path, { signal, timeout, token }))?.projects);
};

export const listSets = async (controllerOrOptions) => {
  const { summary = false, projectId, signal, timeout, token } = normalizeOptions(controllerOrOptions);
  const params = new URLSearchParams();
  if (summary) params.set('summary', '1');
  if (projectId) params.set('projectId', projectId);
  const query = params.toString();
  const path = query ? `/sets?${query}` : '/sets';
  return list((await request(path, { signal, timeout, token }))?.sets);
};

export const getProject = async (id, controllerOrOptions) => {
  const { signal, timeout, token } = normalizeOptions(controllerOrOptions);
  return record((await request(at('projects', id), { signal, timeout, token }))?.project);
};

export const getSet = async (id, controllerOrOptions) => {
  const { signal, timeout, token } = normalizeOptions(controllerOrOptions);
  return record((await request(at('sets', id), { signal, timeout, token }))?.set);
};

export const saveProject = async (id, body) => {
  const saved = record((await request(id ? at('projects', id) : '/projects', { method: id ? 'PATCH' : 'POST', body }))?.project);
  notifyWorkspaceChanged();
  return saved;
};
export const createSet = async (body) => {
  const saved = record((await request('/sets', { method: 'POST', body }))?.set);
  notifyWorkspaceChanged();
  return saved;
};
export const updateSet = async (id, body) => {
  const saved = record((await request(at('sets', id), { method: 'PATCH', body }))?.set);
  notifyWorkspaceChanged();
  return saved;
};
// Already gone is the outcome the user asked for.
const remove = (kind) => async (id) => {
  try { await request(at(kind, id), { method: 'DELETE' }); }
  catch (error) { if (error.status !== 404) throw error; }
  notifyWorkspaceChanged();
};
export const deleteProject = remove('projects');
export const deleteSet = remove('sets');
