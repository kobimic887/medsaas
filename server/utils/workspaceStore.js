// Atlas-backed workspace store (projects + saved result sets).
//
// Every query includes BOTH the owning user and company (workspaceOwner), so a
// same-company peer or another-company user can neither read nor mutate a
// record: list omits it and get/patch/delete answer 404. A set's projectId is
// verified against the same owner filter before assignment, so foreign project
// ids are refused. Project deletion is blocked while owned sets reference it;
// the sets themselves are never touched by a project delete.
//
// Per-owner caps refuse creation with 409 instead of silently pruning saved
// work. Ordering: newest updated first, stable by id.

import crypto from 'node:crypto';
import {
  normalizeProjectPatch,
  normalizeProjectPayload,
  normalizeSetPatch,
  normalizeSetPayload,
  normalizeWorkspaceId,
  projectNotEmptyError,
  projectNotFoundError,
  serializeProject,
  serializeSet,
  WORKSPACE_MAX_PROJECTS,
  WORKSPACE_MAX_SETS,
  workspaceLimitError,
  workspaceOwner,
} from './workspace.js';

export class MongoWorkspaceStore {
  constructor(getProjects, getSets) {
    this.getProjects = getProjects;
    this.getSets = getSets;
    this.indexReady = null;
    this.ownerLocks = new Map();
  }

  // Serialise mutations for one owner inside this process so cap checks and
  // project assignments are linearizable. The db-level checks below still
  // provide compensation if another process races us.
  async withOwnerLock(owner, fn) {
    const key = JSON.stringify([owner.ownerUserId, owner.ownerCompanyId]);
    const previous = this.ownerLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.ownerLocks.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.ownerLocks.get(key) === tail) this.ownerLocks.delete(key);
    }
  }

  async collections() {
    const projects = this.getProjects();
    const sets = this.getSets();
    this.indexReady ||= Promise.all([
      projects.createIndex({ projectId: 1 }, { unique: true }),
      projects.createIndex({ ownerUserId: 1, ownerCompanyId: 1, updatedAt: -1 }),
      sets.createIndex({ setId: 1 }, { unique: true }),
      sets.createIndex({ ownerUserId: 1, ownerCompanyId: 1, updatedAt: -1 }),
      sets.createIndex({ ownerUserId: 1, ownerCompanyId: 1, projectId: 1 }),
    ]).catch((error) => { this.indexReady = null; throw error; });
    await this.indexReady;
    return { projects, sets };
  }

  async requireOwnedProject(projects, owner, projectId) {
    if (projectId === null) return;
    const found = await projects.findOne({ ...owner, projectId }, { projection: { _id: 1 } });
    if (!found) throw projectNotFoundError();
  }

  // --- Projects -------------------------------------------------------------

  async listProjects({ user }) {
    const owner = workspaceOwner(user);
    const { projects } = await this.collections();
    const docs = await projects.find(owner).sort({ updatedAt: -1, projectId: -1 }).toArray();
    return docs.map(serializeProject);
  }

  async getProject({ user, id }) {
    const owner = workspaceOwner(user);
    const projectId = normalizeWorkspaceId(id);
    const { projects } = await this.collections();
    return serializeProject(await projects.findOne({ ...owner, projectId }));
  }

  async createProject({ user, payload }) {
    const owner = workspaceOwner(user);
    const record = normalizeProjectPayload(payload);
    return this.withOwnerLock(owner, async () => {
      const { projects } = await this.collections();
      if (await projects.countDocuments(owner) >= WORKSPACE_MAX_PROJECTS) throw workspaceLimitError('project');
      const now = new Date().toISOString();
      const doc = {
        ...owner,
        projectId: crypto.randomUUID(),
        ...record,
        createdAt: now,
        updatedAt: now,
      };
      await projects.insertOne(doc);
      return serializeProject(doc);
    });
  }

  async updateProject({ user, id, payload }) {
    const owner = workspaceOwner(user);
    const projectId = normalizeWorkspaceId(id);
    const patch = normalizeProjectPatch(payload);
    return this.withOwnerLock(owner, async () => {
      const { projects } = await this.collections();
      const doc = await projects.findOneAndUpdate(
        { ...owner, projectId },
        { $set: { ...patch, updatedAt: new Date().toISOString() } },
        { returnDocument: 'after' }
      );
      return serializeProject(doc);
    });
  }

  async deleteProject({ user, id }) {
    const owner = workspaceOwner(user);
    const projectId = normalizeWorkspaceId(id);
    return this.withOwnerLock(owner, async () => {
      const { projects, sets } = await this.collections();
      const existing = await projects.findOne({ ...owner, projectId }, { projection: { _id: 1 } });
      if (!existing) return false;
      const count = await sets.countDocuments({ ...owner, projectId });
      if (count > 0) throw projectNotEmptyError(count);
      const removed = await projects.findOneAndDelete({ ...owner, projectId });
      if (!removed) return false;
      // A set can be created or assigned after the count and before/after this
      // delete (from another process). Put the project back rather than leave a
      // dangling projectId.
      const after = await sets.countDocuments({ ...owner, projectId });
      if (after > 0) {
        const { _id, ...restored } = removed;
        await projects.updateOne(
          { ...owner, projectId },
          { $setOnInsert: restored },
          { upsert: true }
        );
        throw projectNotEmptyError(after);
      }
      return true;
    });
  }

  // --- Sets -----------------------------------------------------------------

  async listSets({ user, projectId: projectFilter }) {
    const owner = workspaceOwner(user);
    const filter = { ...owner };
    if (projectFilter !== undefined && projectFilter !== null && projectFilter !== '') {
      filter.projectId = normalizeWorkspaceId(String(projectFilter));
    }
    const { sets } = await this.collections();
    const docs = await sets.find(filter).sort({ updatedAt: -1, setId: -1 }).toArray();
    return docs.map(serializeSet);
  }

  async getSet({ user, id }) {
    const owner = workspaceOwner(user);
    const setId = normalizeWorkspaceId(id);
    const { sets } = await this.collections();
    return serializeSet(await sets.findOne({ ...owner, setId }));
  }

  async createSet({ user, payload }) {
    const owner = workspaceOwner(user);
    const record = normalizeSetPayload(payload);
    return this.withOwnerLock(owner, async () => {
      const { projects, sets } = await this.collections();
      await this.requireOwnedProject(projects, owner, record.projectId);
      if (await sets.countDocuments(owner) >= WORKSPACE_MAX_SETS) throw workspaceLimitError('set');
      const now = new Date().toISOString();
      const doc = {
        ...owner,
        setId: crypto.randomUUID(),
        ...record,
        createdAt: now,
        updatedAt: now,
      };
      await sets.insertOne(doc);
      if (record.projectId !== null) {
        // The project may have been deleted between the ownership check and the
        // insert by another process (deleteProject compensates in the other order).
        const stillThere = await projects.findOne(
          { ...owner, projectId: record.projectId },
          { projection: { _id: 1 } }
        );
        if (!stillThere) {
          await sets.deleteOne({ ...owner, setId: doc.setId });
          throw projectNotFoundError();
        }
      }
      return serializeSet(doc);
    });
  }

  async updateSet({ user, id, payload }) {
    const owner = workspaceOwner(user);
    const setId = normalizeWorkspaceId(id);
    const patch = normalizeSetPatch(payload);
    return this.withOwnerLock(owner, async () => {
      const { projects, sets } = await this.collections();
      if (patch.projectId !== undefined) await this.requireOwnedProject(projects, owner, patch.projectId);

      // Enforce "rows or query" in the update filter so two concurrent PATCHes
      // (even from different processes) cannot each pass a stale read and leave
      // the set with neither.
      const rowsPatched = patch.rows !== undefined;
      const queryPatched = patch.query !== undefined;
      const keepsRows = rowsPatched && patch.rows.length > 0;
      const keepsQuery = queryPatched && Object.keys(patch.query).length > 0;
      const filter = { ...owner, setId };
      if (!keepsRows && !keepsQuery) {
        if (rowsPatched && queryPatched) {
          const exists = await sets.findOne({ ...owner, setId }, { projection: { _id: 1 } });
          if (!exists) return null;
          throw Object.assign(new Error('A saved search needs rows or a query.'), { status: 400, code: 'WORKSPACE_SET_EMPTY' });
        }
        if (rowsPatched) {
          // Rows become empty: the existing query must stay non-empty.
          filter.$expr = { $gt: [{ $size: { $objectToArray: { $ifNull: ['$query', {}] } } }, 0] };
        } else if (queryPatched) {
          // Query becomes empty: the existing rows must stay non-empty.
          filter['rows.0'] = { $exists: true };
        }
      }

      const updatedAt = new Date().toISOString();
      const before = await sets.findOneAndUpdate(
        filter,
        { $set: { ...patch, updatedAt } },
        { returnDocument: 'before' }
      );
      if (!before) {
        const exists = await sets.findOne({ ...owner, setId }, { projection: { _id: 1 } });
        if (!exists) return null;
        throw Object.assign(new Error('A saved search needs rows or a query.'), { status: 400, code: 'WORKSPACE_SET_EMPTY' });
      }
      if (patch.projectId !== undefined && patch.projectId !== null) {
        const target = patch.projectId;
        const found = await projects.findOne({ ...owner, projectId: target }, { projection: { _id: 1 } });
        if (!found) {
          // Project deletion raced the assignment; restore the prior owner link
          // (or clear it) instead of persisting an id that no longer resolves.
          const restoreTo = before.projectId && before.projectId !== target ? before.projectId : null;
          await sets.updateOne(
            { ...owner, setId, projectId: target },
            { $set: { projectId: restoreTo } }
          );
          throw projectNotFoundError();
        }
      }
      return serializeSet({ ...before, ...patch, updatedAt });
    });
  }

  async deleteSet({ user, id }) {
    const owner = workspaceOwner(user);
    const setId = normalizeWorkspaceId(id);
    return this.withOwnerLock(owner, async () => {
      const { sets } = await this.collections();
      const result = await sets.deleteOne({ ...owner, setId });
      return result.deletedCount === 1;
    });
  }
}
