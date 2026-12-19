// Workspace routes: /api/workspace/projects and /api/workspace/sets.
//
// Contract (server-owned; the client renders exactly this):
//   GET    /projects        -> { projects: Project[] }        (?summary=1 for compact items)
//   POST   /projects        -> 201 { project: Project }
//   GET    /projects/:id    -> { project: Project } | 404
//   PATCH  /projects/:id    -> { project: Project } | 404
//   DELETE /projects/:id    -> { ok: true } | 404 | 409 (sets still reference it)
//   GET    /sets            -> { sets: Set[] }        (?projectId= filter, ?summary=1)
//   POST   /sets            -> 201 { set: Set }
//   GET    /sets/:id        -> { set: Set } | 404
//   PATCH  /sets/:id        -> { set: Set } | 404
//   DELETE /sets/:id        -> { ok: true } | 404
//
// Summary lists return the same collection keys ({projects}/{sets}) with compact
// items: no links, rows, query or rowChecks. A set summary carries id, name,
// note, projectId, createdAt, updatedAt, rowCount, hasQuery and up to 20 stored
// display codes (rowLabels). The full endpoints are unchanged.
//
// Status contract (pyxis-api-route): validation 400, missing/foreign 404,
// conflicts 409, storage 503 — never 401 for authorization. Authentication
// middleware supplies req.user; the store applies the user+company owner
// filter to every read and write.

import express from 'express';

function sendError(res, error) {
  if (error?.status) {
    const body = { error: error.message, code: error.code };
    if (Number.isInteger(error.sets)) body.sets = error.sets;
    return res.status(error.status).json(body);
  }
  // Database errors can contain query structures; never log or relay them.
  res.status(503).json({ error: 'Workspace storage is temporarily unavailable.', code: 'WORKSPACE_UNAVAILABLE' });
}

// `?summary=1` (or `?summary=true`) asks for compact list items. Any other
// value keeps the full contract.
const wantsSummary = (value) => value === '1' || value === 'true';

export function createWorkspaceRouter({ store, middleware = [] }) {
  const router = express.Router();
  router.use(...middleware);
  const handle = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (error) { sendError(res, error); }
  };

  // --- Projects -------------------------------------------------------------

  router.get('/projects', handle(async (req, res) => {
    res.json({
      projects: await store.listProjects({
        user: req.user,
        summary: wantsSummary(req.query.summary),
      }),
    });
  }));

  router.post('/projects', handle(async (req, res) => {
    res.status(201).json({ project: await store.createProject({ user: req.user, payload: req.body }) });
  }));

  router.get('/projects/:id', handle(async (req, res) => {
    const project = await store.getProject({ user: req.user, id: req.params.id });
    if (!project) return res.status(404).json({ error: 'Project not found.' });
    res.json({ project });
  }));

  router.patch('/projects/:id', handle(async (req, res) => {
    const project = await store.updateProject({ user: req.user, id: req.params.id, payload: req.body });
    if (!project) return res.status(404).json({ error: 'Project not found.' });
    res.json({ project });
  }));

  router.delete('/projects/:id', handle(async (req, res) => {
    if (!await store.deleteProject({ user: req.user, id: req.params.id })) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    res.json({ ok: true });
  }));

  // --- Saved result sets ----------------------------------------------------

  router.get('/sets', handle(async (req, res) => {
    res.json({
      sets: await store.listSets({
        user: req.user,
        projectId: req.query.projectId,
        summary: wantsSummary(req.query.summary),
      }),
    });
  }));

  router.post('/sets', handle(async (req, res) => {
    res.status(201).json({ set: await store.createSet({ user: req.user, payload: req.body }) });
  }));

  router.get('/sets/:id', handle(async (req, res) => {
    const set = await store.getSet({ user: req.user, id: req.params.id });
    if (!set) return res.status(404).json({ error: 'Saved search not found.' });
    res.json({ set });
  }));

  router.patch('/sets/:id', handle(async (req, res) => {
    const set = await store.updateSet({ user: req.user, id: req.params.id, payload: req.body });
    if (!set) return res.status(404).json({ error: 'Saved search not found.' });
    res.json({ set });
  }));

  router.delete('/sets/:id', handle(async (req, res) => {
    if (!await store.deleteSet({ user: req.user, id: req.params.id })) {
      return res.status(404).json({ error: 'Saved search not found.' });
    }
    res.json({ ok: true });
  }));

  return router;
}
