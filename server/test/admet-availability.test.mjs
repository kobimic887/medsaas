import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { admetJobsCollectionName } from '../utils/admetQueue.js';
const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const callback = source.split('\n').find(line => line.startsWith("app.put('/api/simulation/:simulationKey/admet'"));
assert.ok(callback && source.indexOf(callback) < source.indexOf("app.use('/api', ensureMongoConnected, authenticateToken"),
  'the worker callback must run before the browser-session middleware');
function route(prefix) {
  const start = source.indexOf(prefix);
  assert.notEqual(start, -1);
  return source.slice(start, source.indexOf('\n});', start) + 4);
}
const guards = source.slice(source.indexOf('function secretsEqual('), source.indexOf('function getPublicAppUrl('));
let progress = "queued";
let handler, manual, callbackAuth, simulation, queued = 0;
const noop = () => {};
const dependencies = {
  app: {
    get(...args) { handler = args.at(-1); },
    post(...args) { manual = args.at(-1); },
    put(_path, _mongo, auth) { callbackAuth = auth; },
  },
  crypto, admetJobsCollectionName,
  ensureMongoConnected: noop, authenticateToken: noop, requireActiveUser: noop,
  buildTenantFilter: () => ({ companyId: 'owned-company' }),
  client: { db: () => ({ collection: (name) => ({ async findOne(query) { if (name === "admet_jobs") return { status: progress, error: "private" }; assert.equal(query.companyId, 'owned-company'); return simulation; } }) }) },
  createAdmetTask: async () => { queued++; return { status: progress, taskId: 'fixture', estimatedProcessingTime: 1 }; },
};
new Function(...Object.keys(dependencies), [
  guards,
  route("app.get('/api/simulation/:simulationKey/admet'"),
  route("app.post('/api/admet/create-task'"),
  'function saveAdmetResult() {}',
  callback,
].join('\n'))(...Object.values(dependencies));
async function invoke(fn = handler, secret, query = {}) {
  const res = { code: 200, status(n) { this.code = n; return this; }, json(body) { this.body = body; return this; } };
  await fn({
    query, params: { simulationKey: 'owned' }, user: { username: 'test', companyId: 'owned-company' },
    body: { simulationKey: 'owned', smiles: 'CCO' },
    get(name) { assert.equal(name, 'x-admet-secret'); return secret; },
  }, res, () => { res.code = 'next'; });
  return res;
}
const original = process.env.ADMET_CALLBACK_SECRET;
try {
  delete process.env.PYXIS_STAGING_MODE;
  delete process.env.ADMET_JOBS_COLLECTION;
  delete process.env.ADMET_CALLBACK_SECRET;
  assert.equal((await invoke(callbackAuth)).code, 503);
  simulation = null;
  assert.equal((await invoke(manual)).code, 404);
  assert.equal((await invoke()).code, 404, 'ownership precedes availability');
  simulation = { simulationKey: 'owned', smiles: 'CCO' };
  assert.equal((await invoke(manual)).code, 503);
  assert.equal((await invoke(handler, null, { readOnly: '1' })).code, 503);
  assert.equal(queued, 0);
  const unavailable = await invoke();
  assert.equal(unavailable.code, 503);
  assert.equal(unavailable.body.code, 'SERVICE_NOT_CONFIGURED');
  assert.equal(queued, 0);
  simulation.admet = { prediction: 1 };
  const saved = await invoke();
  assert.equal(saved.code, 200);
  assert.deepEqual(saved.body.admet, simulation.admet);
  assert.equal(queued, 0);
  delete simulation.admet;
  process.env.ADMET_CALLBACK_SECRET = 'fixture-secret-not-a-credential';
  assert.equal((await invoke()).code, 200);
  assert.equal(queued, 1, 'configured pipeline keeps its existing queue path');
  for (progress of ['queued', 'running', 'error', 'done']) {
    const result = await invoke(handler, null, { readOnly: '1' });
    assert.equal(result.body.processing.status, progress === 'done' ? 'error' : progress);
    assert(!JSON.stringify(result.body).includes('private'));
  }
  progress = 'queued';
  assert.equal(queued, 1, 'refresh never queues another prediction');
  process.env.PYXIS_STAGING_MODE = 'true';
  assert.equal((await invoke()).code, 503);
  process.env.ADMET_JOBS_COLLECTION = 'admet_jobs';
  assert.equal((await invoke(manual)).code, 503);
  assert.equal((await invoke(callbackAuth, process.env.ADMET_CALLBACK_SECRET)).code, 503);
  assert.equal(queued, 1);
  process.env.ADMET_JOBS_COLLECTION = 'admet_jobs_staging';
  assert.equal((await invoke(callbackAuth, 'wrong')).code, 403);
  assert.equal((await invoke(callbackAuth)).code, 403);
  assert.equal((await invoke(callbackAuth, process.env.ADMET_CALLBACK_SECRET)).code, 'next');
  assert.equal((await invoke()).code, 200);
  assert.equal(queued, 2);
  console.log('PASS ADMET ownership, availability, saved results, staging isolation, callback 503/403/authenticated');
} finally {
  delete process.env.PYXIS_STAGING_MODE;
  delete process.env.ADMET_JOBS_COLLECTION;
  if (original === undefined) delete process.env.ADMET_CALLBACK_SECRET;
  else process.env.ADMET_CALLBACK_SECRET = original;
}
