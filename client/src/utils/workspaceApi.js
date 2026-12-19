import { API_CONFIG, getAuthToken } from '@/utils/constants';
import { WORKSPACE_CHANGED_EVENT } from '@/utils/commandPaletteStorage';
// Generic authenticated JSON request with a timeout and server error messages.
import { linkFragmentsRequest } from '@/utils/linkFragmentsRequest';

function notifyWorkspaceChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
}

async function request(path, { method, body, controller = new AbortController() } = {}) {
  try {
    return await linkFragmentsRequest(API_CONFIG.buildApiUrl(`/workspace${path}`), { controller, token: getAuthToken(), method, body, timeout: 15_000 });
  } catch (error) {
    if (method && error.code === 'TIMEOUT') error.message = 'The server did not answer in time. The change may have been saved; refresh History before trying again.';
    throw error;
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

export const listProjects = async (controller) => list((await request('/projects', { controller }))?.projects);
export const listSets = async (controller) => list((await request('/sets', { controller }))?.sets);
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
