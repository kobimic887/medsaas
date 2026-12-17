// Scientific proxy tests: upstream 401 -> 502 (never a browser session logout),
// GROMACS service secret + session-derived workspace ownership, path-escape
// refusals, size-limited uploads, JSON workflow forwarding, and busy responses.
//
// Run: SERVER_RUNTIME=bun bun test/scientific-services.test.mjs

import http from 'node:http';
import express from 'express';

let passed = 0;
let failed = 0;

function check(label, condition, extra = '') {
  if (condition) {
    console.log(`  PASS ${label}`);
    passed += 1;
  } else {
    console.log(`  FAIL ${label} ${extra}`);
    failed += 1;
  }
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    server.on('error', reject);
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

let nextUpstream = { status: 200, body: { ok: true } };
let customHandler = null;
const recordedRequests = [];

const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const rawBody = Buffer.concat(chunks);
    recordedRequests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: rawBody,
      text: rawBody.toString('utf8'),
    });

    if (nextUpstream.drop) {
      req.socket.destroy();
      return;
    }
    if (customHandler) {
      customHandler(req, res, rawBody);
      return;
    }
    const headers = {
      'Content-Type': nextUpstream.contentType || 'application/json',
      ...(nextUpstream.headers || {}),
    };
    res.writeHead(nextUpstream.status, headers);
    if (Buffer.isBuffer(nextUpstream.rawBody)) {
      res.end(nextUpstream.rawBody);
    } else if (typeof nextUpstream.body === 'string') {
      res.end(nextUpstream.body);
    } else {
      res.end(JSON.stringify(nextUpstream.body));
    }
  });
});

const upstreamPort = await listen(upstream);
process.env.GROMACS_API_BASE = `http://127.0.0.1:${upstreamPort}`;
process.env.GROMACS_API_SECRET = 'test-gromacs-secret-123';
process.env.GROMACS_MAX_UPLOAD_BYTES = '1024';
process.env.GLIOBLASTOMA_API_BASE = `http://127.0.0.1:${upstreamPort}`;

const {
  default: router,
  relayUpstreamStatus,
  gromacsOwnerKey,
  validateWorkspaceRelativePath,
} = await import('../routes/scientificServices.js');

// Test harness simulates authenticateToken + requireActiveUser via x-test-user /
// x-test-company headers. Production derives req.user solely from verified JWT + DB.
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const username = req.headers['x-test-user'];
  const companyId = req.headers['x-test-company'];
  if (username !== '__none__') {
    req.user = {
      username: typeof username === 'string' ? username : 'alice',
      companyId: typeof companyId === 'string' ? companyId : 'company-a',
    };
  }
  next();
});
app.use(router);
const appServer = http.createServer(app);
const appPort = await listen(appServer);
const BASE = `http://127.0.0.1:${appPort}`;

console.log('scientificServices:\n');

check('relayUpstreamStatus maps upstream 401 → 502', relayUpstreamStatus(401) === 502);
check('relayUpstreamStatus keeps 403', relayUpstreamStatus(403) === 403);
check('relayUpstreamStatus keeps 400', relayUpstreamStatus(400) === 400);
check('relayUpstreamStatus keeps 200', relayUpstreamStatus(200) === 200);

// Owner key isolation checks
const ownerAliceCoA = gromacsOwnerKey({ username: 'alice', companyId: 'company-a' });
const ownerBobCoA = gromacsOwnerKey({ username: 'bob', companyId: 'company-a' });
const ownerAliceCoB = gromacsOwnerKey({ username: 'alice', companyId: 'company-b' });
check('ownerKey is a 64-char hex digest', /^[0-9a-f]{64}$/.test(ownerAliceCoA));
check('ownerKey isolates users within same company', ownerAliceCoA !== ownerBobCoA);
check('ownerKey isolates same username across companies', ownerAliceCoA !== ownerAliceCoB);
check('ownerKey returns null without username', gromacsOwnerKey({ companyId: 'company-a' }) === null);

// Path validator checks
check('validateWorkspaceRelativePath accepts simple file', validateWorkspaceRelativePath('protein.pdb') === 'protein.pdb');
check('validateWorkspaceRelativePath accepts nested file', validateWorkspaceRelativePath('sub/protein.pdb') === 'sub/protein.pdb');
check('validateWorkspaceRelativePath rejects ..', validateWorkspaceRelativePath('../secret.pdb') === null);
check('validateWorkspaceRelativePath rejects nested ..', validateWorkspaceRelativePath('a/../../secret.pdb') === null);
check('validateWorkspaceRelativePath rejects absolute path', validateWorkspaceRelativePath('/etc/passwd') === null);
check('validateWorkspaceRelativePath rejects backslash', validateWorkspaceRelativePath('a\\b.pdb') === null);
check('validateWorkspaceRelativePath rejects hidden segment', validateWorkspaceRelativePath('.jobs.json') === null);
check('validateWorkspaceRelativePath rejects leading dash', validateWorkspaceRelativePath('-flag.pdb') === null);

{
  nextUpstream = { status: 401, body: { error: 'gromacs secret rejected' } };
  const response = await fetch(`${BASE}/gromacs/info`);
  const body = await response.json();
  check('proxy remaps upstream 401 to 502', response.status === 502, `got ${response.status}`);
  check('proxy 401 remap keeps upstream payload', body.error === 'gromacs secret rejected');
}

{
  nextUpstream = { status: 403, body: { error: 'quota' } };
  const response = await fetch(`${BASE}/gromacs/info`);
  check('proxy forwards upstream 403', response.status === 403, `got ${response.status}`);
}

{
  recordedRequests.length = 0;
  nextUpstream = { status: 200, body: { version: 'test' } };
  const response = await fetch(`${BASE}/gromacs/info`);
  const body = await response.json();
  check('proxy forwards upstream 200', response.status === 200 && body.version === 'test');
  check(
    'proxy attaches X-Gromacs-Secret header',
    recordedRequests.at(-1)?.headers['x-gromacs-secret'] === 'test-gromacs-secret-123'
  );
}

// Missing user identity returns 403 (never 401)
{
  const response = await fetch(`${BASE}/gromacs/jobs`, {
    headers: { 'x-test-user': '__none__' },
  });
  check('missing session user on owner route returns 403, never 401', response.status === 403, `got ${response.status}`);
}

// Workflow allowlist & JSON body forwarding (the 422 fix)
{
  const invalid = await fetch(`${BASE}/gromacs/workflows/not%20valid`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  check('invalid workflow id is 400', invalid.status === 400, `got ${invalid.status}`);

  const unsupported = await fetch(`${BASE}/gromacs/workflows/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  check('unsupported workflow name is 400', unsupported.status === 400, `got ${unsupported.status}`);

  recordedRequests.length = 0;
  nextUpstream = { status: 200, body: { job_id: '11111111-1111-1111-1111-111111111111', status: 'queued' } };
  const workflowPayload = {
    pdb_file: 'protein.pdb',
    force_field: 'oplsaa',
    water: 'spce',
    output_prefix: 'processed',
  };
  const ok = await fetch(`${BASE}/gromacs/workflows/pdb2gmx`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // Attempt to spoof both owner and secret from the browser
      'X-Pyxis-Owner': '0'.repeat(64),
      'X-Gromacs-Secret': 'spoofed-secret',
      'x-test-user': 'alice',
      'x-test-company': 'company-a',
    },
    body: JSON.stringify(workflowPayload),
  });
  const okBody = await ok.json();
  const reqSeen = recordedRequests.at(-1);
  check('workflow POST forwards JSON body cleanly (not query params)', ok.status === 200 && okBody.status === 'queued', `got ${ok.status}`);
  check('workflow upstream URL has no query string', reqSeen?.url === '/workflows/pdb2gmx', `url=${reqSeen?.url}`);
  check('workflow upstream body matches JSON payload', JSON.parse(reqSeen?.text || '{}').pdb_file === 'protein.pdb');
  check('client-spoofed X-Pyxis-Owner is ignored in favor of session owner', reqSeen?.headers['x-pyxis-owner'] === ownerAliceCoA);
  check('client-spoofed X-Gromacs-Secret is ignored in favor of server secret', reqSeen?.headers['x-gromacs-secret'] === 'test-gromacs-secret-123');
}

// Busy 503 passthrough
{
  nextUpstream = {
    status: 503,
    headers: { 'Retry-After': '5' },
    body: { error: 'GROMACS is busy running another job.', code: 'GROMACS_BUSY', busy: true },
  };
  const busy = await fetch(`${BASE}/gromacs/workflows/pdb2gmx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pdb_file: 'protein.pdb' }),
  });
  const busyBody = await busy.json();
  check('503 GROMACS_BUSY passes through with Retry-After', busy.status === 503 && busyBody.code === 'GROMACS_BUSY' && busy.headers.get('retry-after') === '5');
}

// Cross-user access checks on job status, logs, cancel, download
{
  const jobId = '22222222-2222-2222-2222-222222222222';
  customHandler = (req, res) => {
    const owner = req.headers['x-pyxis-owner'];
    if (req.url.startsWith(`/jobs/${jobId}`) || req.url.startsWith('/files/download/protein.pdb')) {
      if (owner !== ownerAliceCoA) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found', code: 'NOT_FOUND' }));
        return;
      }
      if (req.url.startsWith('/files/download/')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ATOM 1 CA ALA');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ job_id: jobId, status: 'completed', logs: 'done' }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  };

  const aliceJob = await fetch(`${BASE}/gromacs/jobs/${jobId}`, {
    headers: { 'x-test-user': 'alice', 'x-test-company': 'company-a' },
  });
  const bobJob = await fetch(`${BASE}/gromacs/jobs/${jobId}`, {
    headers: { 'x-test-user': 'bob', 'x-test-company': 'company-a' },
  });
  const otherCoAliceJob = await fetch(`${BASE}/gromacs/jobs/${jobId}`, {
    headers: { 'x-test-user': 'alice', 'x-test-company': 'company-b' },
  });
  check('owner can read job status', aliceJob.status === 200);
  check('different user in same company cannot read job status', bobJob.status === 404);
  check('same username in different company cannot read job status', otherCoAliceJob.status === 404);

  const bobLogs = await fetch(`${BASE}/gromacs/jobs/${jobId}/logs`, {
    headers: { 'x-test-user': 'bob', 'x-test-company': 'company-a' },
  });
  const bobCancel = await fetch(`${BASE}/gromacs/jobs/${jobId}/cancel`, {
    method: 'POST',
    headers: { 'x-test-user': 'bob', 'x-test-company': 'company-a' },
  });
  const aliceDownload = await fetch(`${BASE}/gromacs/files/download?path=protein.pdb`, {
    headers: { 'x-test-user': 'alice', 'x-test-company': 'company-a' },
  });
  const bobDownload = await fetch(`${BASE}/gromacs/files/download?path=protein.pdb`, {
    headers: { 'x-test-user': 'bob', 'x-test-company': 'company-a' },
  });
  check('cross-user job logs blocked', bobLogs.status === 404);
  check('cross-user job cancel blocked', bobCancel.status === 404);
  check('owner can download workspace file', aliceDownload.status === 200 && (await aliceDownload.text()) === 'ATOM 1 CA ALA');
  check('cross-user download blocked', bobDownload.status === 404);

  customHandler = null;
}

// Path escape attempts rejected at Express boundary before reaching upstream
{
  recordedRequests.length = 0;
  const badJob = await fetch(`${BASE}/gromacs/jobs/job$id`);
  check('invalid job id is 400', badJob.status === 400, `got ${badJob.status}`);

  const dotDotDownload = await fetch(`${BASE}/gromacs/files/download?path=../secret.pdb`);
  const absDownload = await fetch(`${BASE}/gromacs/files/download?path=/etc/passwd`);
  const hiddenDownload = await fetch(`${BASE}/gromacs/files/download?path=.jobs.json`);
  const dotDotDelete = await fetch(`${BASE}/gromacs/files?path=a/../../secret.pdb`, { method: 'DELETE' });
  const dotDotList = await fetch(`${BASE}/gromacs/files/list?subdir=../other`);
  check('download rejects .. traversal with 400', dotDotDownload.status === 400);
  check('download rejects absolute path with 400', absDownload.status === 400);
  check('download rejects hidden file with 400', hiddenDownload.status === 400);
  check('delete rejects .. traversal with 400', dotDotDelete.status === 400);
  check('list rejects .. subdir with 400', dotDotList.status === 400);
  check('rejected path escapes never contact upstream', recordedRequests.length === 0, `hits=${recordedRequests.length}`);
}

// Upload validation & size limits
{
  recordedRequests.length = 0;
  nextUpstream = { status: 200, body: { success: true, filename: 'protein.pdb', path: 'protein.pdb', size: 12 } };

  const goodForm = new FormData();
  goodForm.append('file', new Blob(['ATOM 1 CA AL'], { type: 'text/plain' }), 'protein.pdb');
  const goodUpload = await fetch(`${BASE}/gromacs/files/upload`, {
    method: 'POST',
    headers: { 'x-test-user': 'alice', 'x-test-company': 'company-a' },
    body: goodForm,
  });
  const goodBody = await goodUpload.json();
  check('valid multipart upload succeeds', goodUpload.status === 200 && goodBody.filename === 'protein.pdb', `got ${goodUpload.status}`);
  check('upload forwards owner and secret headers', recordedRequests.at(-1)?.headers['x-pyxis-owner'] === ownerAliceCoA && recordedRequests.at(-1)?.headers['x-gromacs-secret'] === 'test-gromacs-secret-123');

  recordedRequests.length = 0;
  const escapeNameForm = new FormData();
  escapeNameForm.append('file', new Blob(['ATOM'], { type: 'text/plain' }), '../escape.pdb');
  const escapeNameRes = await fetch(`${BASE}/gromacs/files/upload`, {
    method: 'POST',
    body: escapeNameForm,
  });
  check('upload rejects .. filename with 400', escapeNameRes.status === 400, `got ${escapeNameRes.status}`);

  const escapeSubdirForm = new FormData();
  escapeSubdirForm.append('file', new Blob(['ATOM'], { type: 'text/plain' }), 'ok.pdb');
  const escapeSubdirRes = await fetch(`${BASE}/gromacs/files/upload?subdir=../escape`, {
    method: 'POST',
    body: escapeSubdirForm,
  });
  check('upload rejects .. subdir with 400', escapeSubdirRes.status === 400, `got ${escapeSubdirRes.status}`);

  const emptyForm = new FormData();
  emptyForm.append('file', new Blob([], { type: 'text/plain' }), 'empty.pdb');
  const emptyRes = await fetch(`${BASE}/gromacs/files/upload`, {
    method: 'POST',
    body: emptyForm,
  });
  check('empty upload rejected with 400', emptyRes.status === 400, `got ${emptyRes.status}`);

  const bigForm = new FormData();
  bigForm.append('file', new Blob(['A'.repeat(2048)], { type: 'text/plain' }), 'big.pdb');
  const bigRes = await fetch(`${BASE}/gromacs/files/upload`, {
    method: 'POST',
    body: bigForm,
  });
  const bigBody = await bigRes.json();
  check('oversized upload rejected with 413 FILE_TOO_LARGE', bigRes.status === 413 && bigBody.code === 'FILE_TOO_LARGE', `got ${bigRes.status}`);
  check('rejected uploads never hit upstream', recordedRequests.length === 0, `hits=${recordedRequests.length}`);
}

// Upstream down
{
  nextUpstream = { drop: true };
  const response = await fetch(`${BASE}/glioblastoma/predict`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ smiles: 'C' }),
  });
  const body = await response.json();
  check('upstream down is 502', response.status === 502, `got ${response.status}`);
  check('upstream down names the failure', body.error === 'Upstream scientific service unavailable');
}

// Unset base / missing service secret
{
  const saved = {
    g: process.env.GROMACS_API_BASE,
    gs: process.env.GROMACS_API_SECRET,
    b: process.env.GLIOBLASTOMA_API_BASE,
  };
  delete process.env.GROMACS_API_BASE;
  process.env.GLIOBLASTOMA_API_BASE = '  ';
  recordedRequests.length = 0;
  nextUpstream = { status: 200, body: { ok: true } };

  const info = await fetch(`${BASE}/gromacs/info`);
  const infoBody = await info.json();
  check('unset GROMACS is 503 not configured', info.status === 503 && infoBody.code === 'SERVICE_NOT_CONFIGURED', `got ${info.status}`);

  const predict = await fetch(`${BASE}/glioblastoma/predict`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ smiles: 'C' }),
  });
  check('blank glioblastoma base is 503 not configured', predict.status === 503, `got ${predict.status}`);

  const workflow = await fetch(`${BASE}/gromacs/workflows/pdb2gmx`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  check('unset GROMACS workflow is 503', workflow.status === 503, `got ${workflow.status}`);

  const health = await (await fetch(`${BASE}/platform/health`)).json();
  check('health reports not_configured for both', health.checks.gromacs.status === 'not_configured'
    && health.checks.glioblastoma.status === 'not_configured', JSON.stringify(health.checks));
  check('not-configured paths never contact any upstream', recordedRequests.length === 0, `hits=${recordedRequests.length}`);

  // Base set, but secret missing -> still refuses with 503
  process.env.GROMACS_API_BASE = saved.g;
  delete process.env.GROMACS_API_SECRET;
  const noSecretInfo = await fetch(`${BASE}/gromacs/info`);
  const noSecretHealth = await (await fetch(`${BASE}/platform/health`)).json();
  check('missing GROMACS_API_SECRET refuses with 503', noSecretInfo.status === 503, `got ${noSecretInfo.status}`);
  check('missing GROMACS_API_SECRET reports not_configured in platform health', noSecretHealth.checks.gromacs.status === 'not_configured');
  check('missing secret never contacts upstream', recordedRequests.length === 0, `hits=${recordedRequests.length}`);

  process.env.GROMACS_API_SECRET = saved.gs;
  process.env.GLIOBLASTOMA_API_BASE = saved.b;
  const restored = await fetch(`${BASE}/gromacs/info`);
  check('configured base and secret are read per request', restored.status === 200, `got ${restored.status}`);
}

await close(appServer);
await close(upstream);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

