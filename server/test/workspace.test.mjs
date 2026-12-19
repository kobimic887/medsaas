// Workspace projects + saved result sets against ephemeral Mongo (never Atlas)
// and the in-process demo store: contract shapes, status codes, strict
// user+company ownership, validation and bounded records.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createWorkspaceRouter } from '../routes/workspace.js';
import {
  compareWorkspaceUpdated,
  WORKSPACE_LINKS_MAX,
  WORKSPACE_MAX_PROJECTS,
  WORKSPACE_MAX_SETS,
  WORKSPACE_NAME_MAX,
  WORKSPACE_NOTE_MAX,
  WORKSPACE_ROWS_MAX,
} from '../utils/workspace.js';
import { createWorkspaceDemoStore } from '../utils/workspaceDemoStore.js';
import { MongoWorkspaceStore } from '../utils/workspaceStore.js';

const memory = await MongoMemoryServer.create();
const mongo = await new MongoClient(memory.getUri('workspace_test')).connect();
const projectsCol = mongo.db().collection('workspace_projects');
const setsCol = mongo.db().collection('workspace_sets');
const store = new MongoWorkspaceStore(() => projectsCol, () => setsCol);

const users = {
  alice: { userId: 'u-alice', username: 'alice', companyId: 'c-1' },
  bob: { userId: 'u-bob', username: 'bob', companyId: 'c-1' }, // same company, other user
  aliceOtherCompany: { userId: 'u-alice', username: 'alice', companyId: 'c-2' },
  lone: { userId: 'u-lone', username: 'lone', companyId: null },
};

function makeApp(workspaceStore) {
  const app = express();
  app.use(express.json());
  // Stand-in for authenticateToken + requireActiveUser: the test names the caller.
  const auth = (req, res, next) => {
    const user = users[req.get('x-test-user')];
    if (!user) return res.status(401).json({ error: 'no session' });
    req.user = user;
    next();
  };
  app.use('/api/workspace', createWorkspaceRouter({ store: workspaceStore, middleware: [auth] }));
  return app;
}

const app = makeApp(store);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/api/workspace`;

const call = (user, method, path = '', body) => fetch(`${base}${path}`, {
  method,
  headers: { 'x-test-user': user, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body !== undefined ? JSON.stringify(body) : undefined,
}).then(async (response) => ({ status: response.status, body: await response.json() }));

let passed = 0;
const check = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`  PASS ${name}`);
};
const iso = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

const validProject = () => ({
  name: '  Kinase panel  ',
  note: 'Follow-up compounds for the kinase project.',
  links: [
    { label: 'Protocol', url: 'https://example.org/protocol.pdf' },
    { label: 'Last results', url: '/dashboard/controlpanel?search=kinase' },
  ],
});

const validSet = (projectId = null) => ({
  name: 'Kinase hits',
  note: 'Top rows from Home',
  projectId,
  query: { source: 'stock', mode: 'similarity', queries: ['CC(=O)Nc1ccc(O)cc1'], threshold: 0.7 },
  rows: [
    { id: 'ASN 33727025', collection: 'stock' },
    { id: 'CCO', collection: 'open' },
    { id: 'ASN 33727025', collection: 'stock' }, // duplicate, dropped
  ],
});

try {
  console.log('Atlas-backed store (ephemeral Mongo):');
  let aliceProject;
  let aliceSet;

  await check('POST /projects returns 201 {project} with the contract shape', async () => {
    const created = await call('alice', 'POST', '/projects', { ...validProject(), price: 99, offers: [{ amount: 1 }], ownerUserId: 'u-evil' });
    assert.equal(created.status, 201);
    const p = created.body.project;
    assert.deepEqual(Object.keys(p).sort(), ['createdAt', 'id', 'links', 'name', 'note', 'updatedAt']);
    assert.equal(typeof p.id, 'string');
    assert.ok(iso(p.createdAt) && iso(p.updatedAt));
    assert.equal(p.name, 'Kinase panel'); // trimmed
    assert.equal(p.note, 'Follow-up compounds for the kinase project.');
    assert.deepEqual(p.links, validProject().links);
    // Nothing secret/extra is stored: no offers/prices, no spoofed owner.
    const raw = await projectsCol.findOne({ projectId: p.id });
    assert.equal(raw.price, undefined);
    assert.equal(raw.offers, undefined);
    assert.equal(raw.ownerUserId, 'u-alice');
    assert.equal(raw.ownerCompanyId, 'c-1');
    aliceProject = p;
  });

  await check('GET /projects returns {projects} newest first for its owner only', async () => {
    const second = await call('alice', 'POST', '/projects', { name: 'Second panel' });
    assert.equal(second.status, 201);
    assert.equal(second.body.project.note, '');
    assert.deepEqual(second.body.project.links, []);
    const list = await call('alice', 'GET', '/projects');
    assert.equal(list.status, 200);
    assert.deepEqual(Object.keys(list.body), ['projects']);
    assert.equal(list.body.projects.length, 2);
    assert.equal(list.body.projects[0].id, second.body.project.id);
    for (const user of ['bob', 'aliceOtherCompany', 'lone']) {
      assert.deepEqual((await call(user, 'GET', '/projects')).body.projects, []);
    }
  });

  await check('GET /projects/:id returns {project}; missing or foreign is 404', async () => {
    const got = await call('alice', 'GET', `/projects/${aliceProject.id}`);
    assert.equal(got.status, 200);
    assert.deepEqual(got.body.project, aliceProject);
    for (const user of ['bob', 'aliceOtherCompany', 'lone']) {
      assert.equal((await call(user, 'GET', `/projects/${aliceProject.id}`)).status, 404);
    }
    assert.equal((await call('alice', 'GET', '/projects/00000000-0000-4000-8000-000000000000')).status, 404);
    assert.equal((await call('alice', 'GET', '/projects/not-a-valid-id%21')).status, 400);
  });

  await check('PATCH /projects/:id updates allowed fields, keeps owner/createdAt', async () => {
    const patched = await call('alice', 'PATCH', `/projects/${aliceProject.id}`, {
      name: 'Renamed panel',
      note: 'Updated note',
      links: [{ label: 'Home', url: '/dashboard/simulation' }],
      ownerUserId: 'u-bob',
      price: 1,
    });
    assert.equal(patched.status, 200);
    const p = patched.body.project;
    assert.equal(p.id, aliceProject.id);
    assert.equal(p.name, 'Renamed panel');
    assert.equal(p.note, 'Updated note');
    assert.deepEqual(p.links, [{ label: 'Home', url: '/dashboard/simulation' }]);
    assert.equal(p.createdAt, aliceProject.createdAt);
    const raw = await projectsCol.findOne({ projectId: aliceProject.id });
    assert.equal(raw.ownerUserId, 'u-alice');
    assert.equal(raw.price, undefined);
    // Foreign and missing updates are 404; invalid updates are 400.
    assert.equal((await call('bob', 'PATCH', `/projects/${aliceProject.id}`, { name: 'hijack' })).status, 404);
    assert.equal((await call('aliceOtherCompany', 'PATCH', `/projects/${aliceProject.id}`, { name: 'hijack' })).status, 404);
    assert.equal((await call('alice', 'PATCH', `/projects/${aliceProject.id}`, {})).status, 400);
    assert.equal((await call('alice', 'PATCH', `/projects/${aliceProject.id}`, { unknown: 1 })).status, 400);
    aliceProject = p;
  });

  await check('project validation: name/note/links bounds and link schemes -> 400', async () => {
    const bad = [
      { name: '' },
      { name: '   ' },
      { name: 'x'.repeat(WORKSPACE_NAME_MAX + 1) },
      { name: 42 },
      { name: 'ok', note: 'x'.repeat(WORKSPACE_NOTE_MAX + 1) },
      { name: 'ok', note: { text: 'no' } },
      { name: 'ok', links: 'https://example.org' },
      { name: 'ok', links: [{ label: 'bad', url: 'http://example.org/file' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'javascript:alert(1)' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'data:text/html,hi' }] },
      { name: 'ok', links: [{ label: 'bad', url: '//evil.example/dashboard/x' }] },
      { name: 'ok', links: [{ label: 'bad', url: '/other/path' }] },
      { name: 'ok', links: [{ label: 'bad', url: '/dashboard/\\evil.example' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'https://user:pass@example.org/file' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'https://.' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'https://example.org/a\nb' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'https://evil.example\\@example.org/file' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'https:/example.org/file' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'https:///example.org/file' }] },
      { name: 'ok', links: [{ label: 'bad', url: 'https:////example.org/file' }] },
      { name: 'ok', links: [{ label: '', url: 'https://example.org/file' }] },
      { name: 'ok', links: [{ label: 'x'.repeat(121), url: 'https://example.org/file' }] },
      { name: 'ok', links: Array.from({ length: WORKSPACE_LINKS_MAX + 1 }, (_, i) => ({ label: `L${i}`, url: `https://example.org/${i}` })) },
    ];
    for (const payload of bad) {
      const response = await call('alice', 'POST', '/projects', payload);
      assert.equal(response.status, 400, JSON.stringify(payload).slice(0, 100));
      assert.notEqual(response.status, 401);
    }
    assert.equal((await call('alice', 'POST', '/projects', {})).status, 400);
    assert.equal((await call('alice', 'POST', '/projects', [])).status, 400);
    // A max-length name/note and 50 links are accepted.
    const maxed = await call('alice', 'POST', '/projects', {
      name: 'n'.repeat(WORKSPACE_NAME_MAX),
      note: 'x'.repeat(WORKSPACE_NOTE_MAX),
      links: Array.from({ length: WORKSPACE_LINKS_MAX }, (_, i) => ({ label: `L${i}`, url: `/dashboard/x/${i}` })),
    });
    assert.equal(maxed.status, 201);
    await call('alice', 'DELETE', `/projects/${maxed.body.project.id}`);
  });

  await check('POST /sets returns 201 {set}; rows are ordered, de-duplicated, and linked to an owned project', async () => {
    const created = await call('alice', 'POST', '/sets', validSet(aliceProject.id));
    assert.equal(created.status, 201);
    const s = created.body.set;
    assert.deepEqual(Object.keys(s).sort(), ['createdAt', 'id', 'name', 'note', 'projectId', 'query', 'rows', 'updatedAt']);
    assert.equal(typeof s.id, 'string');
    assert.ok(iso(s.createdAt) && iso(s.updatedAt));
    assert.equal(s.projectId, aliceProject.id);
    assert.deepEqual(s.rows, [
      { id: 'ASN 33727025', collection: 'stock' },
      { id: 'CCO', collection: 'open' },
    ]);
    aliceSet = s;
  });

  await check('empty rows is accepted when a query is present; both empty is 400', async () => {
    const queryOnly = await call('alice', 'POST', '/sets', {
      name: 'Query-only search',
      query: { source: 'multi:stock,real', mode: 'id', queries: ['ASN 1'] },
      rows: [],
    });
    assert.equal(queryOnly.status, 201);
    assert.deepEqual(queryOnly.body.set.rows, []);
    assert.equal(queryOnly.body.set.projectId, null);
    const rowsOnly = await call('alice', 'POST', '/sets', {
      name: 'Rows-only selection',
      rows: [{ id: 'X 1', collection: 'stock' }],
    });
    assert.equal(rowsOnly.status, 201);
    assert.deepEqual(rowsOnly.body.set.query, {});
    const empty = await call('alice', 'POST', '/sets', { name: 'Nothing', rows: [], query: {} });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.code, 'WORKSPACE_SET_EMPTY');
    const noQuery = await call('alice', 'POST', '/sets', { name: 'Nothing', rows: [] });
    assert.equal(noQuery.status, 400);
  });

  await check('sets reject foreign project assignments on create and patch', async () => {
    const foreignCreate = await call('bob', 'POST', '/sets', validSet(aliceProject.id));
    assert.equal(foreignCreate.status, 400);
    assert.equal(foreignCreate.body.code, 'WORKSPACE_PROJECT_NOT_FOUND');
    const otherCompanyCreate = await call('aliceOtherCompany', 'POST', '/sets', validSet(aliceProject.id));
    assert.equal(otherCompanyCreate.status, 400);
    // bob owns a set in his own scope and cannot move it into alice's project.
    const bobsProject = await call('bob', 'POST', '/projects', { name: 'Bob project' });
    const bobsSet = await call('bob', 'POST', '/sets', validSet(bobsProject.body.project.id));
    assert.equal(bobsSet.status, 201);
    const moved = await call('bob', 'PATCH', `/sets/${bobsSet.body.set.id}`, { projectId: aliceProject.id });
    assert.equal(moved.status, 400);
    assert.equal(moved.body.code, 'WORKSPACE_PROJECT_NOT_FOUND');
    assert.equal((await call('bob', 'GET', `/sets/${bobsSet.body.set.id}`)).body.set.projectId, bobsProject.body.project.id);
    // Null clears the project assignment; own project can be assigned back.
    const cleared = await call('bob', 'PATCH', `/sets/${bobsSet.body.set.id}`, { projectId: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.set.projectId, null);
    const assigned = await call('bob', 'PATCH', `/sets/${bobsSet.body.set.id}`, { projectId: bobsProject.body.project.id });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.set.projectId, bobsProject.body.project.id);
  });

  await check('rows are bounded at 500 and validated', async () => {
    const tooMany = Array.from({ length: WORKSPACE_ROWS_MAX + 1 }, (_, i) => ({ id: `ID${i}`, collection: 'stock' }));
    const rejected = await call('alice', 'POST', '/sets', { name: 'Too many', rows: tooMany, query: { q: 'x' } });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.code, 'WORKSPACE_ROWS_TOO_MANY');
    for (const rows of [
      'not-an-array',
      [{ id: '', collection: 'stock' }],
      [{ id: 'x', collection: '' }],
      [{ id: 'x', collection: 'Stock!' }],
      [{ id: 'x'.repeat(513), collection: 'stock' }],
      [{ id: 7, collection: 'stock' }],
    ]) {
      const response = await call('alice', 'POST', '/sets', { name: 'Bad rows', rows, query: { q: 'x' } });
      assert.equal(response.status, 400, JSON.stringify(rows).slice(0, 80));
    }
    // Exactly 500 rows is accepted and extra fields on rows are not stored.
    const maxRows = Array.from({ length: WORKSPACE_ROWS_MAX }, (_, i) => ({ id: `ID${i}`, collection: 'stock', price: 1 }));
    const maxed = await call('alice', 'POST', '/sets', { name: 'Max rows', rows: maxRows, query: { q: 'x' } });
    assert.equal(maxed.status, 201);
    assert.equal(maxed.body.set.rows.length, WORKSPACE_ROWS_MAX);
    assert.deepEqual(Object.keys(maxed.body.set.rows[0]).sort(), ['collection', 'id']);
    await call('alice', 'DELETE', `/sets/${maxed.body.set.id}`);
  });

  await check('saved query drops price/offer fields, refuses unsafe JSON, and is bounded', async () => {
    const created = await call('alice', 'POST', '/sets', {
      name: 'Query sanitizing',
      query: {
        source: 'stock',
        queries: ['CCO'],
        threshold: 0.8,
        nested: { ok: true, list: [1, 'two', null] },
        price: 12,
        prices: [1, 2],
        unitPrice: 3,
        minPrice: 1,
        offers: [{ code: 'X', amount: 5 }],
        total: 9,
        currency: 'USD',
        quote: true,
        checkout: { url: 'x' },
      },
      rows: [],
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.set.query, {
      source: 'stock',
      queries: ['CCO'],
      threshold: 0.8,
      nested: { ok: true, list: [1, 'two', null] },
    });
    const raw = await setsCol.findOne({ setId: created.body.set.id });
    for (const banned of ['price', 'prices', 'unitPrice', 'minPrice', 'offers', 'total', 'currency', 'quote', 'checkout']) {
      assert.equal(raw.query[banned], undefined, banned);
      assert.ok(!JSON.stringify(raw).includes(`"${banned}"`), banned);
    }
    await call('alice', 'DELETE', `/sets/${created.body.set.id}`);

    const badQueries = [
      { $gt: 1 },
      { nested: { '$where': 'sleep(1)' } },
      { 'a.b': 1 },
      JSON.parse('{"__proto__":{"polluted":true},"ok":1}'),
      JSON.parse('{"nested":{"constructor":{"prototype":{"x":1}}}}'),
      { prototype: 1 },
      { query: 'x'.repeat(2001) },
      { list: Array.from({ length: 201 }, () => 1) },
      { tooBig: 'x'.repeat(15000), more: 'y'.repeat(6000) },
      [],
      'CCO',
    ];
    for (const query of badQueries) {
      const response = await call('alice', 'POST', '/sets', { name: 'Bad query', query, rows: [] });
      assert.equal(response.status, 400, JSON.stringify(query).slice(0, 80));
    }
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    assert.equal((await call('alice', 'POST', '/sets', { name: 'Deep', query: deep, rows: [] })).status, 400);
  });

  await check('GET /sets, GET /sets/:id and PATCH /sets/:id work and stay owner-scoped', async () => {
    const list = await call('alice', 'GET', '/sets');
    assert.equal(list.status, 200);
    assert.deepEqual(Object.keys(list.body), ['sets']);
    assert.equal(list.body.sets.length, 3);
    const inProject = await call('alice', 'GET', `/sets?projectId=${encodeURIComponent(aliceProject.id)}`);
    assert.equal(inProject.body.sets.length, 1);
    assert.equal(inProject.body.sets[0].id, aliceSet.id);
    const got = await call('alice', 'GET', `/sets/${aliceSet.id}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.set.name, 'Kinase hits');

    for (const user of ['bob', 'aliceOtherCompany', 'lone']) {
      const theirs = (await call(user, 'GET', '/sets')).body.sets;
      assert.ok(!theirs.some((entry) => entry.id === aliceSet.id || entry.projectId === aliceProject.id), user);
      if (user !== 'bob') assert.deepEqual(theirs, []);
      assert.equal((await call(user, 'GET', `/sets?projectId=${encodeURIComponent(aliceProject.id)}`)).body.sets.length, 0);
      assert.equal((await call(user, 'GET', `/sets/${aliceSet.id}`)).status, 404);
      assert.equal((await call(user, 'PATCH', `/sets/${aliceSet.id}`, { name: 'hijack' })).status, 404);
      assert.equal((await call(user, 'DELETE', `/sets/${aliceSet.id}`)).status, 404);
    }
    assert.equal((await call('alice', 'GET', '/sets/00000000-0000-4000-8000-000000000000')).status, 404);

    const patched = await call('alice', 'PATCH', `/sets/${aliceSet.id}`, {
      name: '  Renamed hits  ',
      note: 'Edited',
      rows: [{ id: 'NEW 1', collection: 'real' }],
      price: 5,
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.set.name, 'Renamed hits');
    assert.equal(patched.body.set.note, 'Edited');
    assert.deepEqual(patched.body.set.rows, [{ id: 'NEW 1', collection: 'real' }]);
    assert.equal(patched.body.set.projectId, aliceProject.id);
    assert.equal(patched.body.set.createdAt, aliceSet.createdAt);
    assert.equal((await call('alice', 'PATCH', `/sets/${aliceSet.id}`, {})).status, 400);
    assert.equal((await call('alice', 'PATCH', `/sets/${aliceSet.id}`, { name: '' })).status, 400);
    // Clearing rows while the query is still present is allowed; clearing both is refused.
    const queryOnly = list.body.sets.find((entry) => entry.name === 'Query-only search');
    const clearedRows = await call('alice', 'PATCH', `/sets/${queryOnly.id}`, { rows: [] });
    assert.equal(clearedRows.status, 200);
    const emptied = await call('alice', 'PATCH', `/sets/${queryOnly.id}`, { query: {} });
    assert.equal(emptied.status, 400);
    assert.equal(emptied.body.code, 'WORKSPACE_SET_EMPTY');
    assert.deepEqual((await call('alice', 'GET', `/sets/${queryOnly.id}`)).body.set.query.source, 'multi:stock,real');
    aliceSet = patched.body.set;
  });

  await check('ordering helper matches Mongo tie-break (updated desc, id desc)', async () => {
    const same = '2026-01-01T00:00:00.000Z';
    const a = { updatedAt: same, projectId: 'a', setId: 'a' };
    const b = { updatedAt: same, projectId: 'b', setId: 'b' };
    assert.equal(compareWorkspaceUpdated(a, b, 'projectId'), 1);
    assert.equal(compareWorkspaceUpdated(b, a, 'projectId'), -1);
    assert.equal(compareWorkspaceUpdated(a, a, 'projectId'), 0);
    const newer = { updatedAt: '2026-01-02T00:00:00.000Z', projectId: 'a' };
    assert.equal(compareWorkspaceUpdated(newer, b, 'projectId'), -1);
  });

  await check('concurrent PATCHes cannot leave a saved search with neither rows nor query', async () => {
    for (let i = 0; i < 5; i += 1) {
      const created = await call('alice', 'POST', '/sets', {
        name: `Race set ${i}`,
        query: { source: 'stock', queries: ['CCO'] },
        rows: [{ id: `RACE-${i}`, collection: 'stock' }],
      });
      assert.equal(created.status, 201);
      const id = created.body.set.id;
      const [clearedRows, clearedQuery] = await Promise.all([
        call('alice', 'PATCH', `/sets/${id}`, { rows: [] }),
        call('alice', 'PATCH', `/sets/${id}`, { query: {} }),
      ]);
      assert.deepEqual([clearedRows.status, clearedQuery.status].sort(), [200, 400]);
      const final = await call('alice', 'GET', `/sets/${id}`);
      assert.equal(final.status, 200);
      assert.ok(final.body.set.rows.length > 0 || Object.keys(final.body.set.query).length > 0);
      await call('alice', 'DELETE', `/sets/${id}`);
    }
  });

  await check('concurrent project deletion and set assignment never leave a dangling projectId', async () => {
    for (let i = 0; i < 6; i += 1) {
      const project = (await call('alice', 'POST', '/projects', { name: `Delete race ${i}` })).body.project;
      const [created, deleted] = await Promise.all([
        call('alice', 'POST', '/sets', validSet(project.id)),
        call('alice', 'DELETE', `/projects/${project.id}`),
      ]);
      if (created.status === 201) {
        assert.equal(deleted.status, 409);
        assert.equal((await call('alice', 'GET', `/projects/${project.id}`)).status, 200);
        assert.equal(created.body.set.projectId, project.id);
        await call('alice', 'DELETE', `/sets/${created.body.set.id}`);
        assert.equal((await call('alice', 'DELETE', `/projects/${project.id}`)).status, 200);
      } else {
        assert.equal(created.status, 400);
        assert.equal(created.body.code, 'WORKSPACE_PROJECT_NOT_FOUND');
        assert.ok([200, 409].includes(deleted.status));
        const projectStatus = (await call('alice', 'GET', `/projects/${project.id}`)).status;
        assert.equal(projectStatus, deleted.status === 200 ? 404 : 200);
        assert.deepEqual((await call('alice', 'GET', `/sets?projectId=${encodeURIComponent(project.id)}`)).body.sets, []);
        if (projectStatus === 200) await call('alice', 'DELETE', `/projects/${project.id}`);
      }
    }

    for (let i = 0; i < 6; i += 1) {
      const project = (await call('alice', 'POST', '/projects', { name: `Assign race ${i}` })).body.project;
      const set = (await call('alice', 'POST', '/sets', { name: `Assign race set ${i}`, query: { q: 'x' }, rows: [] })).body.set;
      const [assigned, deleted] = await Promise.all([
        call('alice', 'PATCH', `/sets/${set.id}`, { projectId: project.id }),
        call('alice', 'DELETE', `/projects/${project.id}`),
      ]);
      const projectStatus = (await call('alice', 'GET', `/projects/${project.id}`)).status;
      const setAfter = await call('alice', 'GET', `/sets/${set.id}`);
      assert.equal(setAfter.status, 200);
      if (assigned.status === 200) {
        assert.equal(deleted.status, 409);
        assert.equal(projectStatus, 200);
        assert.equal(setAfter.body.set.projectId, project.id);
      } else {
        assert.equal(assigned.status, 400);
        assert.equal(assigned.body.code, 'WORKSPACE_PROJECT_NOT_FOUND');
        assert.ok([200, 409].includes(deleted.status));
        assert.equal(projectStatus, deleted.status === 200 ? 404 : 200);
        assert.equal(setAfter.body.set.projectId, null);
      }
      await call('alice', 'DELETE', `/sets/${set.id}`);
      if (projectStatus === 200) assert.equal((await call('alice', 'DELETE', `/projects/${project.id}`)).status, 200);
    }
  });

  await check('a project with sets cannot be deleted; sets survive and delete order matters', async () => {
    const blocked = await call('alice', 'DELETE', `/projects/${aliceProject.id}`);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'WORKSPACE_PROJECT_NOT_EMPTY');
    assert.equal(blocked.body.sets, 1);
    assert.equal((await call('alice', 'GET', `/projects/${aliceProject.id}`)).status, 200);
    assert.equal((await call('alice', 'GET', `/sets/${aliceSet.id}`)).status, 200);

    const removed = await call('alice', 'DELETE', `/sets/${aliceSet.id}`);
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { ok: true });
    assert.equal((await call('alice', 'GET', `/sets/${aliceSet.id}`)).status, 404);
    assert.equal((await call('alice', 'DELETE', `/sets/${aliceSet.id}`)).status, 404);

    const deleted = await call('alice', 'DELETE', `/projects/${aliceProject.id}`);
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { ok: true });
    assert.equal((await call('alice', 'GET', `/projects/${aliceProject.id}`)).status, 404);
    assert.equal((await call('alice', 'DELETE', `/projects/${aliceProject.id}`)).status, 404);
    assert.equal((await call('bob', 'DELETE', `/projects/${aliceProject.id}`)).status, 404);
  });

  await check('per-owner caps refuse creation with 409 instead of deleting saved work', async () => {
    const projectDocs = Array.from({ length: WORKSPACE_MAX_PROJECTS }, (_, i) => ({
      ownerUserId: 'u-cap', ownerCompanyId: 'c-cap', projectId: `proj-${i}`, name: `P${i}`, note: '', links: [],
      createdAt: new Date(2026, 0, 1).toISOString(), updatedAt: new Date(2026, 0, 1).toISOString(),
    }));
    await projectsCol.insertMany(projectDocs);
    const cappedUser = { userId: 'u-cap', username: 'cap', companyId: 'c-cap' };
    const demoApp = express();
    demoApp.use(express.json());
    demoApp.use('/api/workspace', createWorkspaceRouter({
      store,
      middleware: [(req, _res, next) => { req.user = cappedUser; next(); }],
    }));
    const capServer = demoApp.listen(0, '127.0.0.1');
    await once(capServer, 'listening');
    const capCall = (method, path, body) => fetch(`http://127.0.0.1:${capServer.address().port}/api/workspace${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (response) => ({ status: response.status, body: await response.json() }));
    const over = await capCall('POST', '/projects', { name: 'One too many' });
    capServer.close();
    assert.equal(over.status, 409);
    assert.equal(over.body.code, 'WORKSPACE_LIMIT_REACHED');
    assert.equal(await projectsCol.countDocuments({ ownerUserId: 'u-cap' }), WORKSPACE_MAX_PROJECTS);

    const setDocs = Array.from({ length: WORKSPACE_MAX_SETS }, (_, i) => ({
      ownerUserId: 'u-cap2', ownerCompanyId: 'c-cap2', setId: `set-${i}`, name: `S${i}`, note: '',
      projectId: null, query: { q: 'x' }, rows: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }));
    await setsCol.insertMany(setDocs);
    const demoApp2 = express();
    demoApp2.use(express.json());
    demoApp2.use('/api/workspace', createWorkspaceRouter({
      store,
      middleware: [(req, _res, next) => { req.user = { userId: 'u-cap2', username: 'cap2', companyId: 'c-cap2' }; next(); }],
    }));
    const capServer2 = demoApp2.listen(0, '127.0.0.1');
    await once(capServer2, 'listening');
    const overSet = await fetch(`http://127.0.0.1:${capServer2.address().port}/api/workspace/sets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'One too many', query: { q: 'x' } }),
    }).then(async (response) => ({ status: response.status, body: await response.json() }));
    capServer2.close();
    assert.equal(overSet.status, 409);
    assert.equal(overSet.body.code, 'WORKSPACE_LIMIT_REACHED');
    await projectsCol.deleteMany({ ownerUserId: 'u-cap' });
    await setsCol.deleteMany({ ownerUserId: 'u-cap2' });
  });

  await check('concurrent creates obey per-owner caps', async () => {
    const projectOwner = { userId: 'u-caprace', username: 'caprace', companyId: 'c-caprace' };
    await projectsCol.insertMany(Array.from({ length: WORKSPACE_MAX_PROJECTS - 1 }, (_, i) => ({
      ownerUserId: projectOwner.userId, ownerCompanyId: projectOwner.companyId,
      projectId: `race-proj-${i}`, name: `P${i}`, note: '', links: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    })));
    const projectResults = await Promise.all(
      Array.from({ length: 5 }, (_, i) => store.createProject({ user: projectOwner, payload: { name: `New ${i}` } })
        .then(() => ({ status: 201 }))
        .catch((error) => ({ status: error.status, code: error.code })))
    );
    assert.equal(projectResults.filter((result) => result.status === 201).length, 1);
    assert.equal(projectResults.filter((result) => result.status === 409 && result.code === 'WORKSPACE_LIMIT_REACHED').length, 4);
    assert.equal(await projectsCol.countDocuments({ ownerUserId: projectOwner.userId, ownerCompanyId: projectOwner.companyId }), WORKSPACE_MAX_PROJECTS);
    await projectsCol.deleteMany({ ownerUserId: projectOwner.userId, ownerCompanyId: projectOwner.companyId });

    const setOwner = { userId: 'u-caprace2', username: 'caprace2', companyId: 'c-caprace2' };
    await setsCol.insertMany(Array.from({ length: WORKSPACE_MAX_SETS - 1 }, (_, i) => ({
      ownerUserId: setOwner.userId, ownerCompanyId: setOwner.companyId,
      setId: `race-set-${i}`, name: `S${i}`, note: '', projectId: null,
      query: { q: 'x' }, rows: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    })));
    const setResults = await Promise.all(
      Array.from({ length: 5 }, (_, i) => store.createSet({ user: setOwner, payload: { name: `New ${i}`, query: { q: 'x' }, rows: [] } })
        .then(() => ({ status: 201 }))
        .catch((error) => ({ status: error.status, code: error.code })))
    );
    assert.equal(setResults.filter((result) => result.status === 201).length, 1);
    assert.equal(setResults.filter((result) => result.status === 409 && result.code === 'WORKSPACE_LIMIT_REACHED').length, 4);
    assert.equal(await setsCol.countDocuments({ ownerUserId: setOwner.userId, ownerCompanyId: setOwner.companyId }), WORKSPACE_MAX_SETS);
    await setsCol.deleteMany({ ownerUserId: setOwner.userId, ownerCompanyId: setOwner.companyId });
  });

  await check('storage failures are 503 without database details and never 401', async () => {
    const failing = express();
    failing.use(express.json());
    failing.use('/x', createWorkspaceRouter({
      store: { listProjects: async () => { throw new Error('secret query CCO'); } },
      middleware: [(req, _res, next) => { req.user = users.alice; next(); }],
    }));
    const failingServer = failing.listen(0, '127.0.0.1');
    await once(failingServer, 'listening');
    const response = await fetch(`http://127.0.0.1:${failingServer.address().port}/x/projects`);
    const body = await response.json();
    failingServer.close();
    assert.equal(response.status, 503);
    assert.equal(body.code, 'WORKSPACE_UNAVAILABLE');
    assert.ok(!JSON.stringify(body).includes('CCO'));
  });

  await check('unauthenticated requests are rejected by middleware (no handler runs)', async () => {
    const response = await call('nobody', 'GET', '/projects');
    assert.equal(response.status, 401);
  });

  console.log('\nIn-process demo store (PYXIS_DEMO_MODE):');
  const demoStore = createWorkspaceDemoStore();
  const demoApp = makeApp(demoStore);
  const demoServer = demoApp.listen(0, '127.0.0.1');
  await once(demoServer, 'listening');
  const demoBase = `http://127.0.0.1:${demoServer.address().port}/api/workspace`;
  const demoCall = (user, method, path = '', body) => fetch(`${demoBase}${path}`, {
    method,
    headers: { 'x-test-user': user, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).then(async (response) => ({ status: response.status, body: await response.json() }));

  try {
    await check('demo store runs the full project/set lifecycle without a database', async () => {
      const created = await demoCall('lone', 'POST', '/projects', validProject());
      assert.equal(created.status, 201);
      const project = created.body.project;
      assert.equal(typeof project.id, 'string');
      assert.deepEqual((await demoCall('lone', 'GET', '/projects')).body.projects.map((p) => p.id), [project.id]);

      const set = await demoCall('lone', 'POST', '/sets', { ...validSet(project.id), query: { source: 'stock', price: 3, offers: [1], queries: ['CCO'] } });
      assert.equal(set.status, 201);
      assert.deepEqual(set.body.set.rows, [{ id: 'ASN 33727025', collection: 'stock' }, { id: 'CCO', collection: 'open' }]);
      assert.deepEqual(set.body.set.query, { source: 'stock', queries: ['CCO'] });

      const blocked = await demoCall('lone', 'DELETE', `/projects/${project.id}`);
      assert.equal(blocked.status, 409);
      assert.equal(blocked.body.code, 'WORKSPACE_PROJECT_NOT_EMPTY');
      assert.equal((await demoCall('lone', 'GET', `/sets/${set.body.set.id}`)).status, 200);

      const patched = await demoCall('lone', 'PATCH', `/sets/${set.body.set.id}`, { projectId: null, note: 'unassigned' });
      assert.equal(patched.body.set.projectId, null);
      const deleted = await demoCall('lone', 'DELETE', `/projects/${project.id}`);
      assert.equal(deleted.status, 200);
      assert.deepEqual(deleted.body, { ok: true });
      assert.equal((await demoCall('lone', 'DELETE', `/sets/${set.body.set.id}`)).body.ok, true);
      assert.equal((await demoCall('lone', 'GET', '/projects')).body.projects.length, 0);
    });

    await check('demo store enforces user+company ownership and validation', async () => {
      const project = (await demoCall('lone', 'POST', '/projects', { name: 'Lone project' })).body.project;
      // Same user id but a different company (and a same-company peer) cannot see it.
      for (const user of ['alice', 'aliceOtherCompany', 'bob']) {
        assert.deepEqual((await demoCall(user, 'GET', '/projects')).body.projects, []);
        assert.equal((await demoCall(user, 'GET', `/projects/${project.id}`)).status, 404);
        assert.equal((await demoCall(user, 'PATCH', `/projects/${project.id}`, { name: 'x' })).status, 404);
        assert.equal((await demoCall(user, 'DELETE', `/projects/${project.id}`)).status, 404);
      }
      // Cross-owner project assignment is rejected.
      const foreign = await demoCall('alice', 'POST', '/sets', validSet(project.id));
      assert.equal(foreign.status, 400);
      assert.equal(foreign.body.code, 'WORKSPACE_PROJECT_NOT_FOUND');
      // Price fields never persist; empty sets are refused; 400 is never 401.
      const bad = await demoCall('lone', 'POST', '/sets', { name: 'Empty', rows: [], query: {} });
      assert.equal(bad.status, 400);
      const badLink = await demoCall('lone', 'PATCH', `/projects/${project.id}`, { links: [{ label: 'x', url: 'http://insecure.example' }] });
      assert.equal(badLink.status, 400);
      for (const user of ['alice', 'bob']) {
        assert.deepEqual((await demoCall(user, 'GET', '/sets')).body.sets, []);
      }
    });

    await check('demo store is ephemeral: a fresh server process/store starts empty', async () => {
      const fresh = createWorkspaceDemoStore();
      const freshApp = makeApp(fresh);
      const freshServer = freshApp.listen(0, '127.0.0.1');
      await once(freshServer, 'listening');
      const response = await fetch(`http://127.0.0.1:${freshServer.address().port}/api/workspace/projects`, {
        headers: { 'x-test-user': 'lone' },
      }).then((r) => r.json());
      freshServer.close();
      assert.deepEqual(response, { projects: [] });
    });
  } finally {
    demoServer.close();
  }

  await check('demo store cap mirrors the Atlas cap (409)', async () => {
    const capped = createWorkspaceDemoStore();
    for (let i = 0; i < WORKSPACE_MAX_PROJECTS; i += 1) {
      await capped.createProject({ user: { userId: 'u-many', username: 'many', companyId: 'c' }, payload: { name: `P${i}` } });
    }
    await assert.rejects(
      () => capped.createProject({ user: { userId: 'u-many', username: 'many', companyId: 'c' }, payload: { name: 'over' } }),
      (error) => error.status === 409 && error.code === 'WORKSPACE_LIMIT_REACHED'
    );
  });

  console.log(`\nworkspace: ${passed} passed`);
} finally {
  server.close();
  await mongo.close();
  await memory.stop();
}
