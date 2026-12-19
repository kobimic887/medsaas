// In-process workspace store for PYXIS_DEMO_MODE (no MongoDB on the demo host).
//
// Same contract, ownership and validation as the Atlas store, so the demo UI
// walks the real save → list → reopen flow; the only difference is durability.
// Records live in this process and reset on restart — the staging status
// response already labels demo storage as "in-process (resets on restart)".
//
// Ownership is still conjunctive (user AND company). The demo identity is
// company-less, so company-null peers share nothing unless they are the same
// user; a token with a company can never see the demo identity's records.
// Per-owner caps keep a long demo session bounded.

import crypto from 'node:crypto';
import {
  compareWorkspaceUpdated,
  normalizeProjectPatch,
  normalizeProjectPayload,
  normalizeSetPatch,
  normalizeSetPayload,
  normalizeWorkspaceId,
  projectNotEmptyError,
  projectNotFoundError,
  serializeProject,
  serializeProjectSummary,
  serializeSet,
  serializeSetSummary,
  setHasContent,
  WORKSPACE_MAX_PROJECTS,
  WORKSPACE_MAX_SETS,
  workspaceLimitError,
  workspaceOwner,
} from './workspace.js';

function ownedBy(doc, owner) {
  return doc.ownerUserId === owner.ownerUserId && (doc.ownerCompanyId ?? null) === (owner.ownerCompanyId ?? null);
}

export function createWorkspaceDemoStore() {
  const projects = new Map(); // projectId -> doc
  const sets = new Map(); // setId -> doc

  const ownedProjects = (owner) => [...projects.values()].filter((doc) => ownedBy(doc, owner));
  const ownedSets = (owner) => [...sets.values()].filter((doc) => ownedBy(doc, owner));
  const byUpdated = (idField) => (a, b) => compareWorkspaceUpdated(a, b, idField);

  function requireOwnedProject(owner, projectId) {
    if (projectId === null) return;
    const doc = projects.get(projectId);
    if (!doc || !ownedBy(doc, owner)) throw projectNotFoundError();
  }

  return {
    // --- Projects -----------------------------------------------------------

    async listProjects({ user, summary = false }) {
      const owner = workspaceOwner(user);
      const rows = ownedProjects(owner).sort(byUpdated('projectId'));
      return summary ? rows.map(serializeProjectSummary) : rows.map(serializeProject);
    },

    async getProject({ user, id }) {
      const owner = workspaceOwner(user);
      const projectId = normalizeWorkspaceId(id);
      const doc = projects.get(projectId);
      return doc && ownedBy(doc, owner) ? serializeProject(doc) : null;
    },

    async createProject({ user, payload }) {
      const owner = workspaceOwner(user);
      const record = normalizeProjectPayload(payload);
      if (ownedProjects(owner).length >= WORKSPACE_MAX_PROJECTS) throw workspaceLimitError('project');
      const now = new Date().toISOString();
      const doc = { ...owner, projectId: crypto.randomUUID(), ...record, createdAt: now, updatedAt: now };
      projects.set(doc.projectId, doc);
      return serializeProject(doc);
    },

    async updateProject({ user, id, payload }) {
      const owner = workspaceOwner(user);
      const projectId = normalizeWorkspaceId(id);
      const patch = normalizeProjectPatch(payload);
      const doc = projects.get(projectId);
      if (!doc || !ownedBy(doc, owner)) return null;
      Object.assign(doc, patch, { updatedAt: new Date().toISOString() });
      return serializeProject(doc);
    },

    async deleteProject({ user, id }) {
      const owner = workspaceOwner(user);
      const projectId = normalizeWorkspaceId(id);
      const doc = projects.get(projectId);
      if (!doc || !ownedBy(doc, owner)) return false;
      const count = ownedSets(owner).filter((set) => set.projectId === projectId).length;
      if (count > 0) throw projectNotEmptyError(count);
      projects.delete(projectId);
      return true;
    },

    // --- Sets ---------------------------------------------------------------

    async listSets({ user, projectId: projectFilter, summary = false }) {
      const owner = workspaceOwner(user);
      let rows = ownedSets(owner);
      if (projectFilter !== undefined && projectFilter !== null && projectFilter !== '') {
        const projectId = normalizeWorkspaceId(String(projectFilter));
        rows = rows.filter((doc) => doc.projectId === projectId);
      }
      rows.sort(byUpdated('setId'));
      return summary ? rows.map(serializeSetSummary) : rows.map(serializeSet);
    },

    async getSet({ user, id }) {
      const owner = workspaceOwner(user);
      const setId = normalizeWorkspaceId(id);
      const doc = sets.get(setId);
      return doc && ownedBy(doc, owner) ? serializeSet(doc) : null;
    },

    async createSet({ user, payload }) {
      const owner = workspaceOwner(user);
      const record = normalizeSetPayload(payload);
      requireOwnedProject(owner, record.projectId);
      if (ownedSets(owner).length >= WORKSPACE_MAX_SETS) throw workspaceLimitError('set');
      const now = new Date().toISOString();
      const doc = { ...owner, setId: crypto.randomUUID(), ...record, createdAt: now, updatedAt: now };
      sets.set(doc.setId, doc);
      return serializeSet(doc);
    },

    async updateSet({ user, id, payload }) {
      const owner = workspaceOwner(user);
      const setId = normalizeWorkspaceId(id);
      const patch = normalizeSetPatch(payload);
      if (patch.projectId !== undefined) requireOwnedProject(owner, patch.projectId);
      const doc = sets.get(setId);
      if (!doc || !ownedBy(doc, owner)) return null;
      if (!setHasContent({
        rows: patch.rows !== undefined ? patch.rows : doc.rows,
        query: patch.query !== undefined ? patch.query : doc.query,
      })) {
        throw Object.assign(new Error('A saved search needs rows or a query.'), { status: 400, code: 'WORKSPACE_SET_EMPTY' });
      }
      Object.assign(doc, patch, { updatedAt: new Date().toISOString() });
      return serializeSet(doc);
    },

    async deleteSet({ user, id }) {
      const owner = workspaceOwner(user);
      const setId = normalizeWorkspaceId(id);
      const doc = sets.get(setId);
      if (!doc || !ownedBy(doc, owner)) return false;
      sets.delete(setId);
      return true;
    },
  };
}
