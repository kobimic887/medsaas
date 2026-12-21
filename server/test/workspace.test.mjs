// Workspace projects + saved result sets against ephemeral Mongo (never Atlas)
// and the in-process demo store: contract shapes, status codes, strict
// user+company ownership, validation and bounded records.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { MongoClient } from 'mongodb';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { createWorkspaceRouter } from '../routes/workspace.js';
import {
  compareWorkspaceUpdated,
  serializeSetSummary,
  WORKSPACE_LINKS_MAX,
  WORKSPACE_MAX_PROJECTS,
  WORKSPACE_MAX_SETS,
  WORKSPACE_NAME_MAX,
  WORKSPACE_NOTE_MAX,
  WORKSPACE_ROWS_MAX,
} from '../utils/workspace.js';
import { createWorkspaceDemoStore } from '../utils/workspaceDemoStore.js';
import {
  MongoWorkspaceStore,
  WORKSPACE_PROJECT_INDEXES,
  WORKSPACE_SET_INDEXES,
} from '../utils/workspaceStore.js';
import { COMPOUND_SEARCH_INDEXES } from '../utils/compoundSearchStore.js';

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
  sum: { userId: 'u-sum', username: 'sum', companyId: 'c-sum' },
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

  await check('summary lists are compact, owner-scoped, and exclude rows/query/checks', async () => {
    const p1 = (await call('sum', 'POST', '/projects', validProject())).body.project;
    const p2 = (await call('sum', 'POST', '/projects', { name: 'Second' })).body.project;
    const longLabels = Array.from({ length: 25 }, (_, i) => `CODE-${i}`);
    const s1 = (await call('sum', 'POST', '/sets', {
      name: 'Labelled set',
      note: 'A note',
      projectId: p1.id,
      query: {
        source: 'stock', mode: 'id', queries: ['CCO'],
        rowLabels: [['ASN 1', 'ASN 2'], ['ASN 3'], 7, ['']],
        rowChecks: [['SECRETCHECK']],
      },
      rows: [
        { id: 'R1', collection: 'stock' },
        { id: 'R2', collection: 'stock' },
        { id: 'R3', collection: 'real' },
      ],
    })).body.set;
    assert.equal(s1.projectId, p1.id);
    const s2 = (await call('sum', 'POST', '/sets', {
      name: 'Many labels',
      query: { source: 'stock', rowLabels: [longLabels.slice(0, 20), longLabels.slice(20)] },
      rows: [{ id: 'ONLY', collection: 'open' }],
    })).body.set;
    const s3 = (await call('sum', 'POST', '/sets', {
      name: 'Rows only',
      query: {},
      rows: [{ id: 'ROW', collection: 'open' }],
    })).body.set;

    const projectsSummary = await call('sum', 'GET', '/projects?summary=1');
    assert.equal(projectsSummary.status, 200);
    assert.deepEqual(Object.keys(projectsSummary.body), ['projects']);
    assert.equal(projectsSummary.body.projects.length, 2);
    for (const item of projectsSummary.body.projects) {
      assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'id', 'name', 'note', 'updatedAt']);
      assert.equal('links' in item, false);
      assert.equal('rows' in item, false);
    }
    const p1Summary = projectsSummary.body.projects.find((item) => item.id === p1.id);
    assert.equal(p1Summary.name, p1.name);
    assert.equal(p1Summary.note, p1.note);
    assert.ok(projectsSummary.body.projects.some((item) => item.id === p2.id));

    const setsSummary = await call('sum', 'GET', '/sets?summary=1');
    assert.equal(setsSummary.status, 200);
    assert.deepEqual(Object.keys(setsSummary.body), ['sets']);
    assert.equal(setsSummary.body.sets.length, 3);
    for (const item of setsSummary.body.sets) {
      assert.deepEqual(Object.keys(item).sort(), [
        'createdAt', 'hasQuery', 'id', 'name', 'note', 'projectId', 'rowCount', 'rowLabels', 'updatedAt',
      ]);
      assert.equal('rows' in item, false);
      assert.equal('query' in item, false);
      assert.equal('links' in item, false);
      assert.equal(typeof item.hasQuery, 'boolean');
      assert.ok(Number.isInteger(item.rowCount));
      assert.ok(Array.isArray(item.rowLabels));
      assert.ok(item.rowLabels.length <= 20);
      assert.ok(item.rowLabels.every((label) => typeof label === 'string' && label !== ''));
    }
    const first = setsSummary.body.sets.find((item) => item.id === s1.id);
    assert.equal(first.rowCount, 3);
    assert.equal(first.hasQuery, true);
    assert.equal(first.projectId, p1.id);
    assert.deepEqual(first.rowLabels, ['ASN 1', 'ASN 2', 'ASN 3']);
    assert.equal(JSON.stringify(setsSummary.body).includes('SECRETCHECK'), false);
    assert.equal(JSON.stringify(setsSummary.body).includes('rowChecks'), false);
    const many = setsSummary.body.sets.find((item) => item.id === s2.id);
    assert.deepEqual(many.rowLabels, longLabels.slice(0, 20));
    const rowsOnly = setsSummary.body.sets.find((item) => item.id === s3.id);
    assert.equal(rowsOnly.hasQuery, false);
    assert.deepEqual(rowsOnly.rowLabels, []);

    // Project filter combines with the summary projection; other owners see nothing.
    const filtered = await call('sum', 'GET', `/sets?projectId=${encodeURIComponent(p1.id)}&summary=1`);
    assert.equal(filtered.status, 200);
    assert.deepEqual(filtered.body.sets.map((item) => item.id), [s1.id]);
    for (const user of ['bob', 'aliceOtherCompany', 'lone', 'alice']) {
      const otherProjects = (await call(user, 'GET', '/projects?summary=1')).body.projects;
      assert.ok(!otherProjects.some((item) => item.id === p1.id || item.id === p2.id), user);
      const otherSets = (await call(user, 'GET', '/sets?summary=1')).body.sets;
      assert.ok(!otherSets.some((item) => [s1.id, s2.id, s3.id].includes(item.id)), user);
    }
    // `?summary=true` also selects the compact contract; duplicate or other
    // values preserve the full payload with links and rows.
    const summaryTrueSets = await call('sum', 'GET', '/sets?summary=true');
    assert.equal(summaryTrueSets.status, 200);
    assert.ok(summaryTrueSets.body.sets.every((item) => !('rows' in item) && !('query' in item)));
    const fullProjects = await call('sum', 'GET', '/projects?summary=0');
    assert.ok(fullProjects.body.projects.every((item) => Array.isArray(item.links)));
    const dupSummarySets = await call('sum', 'GET', '/sets?summary=1&summary=1');
    assert.ok(dupSummarySets.body.sets.every((item) => Array.isArray(item.rows) && typeof item.query === 'object'));
    const fullSets = await call('sum', 'GET', '/sets?summary=0');
    assert.equal(fullSets.body.sets.length, 3);
    assert.ok(fullSets.body.sets.every((item) => Array.isArray(item.rows) && typeof item.query === 'object'));
  });

  await check('summary projection tolerates malformed stored rows/query/rowLabels with demo parity', async () => {
    const owner = { ownerUserId: 'u-sum-bad', ownerCompanyId: 'c-sum-bad' };
    const now = new Date().toISOString();
    const malformedDocs = [
      {
        ...owner,
        setId: 'bad-shape-set',
        name: 'Malformed doc',
        note: 'legacy',
        projectId: null,
        rows: 'not-an-array',
        query: { rowLabels: 'not-an-array' },
        createdAt: now,
        updatedAt: '2026-01-01T00:00:03.000Z',
      },
      {
        ...owner,
        setId: 'bad-array-query',
        name: 'Array query doc',
        note: '',
        projectId: null,
        rows: [{ id: 'R1', collection: 'stock' }],
        query: [{ rowLabels: ['LEAK'] }],
        createdAt: now,
        updatedAt: '2026-01-01T00:00:02.000Z',
      },
      {
        ...owner,
        setId: 'bad-deep-labels',
        name: 'Deeply nested labels',
        note: '',
        projectId: null,
        rows: [{ id: 'R2', collection: 'stock' }],
        query: { rowLabels: [[['DEEP']], ['OK', ''], 9] },
        createdAt: now,
        updatedAt: '2026-01-01T00:00:01.000Z',
      },
    ];
    await setsCol.insertMany(malformedDocs);
    const badUser = { userId: 'u-sum-bad', username: 'sumbad', companyId: 'c-sum-bad' };
    const badApp = express();
    badApp.use(express.json());
    badApp.use('/api/workspace', createWorkspaceRouter({
      store,
      middleware: [(req, _res, next) => { req.user = badUser; next(); }],
    }));
    const badServer = badApp.listen(0, '127.0.0.1');
    await once(badServer, 'listening');
    const response = await fetch(`http://127.0.0.1:${badServer.address().port}/api/workspace/sets?summary=1`)
      .then(async (r) => ({ status: r.status, body: await r.json() }));
    badServer.close();
    assert.equal(response.status, 200);
    assert.equal(response.body.sets.length, 3);
    assert.deepEqual(response.body.sets, malformedDocs.map(serializeSetSummary));
    assert.equal(response.body.sets[0].rowCount, 0);
    assert.equal(response.body.sets[0].hasQuery, true);
    assert.deepEqual(response.body.sets[0].rowLabels, []);
    assert.equal(response.body.sets[1].rowCount, 1);
    assert.equal(response.body.sets[1].hasQuery, false);
    assert.deepEqual(response.body.sets[1].rowLabels, []);
    assert.equal(response.body.sets[2].rowCount, 1);
    assert.equal(response.body.sets[2].hasQuery, true);
    assert.deepEqual(response.body.sets[2].rowLabels, ['OK']);
    await setsCol.deleteMany(owner);
  });

  await check('summary endpoints dramatically cut HTTP payload bytes at scale (measured)', async () => {
    const scaleOwner = { ownerUserId: 'u-scale', ownerCompanyId: 'c-scale' };
    const scaleUser = { userId: 'u-scale', username: 'scale', companyId: 'c-scale' };
    const scaleCount = 200;
    const links = Array.from({ length: WORKSPACE_LINKS_MAX }, (_, i) => ({
      label: `Ligand study link ${i + 1}`,
      url: `https://example.org/workspace/studies/kinase-panel-series/report-${i + 1}.pdf`,
    }));
    const rows = Array.from({ length: WORKSPACE_ROWS_MAX }, (_, i) => ({
      id: `${30900000 + i}`,
      collection: i % 2 === 0 ? 'stock' : 'real',
    }));
    const labels = Array.from({ length: WORKSPACE_ROWS_MAX }, (_, i) => `ASN ${30900000 + i}`);
    const rowLabels = [labels.slice(0, 200), labels.slice(200, 400), labels.slice(400)];
    const rowChecks = ['a1b2c3d'.repeat(250), 'e4f5g6h'.repeat(250)];
    const scaleQuery = {
      source: 'multi:stock,real',
      mode: 'similarity',
      queries: ['CC(=O)Nc1ccc(O)cc1', 'O=C(O)c1ccccc1OC(=O)C'],
      settings: { threshold: 0.7, fingerprint: 'morgan', metric: 'tanimoto' },
      loaded: WORKSPACE_ROWS_MAX,
      rowChecks,
      rowLabels,
    };

    await projectsCol.insertMany(Array.from({ length: scaleCount }, (_, i) => ({
      ...scaleOwner,
      projectId: `scale-proj-${String(i).padStart(3, '0')}`,
      name: `Kinase panel ${i}`,
      note: 'Summary scale benchmark project note.',
      links,
      createdAt: new Date(2026, 0, 1, 0, 0, i % 60).toISOString(),
      updatedAt: new Date(2026, 0, 2, 0, Math.floor(i / 60), i % 60).toISOString(),
    })));
    await setsCol.insertMany(Array.from({ length: scaleCount }, (_, i) => ({
      ...scaleOwner,
      setId: `scale-set-${String(i).padStart(3, '0')}`,
      name: `Saved hit list ${i}`,
      note: 'Summary scale benchmark set note.',
      projectId: `scale-proj-${String(i % 20).padStart(3, '0')}`,
      query: scaleQuery,
      rows,
      createdAt: new Date(2026, 0, 1, 0, 0, i % 60).toISOString(),
      updatedAt: new Date(2026, 0, 3, 0, Math.floor(i / 60), i % 60).toISOString(),
    })));

    const scaleApp = express();
    scaleApp.use(express.json());
    scaleApp.use('/api/workspace', createWorkspaceRouter({
      store,
      middleware: [(req, _res, next) => { req.user = scaleUser; next(); }],
    }));
    const scaleServer = scaleApp.listen(0, '127.0.0.1');
    await once(scaleServer, 'listening');
    const measureGet = async (path) => {
      const start = performance.now();
      const res = await fetch(`http://127.0.0.1:${scaleServer.address().port}/api/workspace${path}`);
      const text = await res.text();
      return {
        status: res.status,
        bytes: Buffer.byteLength(text, 'utf8'),
        ms: Math.round((performance.now() - start) * 10) / 10,
        body: JSON.parse(text),
      };
    };

    try {
      const [projFull, projSum, setFull, setSum] = [
        await measureGet('/projects'),
        await measureGet('/projects?summary=1'),
        await measureGet('/sets'),
        await measureGet('/sets?summary=1'),
      ];
      assert.equal(projFull.status, 200);
      assert.equal(projSum.status, 200);
      assert.equal(setFull.status, 200);
      assert.equal(setSum.status, 200);
      assert.equal(projSum.body.projects.length, scaleCount);
      assert.equal(setSum.body.sets.length, scaleCount);
      assert.deepEqual(projSum.body.projects.map((p) => p.id), projFull.body.projects.map((p) => p.id));
      assert.deepEqual(setSum.body.sets.map((s) => s.id), setFull.body.sets.map((s) => s.id));
      assert.ok(projSum.body.projects.every((p) => !('links' in p)));
      assert.ok(setSum.body.sets.every((s) =>
        s.rowCount === WORKSPACE_ROWS_MAX &&
        s.hasQuery === true &&
        s.rowLabels.length === 20 &&
        !('rows' in s) &&
        !('query' in s)));
      assert.equal(JSON.stringify(setSum.body).includes('rowChecks'), false);

      const projPct = Math.round((1 - projSum.bytes / projFull.bytes) * 1000) / 10;
      const setPct = Math.round((1 - setSum.bytes / setFull.bytes) * 1000) / 10;
      assert.ok(projSum.bytes < projFull.bytes * 0.15, `expected >85% projects reduction, got ${projPct}%`);
      assert.ok(setSum.bytes < setFull.bytes * 0.05, `expected >95% sets reduction, got ${setPct}%`);
      console.log(`  measure summary projects (${scaleCount}x${WORKSPACE_LINKS_MAX} links): full ${projFull.bytes} B (${projFull.ms}ms) -> summary ${projSum.bytes} B (${projSum.ms}ms) [-${projPct}%]`);
      console.log(`  measure summary sets (${scaleCount}x${WORKSPACE_ROWS_MAX} rows): full ${setFull.bytes} B (${setFull.ms}ms) -> summary ${setSum.bytes} B (${setSum.ms}ms) [-${setPct}%]`);
    } finally {
      scaleServer.close();
      await projectsCol.deleteMany(scaleOwner);
      await setsCol.deleteMany(scaleOwner);
    }
  });

  await check('a failed move to an unknown project leaves name/note/rows untouched', async () => {
    const project = (await call('sum', 'POST', '/projects', { name: 'Move target' })).body.project;
    const created = (await call('sum', 'POST', '/sets', {
      name: 'Before name',
      note: 'Before note',
      projectId: project.id,
      query: { source: 'stock', queries: ['CCO'] },
      rows: [{ id: 'R1', collection: 'stock' }],
    })).body.set;
    const failed = await call('sum', 'PATCH', `/sets/${created.id}`, {
      projectId: '00000000-0000-4000-8000-000000000000',
      name: 'After name',
      note: 'After note',
      rows: [{ id: 'R2', collection: 'stock' }],
      query: { source: 'stock', queries: ['CCC'] },
    });
    assert.equal(failed.status, 400);
    assert.equal(failed.body.code, 'WORKSPACE_PROJECT_NOT_FOUND');
    const after = (await call('sum', 'GET', `/sets/${created.id}`)).body.set;
    assert.equal(after.name, 'Before name');
    assert.equal(after.note, 'Before note');
    assert.equal(after.projectId, project.id);
    assert.deepEqual(after.rows, [{ id: 'R1', collection: 'stock' }]);
    assert.deepEqual(after.query, { source: 'stock', queries: ['CCO'] });
  });

  await check('standalone test deployment reports single-document mode without admin DB privileges', async () => {
    assert.equal(await store.ready(), 'single-document');
    delete store.mode;
    assert.equal(await store.ready(), 'single-document');

    // A least-privilege client that rejects any `.admin()` access still detects
    // standalone mode from SDAM topology and (when topology is absent) via
    // app-DB `hello: 1`.
    let adminCalls = 0;
    let dbHelloCalls = 0;
    const noAdminClient = {
      topology: mongo.topology,
      db(name) {
        const db = mongo.db(name);
        return {
          admin() { adminCalls += 1; throw new Error('admin DB forbidden'); },
          command(cmd) { dbHelloCalls += 1; return db.command(cmd); },
          collection(col) { return db.collection(col); },
        };
      },
    };
    const sdamStore = new MongoWorkspaceStore(() => projectsCol, () => setsCol, { getClient: () => noAdminClient });
    assert.equal(await sdamStore.ready(), 'single-document');
    assert.equal(adminCalls, 0);
    assert.equal(dbHelloCalls, 0);

    const fallbackClient = { ...noAdminClient, topology: null };
    const fallbackStore = new MongoWorkspaceStore(() => projectsCol, () => setsCol, { getClient: () => fallbackClient });
    assert.equal(await fallbackStore.ready(), 'single-document');
    assert.equal(adminCalls, 0);
    assert.equal(dbHelloCalls, 1);
  });

  await check('compound indexes are non-destructive, eliminate SORT, and cut docs examined', async () => {
    const db = mongo.db();
    const stamp = Date.now();
    const otherDocs = (owner, collectionName, n, extra) => Array.from({ length: n }, (_, i) => ({
      ownerUserId: owner.ownerUserId,
      ownerCompanyId: owner.ownerCompanyId,
      [`${collectionName}Id`]: `${collectionName === 'set' ? 'set' : 'proj'}-other-${i}`,
      name: `O${i}`, note: '', projectId: null, links: [], query: {}, rows: [],
      updatedAt: new Date(2026, 0, 1, 0, 0, i % 60).toISOString(),
      createdAt: new Date(2026, 0, 1).toISOString(),
      ...extra(i),
    }));
    const size = { ownerTotal: 250, others: 3000, limit: 25 };

    const ownProjects = { ownerUserId: `u-mp-${stamp}`, ownerCompanyId: `c-mp-${stamp}` };
    const projects = db.collection(`measure_projects_${stamp}`);
    const projectOthers = { ownerUserId: `u-mp-other-${stamp}`, ownerCompanyId: `c-mp-other-${stamp}` };
    // Exact legacy HEAD indexes (must survive untouched alongside new indexes).
    await projects.createIndex({ projectId: 1 }, { unique: true });
    await projects.createIndex({ ownerUserId: 1, ownerCompanyId: 1, updatedAt: -1 });
    await projects.insertMany([
      ...Array.from({ length: size.ownerTotal }, (_, i) => ({
        ownerUserId: ownProjects.ownerUserId, ownerCompanyId: ownProjects.ownerCompanyId,
        projectId: `mp-${i}`, name: `P${i}`, note: '', links: [],
        updatedAt: new Date(2026, 0, 2, 0, 0, i % 60).toISOString(),
        createdAt: new Date(2026, 0, 2).toISOString(),
      })),
      ...otherDocs(projectOthers, 'project', size.others, (i) => ({ projectId: `mp-other-${i}` })),
    ]);
    const explainSort = async (collection, filter, sort, limit = 0, projection = undefined) => {
      let cursor = collection.find(filter, projection ? { projection } : {}).sort(sort);
      if (limit > 0) cursor = cursor.limit(limit);
      const explained = await cursor.explain('executionStats');
      const stages = [];
      let indexName = null;
      const walk = (node) => {
        if (!node) return;
        if (node.stage) stages.push(node.stage);
        if (node.indexName) indexName = node.indexName;
        if (node.inputStage) walk(node.inputStage);
        if (Array.isArray(node.inputStages)) node.inputStages.forEach(walk);
      };
      walk(explained.queryPlanner.winningPlan);
      return {
        stages: [...new Set(stages)],
        indexName,
        docsExamined: explained.executionStats.totalDocsExamined,
        keysExamined: explained.executionStats.totalKeysExamined,
        ms: explained.executionStats.executionTimeMillis,
      };
    };
    const projectsBeforeFull = await explainSort(projects, ownProjects, { updatedAt: -1, projectId: -1 });
    const projectsBefore = await explainSort(projects, ownProjects, { updatedAt: -1, projectId: -1 }, size.limit);
    await Promise.all(WORKSPACE_PROJECT_INDEXES.map(({ key, options }) => projects.createIndex(key, options)));
    // Idempotent second run must not conflict with either legacy or new indexes.
    await Promise.all(WORKSPACE_PROJECT_INDEXES.map(({ key, options }) => projects.createIndex(key, options)));
    const projectIndexNames = (await projects.listIndexes().toArray()).map((idx) => idx.name);
    assert.ok(projectIndexNames.includes('ownerUserId_1_ownerCompanyId_1_updatedAt_-1'), 'legacy project index preserved');
    assert.ok(projectIndexNames.includes('ownerUserId_1_ownerCompanyId_1_updatedAt_-1_projectId_-1'));

    const projectsAfterFull = await explainSort(projects, ownProjects, { updatedAt: -1, projectId: -1 });
    const projectsAfter = await explainSort(projects, ownProjects, { updatedAt: -1, projectId: -1 }, size.limit);

    assert.ok(projectsBeforeFull.stages.includes('SORT'), JSON.stringify(projectsBeforeFull));
    assert.ok(!projectsAfterFull.stages.includes('SORT'), JSON.stringify(projectsAfterFull));
    assert.ok(projectsBefore.stages.includes('SORT'), JSON.stringify(projectsBefore));
    assert.equal(projectsBefore.docsExamined, size.ownerTotal);
    assert.ok(!projectsAfter.stages.includes('SORT'), JSON.stringify(projectsAfter));
    assert.equal(projectsAfter.docsExamined, size.limit);

    const ownSets = { ownerUserId: `u-ms-${stamp}`, ownerCompanyId: `c-ms-${stamp}` };
    const sets = db.collection(`measure_sets_${stamp}`);
    const setOthers = { ownerUserId: `u-ms-other-${stamp}`, ownerCompanyId: `c-ms-other-${stamp}` };
    // Exact legacy HEAD indexes (left in place, non-destructive).
    await sets.createIndex({ setId: 1 }, { unique: true });
    await sets.createIndex({ ownerUserId: 1, ownerCompanyId: 1, updatedAt: -1 });
    await sets.createIndex({ ownerUserId: 1, ownerCompanyId: 1, projectId: 1 });
    const ownSetDocs = Array.from({ length: size.ownerTotal }, (_, i) => ({
      ownerUserId: ownSets.ownerUserId, ownerCompanyId: ownSets.ownerCompanyId,
      setId: `ms-${i}`, name: `S${i}`, note: '', query: { q: 'x' }, rows: [],
      projectId: i < 100 ? 'mp-target' : `mp-other-${i}`,
      updatedAt: new Date(2026, 0, 3, 0, 0, i % 60).toISOString(),
      createdAt: new Date(2026, 0, 3).toISOString(),
    }));
    await sets.insertMany([
      ...ownSetDocs,
      ...otherDocs(setOthers, 'set', size.others, (_i) => ({ projectId: null })),
    ]);
    const setsBeforeFull = await explainSort(sets, ownSets, { updatedAt: -1, setId: -1 });
    const filteredBeforeFull = await explainSort(sets, { ...ownSets, projectId: 'mp-target' }, { updatedAt: -1, setId: -1 });
    const setsBefore = await explainSort(sets, ownSets, { updatedAt: -1, setId: -1 }, size.limit);
    const filteredBefore = await explainSort(sets, { ...ownSets, projectId: 'mp-target' }, { updatedAt: -1, setId: -1 }, size.limit);
    await Promise.all(WORKSPACE_SET_INDEXES.map(({ key, options }) => sets.createIndex(key, options)));
    await Promise.all(WORKSPACE_SET_INDEXES.map(({ key, options }) => sets.createIndex(key, options)));
    const setIndexNames = (await sets.listIndexes().toArray()).map((idx) => idx.name);
    assert.ok(setIndexNames.includes('ownerUserId_1_ownerCompanyId_1_updatedAt_-1'), 'legacy set index preserved');
    assert.ok(setIndexNames.includes('ownerUserId_1_ownerCompanyId_1_projectId_1'), 'legacy set projectId index preserved');
    assert.ok(setIndexNames.includes('ownerUserId_1_ownerCompanyId_1_updatedAt_-1_setId_-1'));
    assert.ok(setIndexNames.includes('ownerUserId_1_ownerCompanyId_1_projectId_1_updatedAt_-1_setId_-1'));

    const setsAfterFull = await explainSort(sets, ownSets, { updatedAt: -1, setId: -1 });
    const filteredAfterFull = await explainSort(sets, { ...ownSets, projectId: 'mp-target' }, { updatedAt: -1, setId: -1 });
    const setsAfter = await explainSort(sets, ownSets, { updatedAt: -1, setId: -1 }, size.limit);
    const filteredAfter = await explainSort(sets, { ...ownSets, projectId: 'mp-target' }, { updatedAt: -1, setId: -1 }, size.limit);

    assert.ok(setsBeforeFull.stages.includes('SORT'), JSON.stringify(setsBeforeFull));
    assert.ok(!setsAfterFull.stages.includes('SORT'), JSON.stringify(setsAfterFull));
    assert.ok(filteredBeforeFull.stages.includes('SORT'), JSON.stringify(filteredBeforeFull));
    assert.ok(!filteredAfterFull.stages.includes('SORT'), JSON.stringify(filteredAfterFull));
    assert.ok(setsBefore.stages.includes('SORT'), JSON.stringify(setsBefore));
    assert.equal(setsBefore.docsExamined, size.ownerTotal);
    assert.ok(!setsAfter.stages.includes('SORT'), JSON.stringify(setsAfter));
    assert.equal(setsAfter.docsExamined, size.limit);
    assert.ok(filteredBefore.stages.includes('SORT'), JSON.stringify(filteredBefore));
    assert.equal(filteredBefore.docsExamined, 100);
    assert.ok(!filteredAfter.stages.includes('SORT'), JSON.stringify(filteredAfter));
    assert.equal(filteredAfter.docsExamined, size.limit);

    const ownSearches = { ownerUserId: `u-mc-${stamp}`, ownerCompanyId: `c-mc-${stamp}` };
    const searches = db.collection(`measure_searches_${stamp}`);
    const searchOthers = { ownerUserId: `u-mc-other-${stamp}`, ownerCompanyId: `c-mc-other-${stamp}` };
    // Exact legacy HEAD indexes (unique identity + shorter sort index).
    await searches.createIndex({ ownerUserId: 1, ownerCompanyId: 1, key: 1 }, { unique: true });
    await searches.createIndex({ searchId: 1 }, { unique: true });
    await searches.createIndex({ ownerUserId: 1, ownerCompanyId: 1, lastRunAt: -1 });
    await searches.insertMany([
      ...Array.from({ length: size.ownerTotal }, (_, i) => ({
        ownerUserId: ownSearches.ownerUserId, ownerCompanyId: ownSearches.ownerCompanyId,
        key: `k-${i}`, searchId: `search-${i}`, source: 'stock', mode: 'id', queries: ['CCO'],
        lastRunAt: new Date(2026, 0, 4, 0, 0, i % 60).toISOString(), createdAt: new Date(2026, 0, 4).toISOString(),
      })),
      ...Array.from({ length: size.others }, (_, i) => ({
        ownerUserId: searchOthers.ownerUserId, ownerCompanyId: searchOthers.ownerCompanyId,
        key: `k-other-${i}`, searchId: `search-other-${i}`, source: 'stock', mode: 'id', queries: ['CCC'],
        lastRunAt: new Date(2026, 0, 5, 0, 0, i % 60).toISOString(), createdAt: new Date(2026, 0, 5).toISOString(),
      })),
    ]);
    const searchLimit = 20;
    const searchesBefore = await explainSort(searches, ownSearches, { lastRunAt: -1, searchId: -1 }, searchLimit);
    const pruneBefore = await explainSort(searches, ownSearches, { lastRunAt: 1, searchId: 1 }, 5, { _id: 1 });
    await Promise.all(COMPOUND_SEARCH_INDEXES.map(({ key, options }) => searches.createIndex(key, options)));
    await Promise.all(COMPOUND_SEARCH_INDEXES.map(({ key, options }) => searches.createIndex(key, options)));
    const searchIndexNames = (await searches.listIndexes().toArray()).map((idx) => idx.name);
    assert.ok(searchIndexNames.includes('ownerUserId_1_ownerCompanyId_1_lastRunAt_-1'), 'legacy search index preserved');
    assert.ok(searchIndexNames.includes('ownerUserId_1_ownerCompanyId_1_lastRunAt_-1_searchId_-1'));

    const searchesAfter = await explainSort(searches, ownSearches, { lastRunAt: -1, searchId: -1 }, searchLimit);
    const pruneAfter = await explainSort(searches, ownSearches, { lastRunAt: 1, searchId: 1 }, 5, { _id: 1 });

    assert.ok(searchesBefore.stages.includes('SORT'), JSON.stringify(searchesBefore));
    assert.equal(searchesBefore.docsExamined, size.ownerTotal);
    assert.ok(!searchesAfter.stages.includes('SORT'), JSON.stringify(searchesAfter));
    assert.equal(searchesAfter.docsExamined, searchLimit);
    assert.ok(pruneBefore.stages.includes('SORT'), JSON.stringify(pruneBefore));
    assert.ok(!pruneAfter.stages.includes('SORT'), JSON.stringify(pruneAfter));
    assert.equal(pruneAfter.docsExamined, 5);

    console.log(`  measure projects (all ${size.ownerTotal}): before ${JSON.stringify(projectsBeforeFull.stages)} -> after ${JSON.stringify(projectsAfterFull.stages)} [${projectsAfterFull.indexName}]`);
    console.log(`  measure projects (top ${size.limit}): before ${JSON.stringify(projectsBefore)} -> after ${JSON.stringify(projectsAfter)}`);
    console.log(`  measure sets (all ${size.ownerTotal}): before ${JSON.stringify(setsBeforeFull.stages)} -> after ${JSON.stringify(setsAfterFull.stages)} [${setsAfterFull.indexName}]`);
    console.log(`  measure sets (top ${size.limit}): before ${JSON.stringify(setsBefore)} -> after ${JSON.stringify(setsAfter)}`);
    console.log(`  measure filtered sets (all 100): before ${JSON.stringify(filteredBeforeFull.stages)} -> after ${JSON.stringify(filteredAfterFull.stages)} [${filteredAfterFull.indexName}]`);
    console.log(`  measure filtered sets (top ${size.limit}): before ${JSON.stringify(filteredBefore)} -> after ${JSON.stringify(filteredAfter)}`);
    console.log(`  measure searches (top ${searchLimit}): before ${JSON.stringify(searchesBefore)} -> after ${JSON.stringify(searchesAfter)}`);
    console.log(`  measure searches prune (oldest 5): before ${JSON.stringify(pruneBefore)} -> after ${JSON.stringify(pruneAfter)}`);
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
    await check('demo store summary endpoints match the Atlas compact contract', async () => {
      const project = (await demoCall('lone', 'POST', '/projects', {
        name: 'Summary project', note: 'note', links: [{ label: 'Home', url: '/dashboard/simulation' }],
      })).body.project;
      const set = (await demoCall('lone', 'POST', '/sets', {
        name: 'Summary set',
        projectId: project.id,
        query: { source: 'stock', queries: ['CCO'], rowLabels: [['A', 'B'], ['C']] },
        rows: [{ id: 'R1', collection: 'stock' }, { id: 'R2', collection: 'open' }],
      })).body.set;
      const projects = await demoCall('lone', 'GET', '/projects?summary=1');
      const projectSummary = projects.body.projects.find((entry) => entry.id === project.id);
      assert.deepEqual(Object.keys(projectSummary).sort(), ['createdAt', 'id', 'name', 'note', 'updatedAt']);
      assert.equal('links' in projectSummary, false);
      const sets = await demoCall('lone', 'GET', `/sets?projectId=${encodeURIComponent(project.id)}&summary=1`);
      assert.equal(sets.body.sets.length, 1);
      const item = sets.body.sets[0];
      assert.deepEqual(Object.keys(item).sort(), [
        'createdAt', 'hasQuery', 'id', 'name', 'note', 'projectId', 'rowCount', 'rowLabels', 'updatedAt',
      ]);
      assert.equal(item.rowCount, 2);
      assert.equal(item.hasQuery, true);
      assert.deepEqual(item.rowLabels, ['A', 'B', 'C']);
      assert.equal(item.projectId, project.id);
      assert.equal('rows' in item, false);
      assert.equal('query' in item, false);
      const full = await demoCall('lone', 'GET', '/sets');
      assert.equal(full.body.sets.find((entry) => entry.id === set.id).rows.length, 2);
      await demoCall('lone', 'DELETE', `/sets/${set.id}`);
      await demoCall('lone', 'DELETE', `/projects/${project.id}`);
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

// ---------------------------------------------------------------------------
// Production and full staging write the same Atlas records from separate
// application processes. Two MongoClients against an ephemeral single-node
// replica set model that: each store owns its own connection, so only the
// transactional owner guard (not the in-process lock) can serialize them.
// ---------------------------------------------------------------------------
console.log('\nCross-process writes (ephemeral replica set, two store instances):');
const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const raceUri = replSet.getUri('workspace_race');
const raceClientA = await new MongoClient(raceUri).connect();
const raceClientB = await new MongoClient(raceUri).connect();
const raceProjectsA = raceClientA.db().collection('workspace_projects');
const raceSetsA = raceClientA.db().collection('workspace_sets');
const raceProjectsB = raceClientB.db().collection('workspace_projects');
const raceSetsB = raceClientB.db().collection('workspace_sets');
const storeA = new MongoWorkspaceStore(() => raceProjectsA, () => raceSetsA, { getClient: () => raceClientA });
const storeB = new MongoWorkspaceStore(() => raceProjectsB, () => raceSetsB, { getClient: () => raceClientB });
const raceUser = { userId: 'u-race', username: 'race', companyId: 'c-race' };
const raceSetPayload = (projectId = null) => ({
  name: 'Race set',
  note: 'race note',
  projectId,
  query: { source: 'stock', queries: ['CCO'] },
  rows: [{ id: 'R1', collection: 'stock' }],
});
const seededProject = (ownerId, companyId, i) => ({
  ownerUserId: ownerId,
  ownerCompanyId: companyId,
  projectId: `seed-${ownerId}-${i}`,
  name: `P${i}`,
  note: '',
  links: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});
const seededSet = (ownerId, companyId, i) => ({
  ownerUserId: ownerId,
  ownerCompanyId: companyId,
  setId: `seed-${ownerId}-${i}`,
  name: `S${i}`,
  note: '',
  projectId: null,
  query: { q: 'x' },
  rows: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

try {
  await check('replica-set store detects transactions mode without admin DB and places guards in app DB', async () => {
    assert.equal(await storeA.ready(), 'transactions');
    assert.equal(await storeB.ready(), 'transactions');
    assert.equal(await raceClientA.db().collection('workspace_guards').countDocuments(), 0);
    const project = await storeA.createProject({ user: raceUser, payload: { name: 'Guard check' } });
    const guardId = JSON.stringify([raceUser.userId, raceUser.companyId]);
    const guard = await raceClientA.db().collection('workspace_guards').findOne({ _id: guardId });
    assert.ok(guard, 'owner guard document was created');
    assert.ok(guard.version >= 1);
    await storeA.deleteProject({ user: raceUser, id: project.id });
    assert.ok((await raceClientA.db().collection('workspace_guards').findOne({ _id: guardId })).version > guard.version);

    // Custom named DB + forbidden `.admin()` verifies guards follow projects.dbName
    // and never assume admin or default-DB privileges.
    let adminCalls = 0;
    const customDb = raceClientA.db('workspace_custom_db');
    const customProjects = customDb.collection('workspace_projects');
    const customSets = customDb.collection('workspace_sets');
    const restrictedClient = {
      topology: raceClientA.topology,
      startSession: () => raceClientA.startSession(),
      db(name) {
        const target = raceClientA.db(name);
        return {
          admin() { adminCalls += 1; throw new Error('admin DB forbidden'); },
          command(cmd) { return target.command(cmd); },
          collection(col) { return target.collection(col); },
        };
      },
    };
    const customStore = new MongoWorkspaceStore(() => customProjects, () => customSets, { getClient: () => restrictedClient });
    assert.equal(await customStore.ready(), 'transactions');
    assert.equal(adminCalls, 0);
    const customUser = { userId: 'u-custom', username: 'custom', companyId: 'c-custom' };
    const created = await customStore.createProject({ user: customUser, payload: { name: 'Custom DB proj' } });
    const customGuard = await customDb.collection('workspace_guards')
      .findOne({ _id: JSON.stringify([customUser.userId, customUser.companyId]) });
    assert.ok(customGuard, 'guard stored in custom app DB');
    assert.equal(
      await raceClientA.db().collection('workspace_guards').findOne({ _id: JSON.stringify([customUser.userId, customUser.companyId]) }),
      null,
      'guard not leaked into default DB'
    );
    await customStore.deleteProject({ user: customUser, id: created.id });
  });

  await check('parallel project creates across two store instances obey the cap', async () => {
    const owner = { userId: 'u-race-cap-proj', username: 'rcp', companyId: 'c-race-cap-proj' };
    await raceProjectsA.insertMany(Array.from({ length: WORKSPACE_MAX_PROJECTS - 1 }, (_, i) =>
      seededProject(owner.userId, owner.companyId, i)));
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      (i % 2 === 0 ? storeA : storeB).createProject({ user: owner, payload: { name: `Race ${i}` } })
        .then(() => ({ status: 201 }))
        .catch((error) => ({ status: error.status, code: error.code }))));
    assert.equal(results.filter((result) => result.status === 201).length, 1, JSON.stringify(results));
    assert.equal(results.filter((result) => result.status === 409 && result.code === 'WORKSPACE_LIMIT_REACHED').length, 5);
    assert.equal(
      await raceProjectsA.countDocuments({ ownerUserId: owner.userId, ownerCompanyId: owner.companyId }),
      WORKSPACE_MAX_PROJECTS
    );
  });

  await check('parallel set creates across two store instances obey the cap', async () => {
    const owner = { userId: 'u-race-cap-set', username: 'rcs', companyId: 'c-race-cap-set' };
    await raceSetsA.insertMany(Array.from({ length: WORKSPACE_MAX_SETS - 1 }, (_, i) =>
      seededSet(owner.userId, owner.companyId, i)));
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      (i % 2 === 0 ? storeA : storeB).createSet({ user: owner, payload: raceSetPayload() })
        .then(() => ({ status: 201 }))
        .catch((error) => ({ status: error.status, code: error.code }))));
    assert.equal(results.filter((result) => result.status === 201).length, 1, JSON.stringify(results));
    assert.equal(results.filter((result) => result.status === 409 && result.code === 'WORKSPACE_LIMIT_REACHED').length, 5);
    assert.equal(
      await raceSetsA.countDocuments({ ownerUserId: owner.userId, ownerCompanyId: owner.companyId }),
      WORKSPACE_MAX_SETS
    );
  });

  await check('concurrent PATCHes across two instances cannot empty a set on replica set', async () => {
    for (let i = 0; i < 6; i += 1) {
      const set = await storeA.createSet({
        user: raceUser,
        payload: {
          name: `Cross-process empty race ${i}`,
          query: { source: 'stock', queries: ['CCO'] },
          rows: [{ id: `XR-${i}`, collection: 'stock' }],
        },
      });
      const [clearedRows, clearedQuery] = await Promise.allSettled([
        storeA.updateSet({ user: raceUser, id: set.id, payload: { rows: [] } }),
        storeB.updateSet({ user: raceUser, id: set.id, payload: { query: {} } }),
      ]);
      const statuses = [clearedRows, clearedQuery].map((r) => (r.status === 'fulfilled' ? 200 : r.reason.status)).sort();
      assert.deepEqual(statuses, [200, 400]);
      const final = await storeA.getSet({ user: raceUser, id: set.id });
      assert.ok(final.rows.length > 0 || Object.keys(final.query).length > 0);
      await storeA.deleteSet({ user: raceUser, id: set.id });
    }
  });

  await check('project delete racing a set create across instances never leaves a dangling link', async () => {
    for (let i = 0; i < 8; i += 1) {
      const project = await storeA.createProject({ user: raceUser, payload: { name: `Delete race ${i}` } });
      const [created, deleted] = await Promise.allSettled([
        storeB.createSet({ user: raceUser, payload: raceSetPayload(project.id) }),
        storeA.deleteProject({ user: raceUser, id: project.id }),
      ]);
      if (created.status === 'fulfilled') {
        assert.equal(deleted.status, 'rejected', `iteration ${i}: delete must be refused`);
        assert.equal(deleted.reason.status, 409);
        assert.equal(deleted.reason.code, 'WORKSPACE_PROJECT_NOT_EMPTY');
        assert.ok(await storeA.getProject({ user: raceUser, id: project.id }));
        const stored = await storeA.getSet({ user: raceUser, id: created.value.id });
        assert.equal(stored.projectId, project.id);
        await storeA.deleteSet({ user: raceUser, id: created.value.id });
        assert.equal(await storeA.deleteProject({ user: raceUser, id: project.id }), true);
      } else {
        assert.equal(created.reason.status, 400, `iteration ${i}: ${created.reason.message}`);
        assert.equal(created.reason.code, 'WORKSPACE_PROJECT_NOT_FOUND');
        assert.equal(deleted.status, 'fulfilled');
        assert.equal(deleted.value, true);
        assert.equal(await storeA.getProject({ user: raceUser, id: project.id }), null);
        assert.equal(await raceSetsA.countDocuments({
          ownerUserId: raceUser.userId, ownerCompanyId: raceUser.companyId, projectId: project.id,
        }), 0);
      }
    }
  });

  await check('project delete racing a set move leaves no dangling link and no partial name/note', async () => {
    for (let i = 0; i < 8; i += 1) {
      const project = await storeA.createProject({ user: raceUser, payload: { name: `Move race ${i}` } });
      const set = await storeA.createSet({
        user: raceUser,
        payload: {
          name: 'Before',
          note: 'before note',
          projectId: null,
          query: { source: 'stock', queries: ['CCO'] },
          rows: [{ id: 'R1', collection: 'stock' }],
        },
      });
      const [moved, deleted] = await Promise.allSettled([
        storeB.updateSet({
          user: raceUser,
          id: set.id,
          payload: { projectId: project.id, name: 'After', note: 'after note' },
        }),
        storeA.deleteProject({ user: raceUser, id: project.id }),
      ]);
      const after = await storeA.getSet({ user: raceUser, id: set.id });
      if (moved.status === 'fulfilled') {
        assert.equal(deleted.status, 'rejected', `iteration ${i}: delete must be refused`);
        assert.equal(deleted.reason.status, 409);
        assert.equal(deleted.reason.code, 'WORKSPACE_PROJECT_NOT_EMPTY');
        assert.ok(await storeA.getProject({ user: raceUser, id: project.id }));
        assert.equal(after.projectId, project.id);
        assert.equal(after.name, 'After');
        assert.equal(after.note, 'after note');
        await storeA.deleteSet({ user: raceUser, id: set.id });
        assert.equal(await storeA.deleteProject({ user: raceUser, id: project.id }), true);
      } else {
        assert.equal(moved.reason.status, 400, `iteration ${i}: ${moved.reason.message}`);
        assert.equal(moved.reason.code, 'WORKSPACE_PROJECT_NOT_FOUND');
        assert.equal(deleted.status, 'fulfilled');
        assert.equal(deleted.value, true);
        assert.equal(await storeA.getProject({ user: raceUser, id: project.id }), null);
        assert.equal(after.projectId, null);
        assert.equal(after.name, 'Before');
        assert.equal(after.note, 'before note');
        assert.deepEqual(after.rows, [{ id: 'R1', collection: 'stock' }]);
        await storeA.deleteSet({ user: raceUser, id: set.id });
      }
    }
  });

  await check('deterministic write-skew barrier: overlapping snapshot tx cannot breach cap, orphan set, or partially patch move', async () => {
    const guardsCol = raceClientA.db().collection('workspace_guards');
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const runHeldTx = async (guardId, mutate) => {
      let locked;
      const lockedPromise = new Promise((resolve) => { locked = resolve; });
      const session = raceClientA.startSession();
      const txPromise = (async () => {
        try {
          await session.withTransaction(async () => {
            await guardsCol.updateOne(
              { _id: guardId },
              { $inc: { version: 1 }, $set: { touchedAt: new Date().toISOString() } },
              { session }
            );
            await mutate(session);
            locked();
            // Hold the guard lock across an overlap window so the competing
            // storeB write starts while our uncommitted change is invisible to
            // a stale snapshot; without the guard, storeB would commit write skew.
            await sleep(120);
          }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary' });
        } finally {
          await session.endSession();
        }
      })();
      // Resolve only once the guard is held. Starting the competing write any
      // earlier lets it win the lock and commit first, which is a valid order.
      await Promise.race([lockedPromise, txPromise]);
      return { done: txPromise };
    };

    // 1) Cap write-skew barrier: TxA inserts project #200 while paused; storeB
    // starts concurrently and MUST conflict, retry after TxA commits, and fail 409.
    const capOwner = { userId: 'u-skew-cap', username: 'skewcap', companyId: 'c-skew-cap' };
    const capGuardId = JSON.stringify([capOwner.userId, capOwner.companyId]);
    await raceProjectsA.insertMany(Array.from({ length: WORKSPACE_MAX_PROJECTS - 1 }, (_, i) =>
      seededProject(capOwner.userId, capOwner.companyId, i)));
    await guardsCol.updateOne({ _id: capGuardId }, { $setOnInsert: { ownerUserId: capOwner.userId, ownerCompanyId: capOwner.companyId, version: 0 } }, { upsert: true });
    const capTx = await runHeldTx(capGuardId, async (session) => {
      await raceProjectsA.insertOne(seededProject(capOwner.userId, capOwner.companyId, WORKSPACE_MAX_PROJECTS), { session });
    });
    const capContender = storeB.createProject({ user: capOwner, payload: { name: 'Skew overflow' } })
      .then(() => ({ status: 201 }))
      .catch((error) => ({ status: error.status, code: error.code }));
    const [, capResult] = await Promise.all([capTx.done, capContender]);
    assert.deepEqual(capResult, { status: 409, code: 'WORKSPACE_LIMIT_REACHED' });
    assert.equal(await raceProjectsA.countDocuments({ ownerUserId: capOwner.userId, ownerCompanyId: capOwner.companyId }), WORKSPACE_MAX_PROJECTS);

    // 2) Delete-vs-move write-skew barrier: TxA deletes project P while paused
    // (P is still visible to stale snapshots); storeB tries to move set S into P
    // with new name/note/rows and MUST reject 400 with zero partial mutation.
    const skewUser = { userId: 'u-skew-ref', username: 'skewref', companyId: 'c-skew-ref' };
    const refGuardId = JSON.stringify([skewUser.userId, skewUser.companyId]);
    const proj1 = await storeA.createProject({ user: skewUser, payload: { name: 'Skew target 1' } });
    const set1 = await storeA.createSet({
      user: skewUser,
      payload: {
        name: 'Intact name',
        note: 'Intact note',
        projectId: null,
        query: { source: 'stock', queries: ['CCO'] },
        rows: [{ id: 'ORIG', collection: 'stock' }],
      },
    });
    const moveTx = await runHeldTx(refGuardId, async (session) => {
      await raceProjectsA.deleteOne({ ownerUserId: skewUser.userId, ownerCompanyId: skewUser.companyId, projectId: proj1.id }, { session });
    });
    const moveContender = storeB.updateSet({
      user: skewUser,
      id: set1.id,
      payload: {
        projectId: proj1.id,
        name: 'Partial name',
        note: 'Partial note',
        rows: [{ id: 'NEW', collection: 'stock' }],
      },
    })
      .then(() => ({ status: 200 }))
      .catch((error) => ({ status: error.status, code: error.code }));
    const [, moveResult] = await Promise.all([moveTx.done, moveContender]);
    assert.deepEqual(moveResult, { status: 400, code: 'WORKSPACE_PROJECT_NOT_FOUND' });
    assert.equal(await storeA.getProject({ user: skewUser, id: proj1.id }), null);
    const setAfterMove = await storeA.getSet({ user: skewUser, id: set1.id });
    assert.equal(setAfterMove.projectId, null);
    assert.equal(setAfterMove.name, 'Intact name');
    assert.equal(setAfterMove.note, 'Intact note');
    assert.deepEqual(setAfterMove.rows, [{ id: 'ORIG', collection: 'stock' }]);
    assert.equal(setAfterMove.updatedAt, set1.updatedAt);

    // 3) Delete-vs-createSet write-skew barrier: TxA deletes project P2 while
    // paused; storeB tries to create a set linked to P2 and MUST reject 400
    // with zero orphaned sets.
    const proj2 = await storeA.createProject({ user: skewUser, payload: { name: 'Skew target 2' } });
    const createTx = await runHeldTx(refGuardId, async (session) => {
      await raceProjectsA.deleteOne({ ownerUserId: skewUser.userId, ownerCompanyId: skewUser.companyId, projectId: proj2.id }, { session });
    });
    const createContender = storeB.createSet({ user: skewUser, payload: raceSetPayload(proj2.id) })
      .then(() => ({ status: 201 }))
      .catch((error) => ({ status: error.status, code: error.code }));
    const [, createResult] = await Promise.all([createTx.done, createContender]);
    assert.deepEqual(createResult, { status: 400, code: 'WORKSPACE_PROJECT_NOT_FOUND' });
    assert.equal(await raceSetsA.countDocuments({ ownerUserId: skewUser.userId, ownerCompanyId: skewUser.companyId, projectId: proj2.id }), 0);
  });

  await check('guard self-heals if removed externally and never silently downgrades on tx failure', async () => {
    const healUser = { userId: 'u-heal', username: 'heal', companyId: 'c-heal' };
    const healGuardId = JSON.stringify([healUser.userId, healUser.companyId]);
    const p1 = await storeA.createProject({ user: healUser, payload: { name: 'Before guard drop' } });
    // Simulate external deletion of the guard doc while cached in knownGuards.
    await raceClientA.db().collection('workspace_guards').deleteOne({ _id: healGuardId });
    const p2 = await storeA.createProject({ user: healUser, payload: { name: 'After guard drop' } });
    assert.ok(p2.id);
    assert.ok(await raceClientA.db().collection('workspace_guards').findOne({ _id: healGuardId }));
    await storeA.deleteProject({ user: healUser, id: p1.id });
    await storeA.deleteProject({ user: healUser, id: p2.id });

    // A failing guard collection inside transactions mode must surface an error
    // rather than silently retrying outside a transaction.
    let writeCount = 0;
    const brokenGuardStore = new MongoWorkspaceStore(() => raceProjectsA, () => raceSetsA, {
      getClient: () => raceClientA,
      getGuards: () => ({
        updateOne: async (_filter, _update, opts) => {
          if (opts?.session) {
            writeCount += 1;
            throw new Error('simulated tx failure');
          }
          return { matchedCount: 1, upsertedCount: 0 };
        },
      }),
    });
    assert.equal(await brokenGuardStore.ready(), 'transactions');
    await assert.rejects(
      () => brokenGuardStore.createProject({ user: healUser, payload: { name: 'Must fail' } }),
      /simulated tx failure/
    );
    assert.equal(writeCount, 1);
    assert.equal(await raceProjectsA.countDocuments({ ownerUserId: healUser.userId, ownerCompanyId: healUser.companyId, name: 'Must fail' }), 0);
  });

  console.log(`\nworkspace (replica set): ${passed} total passed`);
} finally {
  await raceClientA.close();
  await raceClientB.close();
  await replSet.stop();
}
