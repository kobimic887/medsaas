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
//
// Production and full staging share Atlas, so two application processes write
// the same owner records. Cap checks and project links are read-then-write
// invariants; an in-process lock cannot serialize those. When the deployment
// supports transactions (replica set or mongos, as Atlas does) every mutating
// operation runs in a session that first bumps one per-owner guard document.
// Two transactions touching the same guard conflict, so writes for one owner
// are serialized across processes (the "materialize the conflict" pattern) and
// a failed project move aborts instead of leaving a partial patch.
//
// The mode is detected from the deployment, never assumed: a standalone mongod
// (the ephemeral unit-test server, or a local dev database) keeps the previous
// single-document compensation path and reports itself as such. A transaction
// error is never swallowed to retry without a transaction.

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
  serializeProjectSummary,
  serializeSet,
  serializeSetSummary,
  WORKSPACE_MAX_PROJECTS,
  WORKSPACE_MAX_SETS,
  WORKSPACE_SUMMARY_ROW_LABELS,
  workspaceLimitError,
  workspaceOwner,
} from './workspace.js';

// Index specs are exported so the regression tests can build the exact
// production indexes and measure the queries before/after.
//
// The tie-break id is part of the sort key (`updatedAt` desc, then id desc), so
// the compound index serves list order without a blocking SORT. The project
// index serves `GET /sets?projectId=` with the same order. The older shorter
// indexes that a deployed cluster already has are prefixes of these; they are
// left in place (non-destructive) and are still valid, just redundant.
export const WORKSPACE_PROJECT_INDEXES = [
  { key: { projectId: 1 }, options: { unique: true } },
  { key: { ownerUserId: 1, ownerCompanyId: 1, updatedAt: -1, projectId: -1 }, options: {} },
];

export const WORKSPACE_SET_INDEXES = [
  { key: { setId: 1 }, options: { unique: true } },
  { key: { ownerUserId: 1, ownerCompanyId: 1, updatedAt: -1, setId: -1 }, options: {} },
  { key: { ownerUserId: 1, ownerCompanyId: 1, projectId: 1, updatedAt: -1, setId: -1 }, options: {} },
];

export const WORKSPACE_GUARD_COLLECTION = 'workspace_guards';

// Summary list projection: everything the compact list needs and nothing else.
// `rows` (up to 500 identities) and `query` (up to 20 KB, including rowChecks)
// never leave the database. Computed fields use aggregation expressions so the
// database, not the application, does the counting.
const PROJECT_SUMMARY_PROJECTION = {
  _id: 0,
  projectId: 1,
  name: 1,
  note: 1,
  createdAt: 1,
  updatedAt: 1,
};

const SET_SUMMARY_PROJECTION = {
  _id: 0,
  setId: 1,
  name: 1,
  note: 1,
  projectId: 1,
  createdAt: 1,
  updatedAt: 1,
  rowCount: { $cond: [{ $isArray: '$rows' }, { $size: '$rows' }, 0] },
  hasQuery: {
    $cond: [
      { $eq: [{ $type: '$query' }, 'object'] },
      { $gt: [{ $size: { $objectToArray: '$query' } }, 0] },
      false,
    ],
  },
  // Display codes are stored chunked in query.rowLabels. Flatten one level (or
  // accept a legacy flat array), keep strings only, and return the first 20.
  // Require query to be an object so an array-shaped legacy query cannot emit
  // labels while hasQuery is false; malformed shapes degrade to [].
  rowLabels: {
    $slice: [
      {
        $filter: {
          input: {
            $cond: [
              {
                $and: [
                  { $eq: [{ $type: '$query' }, 'object'] },
                  { $isArray: '$query.rowLabels' },
                ],
              },
              {
                $reduce: {
                  input: '$query.rowLabels',
                  initialValue: [],
                  in: {
                    $concatArrays: [
                      '$$value',
                      { $cond: [{ $isArray: '$$this' }, '$$this', ['$$this']] },
                    ],
                  },
                },
              },
              [],
            ],
          },
          as: 'label',
          cond: {
            $and: [
              { $eq: [{ $type: '$$label' }, 'string'] },
              { $ne: ['$$label', ''] },
            ],
          },
        },
      },
      WORKSPACE_SUMMARY_ROW_LABELS,
    ],
  },
};

const MAX_KNOWN_GUARDS = 5000;
const GUARD_MISSING = Symbol('WORKSPACE_GUARD_MISSING');
const ownerKey = (owner) => JSON.stringify([owner.ownerUserId, owner.ownerCompanyId ?? null]);

export class MongoWorkspaceStore {
  constructor(getProjects, getSets, options = {}) {
    this.getProjects = getProjects;
    this.getSets = getSets;
    this.getClient = typeof options.getClient === 'function' ? options.getClient : null;
    // Keep workspace_guards in the same application database as workspace_projects
    // so least-privilege Atlas roles scoped to one DB need no cross-DB rights.
    this.getGuards = typeof options.getGuards === 'function'
      ? options.getGuards
      : this.getClient
        ? () => this.getClient().db(this.getProjects()?.dbName).collection(WORKSPACE_GUARD_COLLECTION)
        : null;
    this.indexReady = null;
    this.ownerLocks = new Map();
    this.knownGuards = new Set();
    this.capability = null;
    this.mode = null;
  }

  // Serialise mutations for one owner inside this process so cap checks and
  // project assignments are linearizable. In transaction mode this also keeps
  // same-process requests from needlessly conflicting on the owner guard; it is
  // not what makes cross-process writes safe.
  async withOwnerLock(owner, fn) {
    const key = ownerKey(owner);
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
      ...WORKSPACE_PROJECT_INDEXES.map(({ key, options }) => projects.createIndex(key, options)),
      ...WORKSPACE_SET_INDEXES.map(({ key, options }) => sets.createIndex(key, options)),
    ]).catch((error) => { this.indexReady = null; throw error; });
    await this.indexReady;
    return { projects, sets };
  }

  // Detect once whether this deployment can run multi-document transactions.
  // Inspect the driver's SDAM topology description first (zero extra DB commands
  // and zero admin-DB privilege assumptions); fall back to `hello` on the
  // application database itself if topology metadata is unavailable.
  async transactionMode() {
    this.capability ||= (async () => {
      if (!this.getClient || !this.getGuards) return 'single-document';
      const client = this.getClient();
      const desc = client?.topology?.description;
      if (desc?.type) {
        if (
          desc.type === 'ReplicaSetWithPrimary' ||
          desc.type === 'ReplicaSetNoPrimary' ||
          desc.type === 'Sharded' ||
          desc.type === 'LoadBalanced'
        ) {
          return 'transactions';
        }
        if (desc.type === 'Single' && desc.servers?.size > 0) {
          const types = [...desc.servers.values()].map((server) => server?.type);
          if (types.some((type) => type === 'RSPrimary' || type === 'RSSecondary' || type === 'Mongos' || type === 'LoadBalancer')) {
            return 'transactions';
          }
          if (types.every((type) => type === 'Standalone')) {
            return 'single-document';
          }
        }
      }
      const dbName = this.getProjects()?.dbName;
      const hello = await client.db(dbName).command({ hello: 1 });
      const supported = Boolean(hello?.setName) || hello?.msg === 'isdbgrid' || Boolean(hello?.serviceId);
      return supported ? 'transactions' : 'single-document';
    })().catch((error) => { this.capability = null; throw error; });
    const mode = await this.capability;
    if (this.mode !== mode) {
      this.mode = mode;
      // A configured client that cannot transact is a deployment fact the
      // operator should see; the weaker path must not look like the real one.
      if (mode === 'single-document' && this.getClient) {
        console.warn('[workspace] Mongo deployment is standalone: workspace writes use single-document compensation, not cross-process transactions.');
      }
    }
    return mode;
  }

  /** Await index setup + capability detection. Returns 'transactions' or 'single-document'. */
  async ready() {
    await this.collections();
    return this.transactionMode();
  }

  rememberGuard(key) {
    if (this.knownGuards.size >= MAX_KNOWN_GUARDS) this.knownGuards.clear();
    this.knownGuards.add(key);
  }

  // A guard document per owner exists before the transaction starts so the
  // transactional bump below never needs an upsert (concurrent transactional
  // upserts can surface as a duplicate-key error instead of a write conflict).
  async ensureGuard(key, owner) {
    const guards = this.getGuards();
    const update = {
      $setOnInsert: {
        ownerUserId: owner.ownerUserId,
        ownerCompanyId: owner.ownerCompanyId ?? null,
        createdAt: new Date().toISOString(),
      },
    };
    try {
      await guards.updateOne({ _id: key }, update, { upsert: true, writeConcern: { w: 'majority' } });
    } catch (error) {
      // Another process created the same guard concurrently; wait for that
      // commit with a second majority-acknowledged update before opening a
      // snapshot transaction that expects the guard document to exist.
      if (error?.code !== 11000) throw error;
      await guards.updateOne({ _id: key }, update, { upsert: true, writeConcern: { w: 'majority' } });
    }
    this.rememberGuard(key);
  }

  // Execute one owner write inside a snapshot transaction (when supported) that
  // first bumps the per-owner guard document. Concurrent writers for the same
  // owner conflict on that document and retry with a fresh snapshot, preventing
  // write skew across processes. Never downgrades on transaction failure.
  async runOwnerTransaction(owner, fn) {
    // Index creation cannot run inside a transaction; finish it first.
    await this.collections();
    const mode = await this.transactionMode();
    if (mode !== 'transactions') return fn(null);
    const key = ownerKey(owner);
    if (!this.knownGuards.has(key)) await this.ensureGuard(key, owner);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = this.getClient().startSession();
      try {
        return await session.withTransaction(async () => {
          const guards = this.getGuards();
          const touched = await guards.updateOne(
            { _id: key },
            { $inc: { version: 1 }, $set: { touchedAt: new Date().toISOString() } },
            { session }
          );
          if (touched.matchedCount !== 1) {
            throw Object.assign(new Error('Workspace owner guard is missing.'), { [GUARD_MISSING]: true });
          }
          return fn(session);
        }, {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
        });
      } catch (error) {
        if (error?.[GUARD_MISSING] && attempt === 0) {
          this.knownGuards.delete(key);
          await this.ensureGuard(key, owner);
          continue;
        }
        throw error;
      } finally {
        await session.endSession();
      }
    }
  }

  // Run a mutating operation for one owner, serialized in-process and (in
  // transaction mode) across processes via the owner guard document.
  async withOwnerWrite(owner, fn) {
    return this.withOwnerLock(owner, () => this.runOwnerTransaction(owner, fn));
  }

  async requireOwnedProject(projects, owner, projectId, session = null) {
    if (projectId === null || projectId === undefined) return;
    const found = await projects.findOne(
      { ...owner, projectId },
      session ? { projection: { _id: 1 }, session } : { projection: { _id: 1 } }
    );
    if (!found) throw projectNotFoundError();
  }

  // --- Projects -------------------------------------------------------------

  async listProjects({ user, summary = false }) {
    const owner = workspaceOwner(user);
    const { projects } = await this.collections();
    const cursor = projects.find(
      owner,
      summary ? { projection: PROJECT_SUMMARY_PROJECTION } : {}
    );
    const docs = await cursor.sort({ updatedAt: -1, projectId: -1 }).toArray();
    return summary ? docs.map(serializeProjectSummary) : docs.map(serializeProject);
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
    return this.withOwnerWrite(owner, async (session) => {
      const { projects } = await this.collections();
      const count = await projects.countDocuments(owner, session ? { session } : {});
      if (count >= WORKSPACE_MAX_PROJECTS) throw workspaceLimitError('project');
      const now = new Date().toISOString();
      const doc = {
        ...owner,
        projectId: crypto.randomUUID(),
        ...record,
        createdAt: now,
        updatedAt: now,
      };
      await projects.insertOne(doc, session ? { session } : {});
      return serializeProject(doc);
    });
  }

  async updateProject({ user, id, payload }) {
    const owner = workspaceOwner(user);
    const projectId = normalizeWorkspaceId(id);
    const patch = normalizeProjectPatch(payload);
    const { projects } = await this.collections();
    const doc = await projects.findOneAndUpdate(
      { ...owner, projectId },
      { $set: { ...patch, updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' }
    );
    return serializeProject(doc);
  }

  async deleteProject({ user, id }) {
    const owner = workspaceOwner(user);
    const projectId = normalizeWorkspaceId(id);
    return this.withOwnerLock(owner, async () => {
      const removed = await this.runOwnerTransaction(owner, async (session) => {
        const { projects, sets } = await this.collections();
        const existing = await projects.findOne(
          { ...owner, projectId },
          session ? { projection: { _id: 1 }, session } : { projection: { _id: 1 } }
        );
        if (!existing) return null;
        const count = await sets.countDocuments({ ...owner, projectId }, session ? { session } : {});
        if (count > 0) throw projectNotEmptyError(count);
        return projects.findOneAndDelete(
          { ...owner, projectId },
          session ? { session } : {}
        );
      });
      if (!removed) return false;
      // A writer from an older non-transactional process/version can still assign
      // a set after the count during a rolling deploy (transaction mode serializes
      // new writers, and this post-commit check restores the project rather than
      // leave a dangling projectId). Keeping it inside the owner lock prevents a
      // same-process write from interleaving between delete and restore.
      const { sets } = await this.collections();
      const after = await sets.countDocuments({ ...owner, projectId });
      if (after > 0) {
        await this.restoreProject(owner, removed);
        throw projectNotEmptyError(after);
      }
      return true;
    });
  }

  async restoreProject(owner, removed) {
    const { projects } = await this.collections();
    const { _id, ...restored } = removed;
    await projects.updateOne(
      { ...owner, projectId: restored.projectId },
      { $setOnInsert: restored },
      { upsert: true }
    );
  }

  // --- Sets -----------------------------------------------------------------

  async listSets({ user, projectId: projectFilter, summary = false }) {
    const owner = workspaceOwner(user);
    const filter = { ...owner };
    if (projectFilter !== undefined && projectFilter !== null && projectFilter !== '') {
      filter.projectId = normalizeWorkspaceId(String(projectFilter));
    }
    const { sets } = await this.collections();
    const cursor = sets.find(filter, summary ? { projection: SET_SUMMARY_PROJECTION } : {});
    const docs = await cursor.sort({ updatedAt: -1, setId: -1 }).toArray();
    return summary ? docs.map(serializeSetSummary) : docs.map(serializeSet);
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
    return this.withOwnerWrite(owner, async (session) => {
      const { projects, sets } = await this.collections();
      await this.requireOwnedProject(projects, owner, record.projectId, session);
      const count = await sets.countDocuments(owner, session ? { session } : {});
      if (count >= WORKSPACE_MAX_SETS) throw workspaceLimitError('set');
      const now = new Date().toISOString();
      const doc = {
        ...owner,
        setId: crypto.randomUUID(),
        ...record,
        createdAt: now,
        updatedAt: now,
      };
      await sets.insertOne(doc, session ? { session } : {});
      if (!session && record.projectId !== null) {
        // Single-document mode: the project may have been deleted between the
        // ownership check and the insert by another process. Remove the set
        // rather than leave a dangling link. Transaction mode is serialized by
        // the owner guard, and deleteProject re-checks after commit.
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
    return this.withOwnerWrite(owner, async (session) => {
      const { projects, sets } = await this.collections();
      // Verify the target project BEFORE writing, so a move to a project that
      // is already gone cannot apply the name/note part of the patch first.
      if (patch.projectId !== undefined) {
        await this.requireOwnedProject(projects, owner, patch.projectId, session);
      }

      // Enforce "rows or query" in the update filter so two concurrent PATCHes
      // (even from different processes in single-document mode) cannot each
      // pass a stale read and leave the set with neither.
      const rowsPatched = patch.rows !== undefined;
      const queryPatched = patch.query !== undefined;
      const keepsRows = rowsPatched && patch.rows.length > 0;
      const keepsQuery = queryPatched && Object.keys(patch.query).length > 0;
      const filter = { ...owner, setId };
      if (!keepsRows && !keepsQuery) {
        if (rowsPatched && queryPatched) {
          const exists = await sets.findOne(
            { ...owner, setId },
            session ? { projection: { _id: 1 }, session } : { projection: { _id: 1 } }
          );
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
        session ? { returnDocument: 'before', session } : { returnDocument: 'before' }
      );
      if (!before) {
        const exists = await sets.findOne(
          { ...owner, setId },
          session ? { projection: { _id: 1 }, session } : { projection: { _id: 1 } }
        );
        if (!exists) return null;
        throw Object.assign(new Error('A saved search needs rows or a query.'), { status: 400, code: 'WORKSPACE_SET_EMPTY' });
      }
      if (!session && patch.projectId !== undefined && patch.projectId !== null) {
        const found = await projects.findOne(
          { ...owner, projectId: patch.projectId },
          { projection: { _id: 1 } }
        );
        if (!found) {
          // Single-document mode: project deletion raced the assignment.
          // Restore every patched field, not just projectId, so a failed move
          // never leaves the new name/note/rows behind.
          await sets.updateOne(
            { ...owner, setId },
            { $set: restorePatchedFields(before, patch) }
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
    const { sets } = await this.collections();
    const result = await sets.deleteOne({ ...owner, setId });
    return result.deletedCount === 1;
  }
}

// Values of the patched fields as they were before the failed update. Every
// field the store writes is present on its own documents; legacy documents may
// miss one, so fall back to the field's empty representation.
function restorePatchedFields(before, patch) {
  const restored = {};
  for (const key of Object.keys(patch)) {
    if (before[key] !== undefined) {
      restored[key] = before[key];
    } else if (key === 'rows') {
      restored[key] = [];
    } else if (key === 'query') {
      restored[key] = {};
    } else if (key === 'projectId') {
      restored[key] = null;
    } else {
      restored[key] = '';
    }
  }
  restored.updatedAt = before.updatedAt;
  return restored;
}
