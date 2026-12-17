import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import fetch from 'node-fetch';

const router = express.Router();

// No default endpoints. The former localhost:8001 default for GROMACS is the
// convertSTR port, so its /health answered 200 and reported a GROMACS service
// that did not exist. An unset base is "not configured" (503), never a guess.
const SERVICE_ENV = { gromacs: 'GROMACS_API_BASE', glioblastoma: 'GLIOBLASTOMA_API_BASE' };
const SERVICE_LABEL = { gromacs: 'GROMACS', glioblastoma: 'Glioblastoma prediction' };

const ALLOWED_GROMACS_WORKFLOWS = new Set([
  'pdb2gmx',
  'editconf',
  'solvate',
  'genion',
  'grompp',
  'mdrun',
  'energy',
  'trjconv',
]);
const JOB_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const TEMPLATE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,123}\.mdp$/;
const DEFAULT_GROMACS_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 128 * 1024;

export function serviceBase(name, env = process.env) {
  const raw = String(env[SERVICE_ENV[name]] || '').trim();
  return raw ? raw.replace(/\/$/, '') : null;
}

export function gromacsSecret(env = process.env) {
  const raw = String(env.GROMACS_API_SECRET || '').trim();
  return raw || null;
}

export function gromacsMaxUploadBytes(env = process.env) {
  const raw = Number(env.GROMACS_MAX_UPLOAD_BYTES);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return DEFAULT_GROMACS_MAX_UPLOAD_BYTES;
}

// Derived solely from the verified session (company + username), never from a
// client header or request body. Usernames are unique per company, so both
// fields are included in the workspace key.
export function gromacsOwnerKey(user) {
  if (typeof user?.username !== 'string' || !user.username.trim()) return null;
  const company = user.companyId == null ? '' : String(user.companyId).trim();
  return createHash('sha256')
    .update(`gromacs\0${company}\0${user.username.trim()}`)
    .digest('hex');
}

export function validateWorkspaceRelativePath(raw, { allowRoot = false } = {}) {
  if (typeof raw !== 'string') return null;
  if (raw.includes('\0')) return null;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) < 32) return null;
  }
  if (raw.includes('\\')) return null;

  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '.') {
    return allowRoot ? '' : null;
  }
  if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) return null;

  const parts = trimmed.split('/');
  for (const part of parts) {
    if (!part) return null;
    if (part === '.' || part === '..') return null;
    if (part.startsWith('.') || part.startsWith('-')) return null;
    if (part.length > 255) return null;
  }
  return parts.join('/');
}

function validateUploadFilename(raw) {
  if (typeof raw !== 'string' || raw.includes('/') || raw.includes('\\')) return null;
  const normalized = validateWorkspaceRelativePath(raw, { allowRoot: false });
  if (!normalized || normalized.includes('/')) return null;
  return normalized;
}

function encodePathSegments(relPath) {
  return relPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function refuseNotConfigured(res, name, customMessage) {
  return res.status(503).json({
    code: 'SERVICE_NOT_CONFIGURED',
    error: customMessage || `${SERVICE_LABEL[name]} is not configured on this server. No credits were charged.`,
  });
}

function resolveGromacsConfig(res) {
  const base = serviceBase('gromacs');
  if (!base) {
    refuseNotConfigured(res, 'gromacs');
    return null;
  }
  const secret = gromacsSecret();
  if (!secret) {
    refuseNotConfigured(
      res,
      'gromacs',
      'GROMACS service secret is not configured on this server. No credits were charged.'
    );
    return null;
  }
  return { base, secret };
}

function requireGromacsOwner(req, res, next) {
  const ownerKey = gromacsOwnerKey(req.user);
  if (!ownerKey) {
    return res.status(403).json({
      code: 'GROMACS_OWNER_UNKNOWN',
      error: 'Your account cannot access a GROMACS workspace.',
    });
  }
  req.gromacsOwnerKey = ownerKey;
  return next();
}

function proxyService(name, path, options) {
  return (req, res) => {
    const base = serviceBase(name);
    if (!base) return refuseNotConfigured(res, name);
    return proxyJson(req, res, `${base}${typeof path === 'function' ? path(req) : path}`, options);
  };
}

// Same contract as server/index.js: these proxies already ran authenticateToken,
// so an upstream 401 is the service's credentials failing — never a user session.
// Forwarding 401 would trip the SPA interceptor and log the caller out.
export function relayUpstreamStatus(status) {
  return status === 401 ? 502 : status;
}

async function proxyJson(req, res, targetUrl, options = {}) {
  try {
    const method = options.method || req.method;
    const headers = {
      ...(options.headers || {}),
    };
    const hasBody = !options.noBody && (
      options.body !== undefined || (method !== 'GET' && method !== 'DELETE' && method !== 'HEAD')
    );
    if (hasBody && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(targetUrl, {
      method,
      headers,
      body: hasBody
        ? (options.body !== undefined ? options.body : JSON.stringify(req.body ?? {}))
        : undefined,
    });

    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json')
      ? await response.json()
      : await response.text();

    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) {
      res.set('Retry-After', retryAfter);
    }
    res.set('Cache-Control', 'no-store');
    return res.status(relayUpstreamStatus(response.status)).send(payload);
  } catch (error) {
    console.error(`Proxy error for ${targetUrl}:`, error);
    return res.status(502).json({
      error: 'Upstream scientific service unavailable',
      service: targetUrl,
      details: error.message,
    });
  }
}

function gromacsProxy(pathBuilder, { method, requireOwner = true, bodyBuilder, noBody = false } = {}) {
  const handler = (req, res) => {
    const cfg = resolveGromacsConfig(res);
    if (!cfg) return;
    const headers = {
      'X-Gromacs-Secret': cfg.secret,
      ...(requireOwner ? { 'X-Pyxis-Owner': req.gromacsOwnerKey } : {}),
    };
    const targetPath = typeof pathBuilder === 'function' ? pathBuilder(req) : pathBuilder;
    const body = bodyBuilder ? bodyBuilder(req) : undefined;
    return proxyJson(req, res, `${cfg.base}${targetPath}`, {
      method,
      headers,
      noBody,
      ...(body !== undefined ? { body } : {}),
    });
  };
  return requireOwner ? [requireGromacsOwner, handler] : [handler];
}

function readStreamWithLimit(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      reject(err);
    };

    const onData = (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        const err = new Error('Upload body exceeds maximum size');
        err.code = 'FILE_TOO_LARGE';
        fail(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    };

    const onError = (err) => fail(err);

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

router.get('/platform/health', async (_req, res) => {
  const checks = {};

  for (const name of ['gromacs', 'glioblastoma']) {
    const baseUrl = serviceBase(name);
    const hasSecret = name !== 'gromacs' || Boolean(gromacsSecret());
    const path = '/health';
    if (!baseUrl || !hasSecret) {
      checks[name] = { status: 'not_configured' };
      continue;
    }
    try {
      const response = await fetch(`${baseUrl}${path}`, { method: 'GET' });
      checks[name] = {
        status: response.ok ? 'healthy' : 'unhealthy',
        baseUrl,
        statusCode: response.status,
      };
    } catch (error) {
      checks[name] = { status: 'unhealthy', baseUrl, error: error.message };
    }
  }

  res.json({ checks, timestamp: new Date().toISOString() });
});

router.post('/glioblastoma/predict', proxyService('glioblastoma', '/predict', { method: 'POST' }));

router.post('/glioblastoma/batch-predict', proxyService('glioblastoma', '/batch_predict', { method: 'POST' }));

router.get('/gromacs/health', ...gromacsProxy('/health', { method: 'GET', requireOwner: false }));

router.get('/gromacs/info', ...gromacsProxy('/info', { method: 'GET', requireOwner: false }));

router.get('/gromacs/templates', ...gromacsProxy('/templates/list', { method: 'GET', requireOwner: false }));

router.post('/gromacs/templates/:name/copy', requireGromacsOwner, (req, res) => {
  const name = String(req.params.name || '');
  if (!TEMPLATE_NAME_RE.test(name) || name.includes('..')) {
    return res.status(400).json({ error: 'Invalid template filename.', code: 'INVALID_PATH' });
  }
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const subdir = body.subdir == null ? '' : validateWorkspaceRelativePath(String(body.subdir), { allowRoot: true });
  if (subdir === null) {
    return res.status(400).json({ error: 'Invalid target directory path.', code: 'INVALID_PATH' });
  }
  let targetName;
  if (body.target_name != null && body.target_name !== '') {
    targetName = validateUploadFilename(String(body.target_name));
    if (!targetName) {
      return res.status(400).json({ error: 'Invalid target filename.', code: 'INVALID_PATH' });
    }
  }
  const cfg = resolveGromacsConfig(res);
  if (!cfg) return;
  return proxyJson(req, res, `${cfg.base}/templates/${encodeURIComponent(name)}/copy`, {
    method: 'POST',
    headers: {
      'X-Gromacs-Secret': cfg.secret,
      'X-Pyxis-Owner': req.gromacsOwnerKey,
    },
    body: JSON.stringify({ subdir, ...(targetName ? { target_name: targetName } : {}) }),
  });
});

router.post('/gromacs/files/upload', requireGromacsOwner, async (req, res) => {
  const cfg = resolveGromacsConfig(res);
  if (!cfg) return;

  const contentType = String(req.headers['content-type'] || '');
  if (!/^multipart\/form-data\b/i.test(contentType)) {
    return res.status(400).json({
      error: 'File uploads must be sent as multipart/form-data.',
      code: 'INVALID_UPLOAD',
    });
  }

  const maxBytes = gromacsMaxUploadBytes();
  const maxMb = Math.round((maxBytes / (1024 * 1024)) * 100) / 100;
  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > maxBytes + MULTIPART_OVERHEAD_BYTES) {
    return res.status(413).json({
      error: `File exceeds the maximum upload size of ${maxMb} MB.`,
      code: 'FILE_TOO_LARGE',
      maxUploadBytes: maxBytes,
    });
  }

  const querySubdirRaw = req.query.subdir == null ? '' : String(req.query.subdir);
  const querySubdir = validateWorkspaceRelativePath(querySubdirRaw, { allowRoot: true });
  if (querySubdir === null) {
    return res.status(400).json({ error: 'Invalid upload directory path.', code: 'INVALID_PATH' });
  }

  let rawBody;
  try {
    rawBody = await readStreamWithLimit(req, maxBytes + MULTIPART_OVERHEAD_BYTES);
  } catch (err) {
    if (err.code === 'FILE_TOO_LARGE') {
      return res.status(413).json({
        error: `File exceeds the maximum upload size of ${maxMb} MB.`,
        code: 'FILE_TOO_LARGE',
        maxUploadBytes: maxBytes,
      });
    }
    return res.status(400).json({ error: 'Failed to read upload body.', code: 'INVALID_UPLOAD' });
  }

  let parsedForm;
  try {
    parsedForm = await new Response(rawBody, {
      headers: { 'content-type': contentType },
    }).formData();
  } catch {
    return res.status(400).json({ error: 'Malformed multipart upload payload.', code: 'INVALID_UPLOAD' });
  }

  const uploaded = parsedForm.get('file');
  if (!uploaded || typeof uploaded === 'string' || typeof uploaded.arrayBuffer !== 'function') {
    return res.status(400).json({ error: 'A file field is required.', code: 'INVALID_UPLOAD' });
  }

  const safeFilename = validateUploadFilename(uploaded.name);
  if (!safeFilename) {
    return res.status(400).json({ error: 'Invalid upload filename.', code: 'INVALID_PATH' });
  }

  const formSubdirField = parsedForm.get('subdir');
  const effectiveSubdirRaw = querySubdir || (typeof formSubdirField === 'string' ? formSubdirField : '');
  const effectiveSubdir = validateWorkspaceRelativePath(effectiveSubdirRaw, { allowRoot: true });
  if (effectiveSubdir === null) {
    return res.status(400).json({ error: 'Invalid upload directory path.', code: 'INVALID_PATH' });
  }

  if (uploaded.size === 0) {
    return res.status(400).json({ error: 'Uploaded file is empty.', code: 'EMPTY_FILE' });
  }
  if (uploaded.size > maxBytes) {
    return res.status(413).json({
      error: `File exceeds the maximum upload size of ${maxMb} MB.`,
      code: 'FILE_TOO_LARGE',
      maxUploadBytes: maxBytes,
    });
  }

  try {
    const fileBytes = await uploaded.arrayBuffer();
    const upstreamForm = new FormData();
    upstreamForm.append(
      'file',
      new Blob([fileBytes], { type: uploaded.type || 'application/octet-stream' }),
      safeFilename
    );
    const serialized = new Response(upstreamForm);
    const upstreamContentType = serialized.headers.get('content-type');
    const upstreamBody = Buffer.from(await serialized.arrayBuffer());

    const querySuffix = effectiveSubdir ? `?subdir=${encodeURIComponent(effectiveSubdir)}` : '';
    const response = await fetch(`${cfg.base}/files/upload${querySuffix}`, {
      method: 'POST',
      headers: {
        'Content-Type': upstreamContentType,
        'X-Gromacs-Secret': cfg.secret,
        'X-Pyxis-Owner': req.gromacsOwnerKey,
      },
      body: upstreamBody,
    });

    const respType = response.headers.get('content-type') || '';
    const payload = respType.includes('application/json')
      ? await response.json()
      : await response.text();
    res.set('Cache-Control', 'no-store');
    return res.status(relayUpstreamStatus(response.status)).send(payload);
  } catch (error) {
    console.error('GROMACS upload proxy error:', error);
    return res.status(502).json({
      error: 'Upstream scientific service unavailable',
      details: error.message,
    });
  }
});

router.get('/gromacs/files/list', requireGromacsOwner, (req, res) => {
  const subdirRaw = req.query.subdir == null ? '' : String(req.query.subdir);
  const subdir = validateWorkspaceRelativePath(subdirRaw, { allowRoot: true });
  if (subdir === null) {
    return res.status(400).json({ error: 'Invalid directory path.', code: 'INVALID_PATH' });
  }
  const cfg = resolveGromacsConfig(res);
  if (!cfg) return;
  const querySuffix = subdir ? `?subdir=${encodeURIComponent(subdir)}` : '';
  return proxyJson(req, res, `${cfg.base}/files/list${querySuffix}`, {
    method: 'GET',
    headers: {
      'X-Gromacs-Secret': cfg.secret,
      'X-Pyxis-Owner': req.gromacsOwnerKey,
    },
  });
});

async function handleGromacsDownload(req, res) {
  const rawPath = req.query.path != null ? String(req.query.path) : String(req.params[0] || '');
  const normalized = validateWorkspaceRelativePath(rawPath, { allowRoot: false });
  if (!normalized) {
    return res.status(400).json({ error: 'Invalid workspace file path.', code: 'INVALID_PATH' });
  }
  const cfg = resolveGromacsConfig(res);
  if (!cfg) return;

  const targetUrl = `${cfg.base}/files/download/${encodePathSegments(normalized)}`;
  try {
    const response = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        'X-Gromacs-Secret': cfg.secret,
        'X-Pyxis-Owner': req.gromacsOwnerKey,
      },
    });
    res.set('Cache-Control', 'no-store');
    if (!response.ok) {
      const contentType = response.headers.get('content-type') || '';
      const payload = contentType.includes('application/json')
        ? await response.json()
        : await response.text();
      return res.status(relayUpstreamStatus(response.status)).send(payload);
    }

    const basename = normalized.split('/').pop().replace(/["\r\n]/g, '_');
    res.set('Content-Type', response.headers.get('content-type') || 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${basename}"`);
    // Trajectories can be gigabytes: stream them, never buffer in the app process.
    const length = response.headers.get('content-length');
    if (length) res.set('Content-Length', length);
    res.status(200);
    return await pipeline(response.body, res);
  } catch (error) {
    console.error(`Proxy error for ${targetUrl}:`, error);
    if (res.headersSent) return res.destroy();
    res.removeHeader('Content-Length');
    res.removeHeader('Content-Disposition');
    return res.status(502).json({
      error: 'Upstream scientific service unavailable',
      details: error.message,
    });
  }
}

router.get('/gromacs/files/download', requireGromacsOwner, handleGromacsDownload);
router.get('/gromacs/files/download/*', requireGromacsOwner, handleGromacsDownload);

function handleGromacsDelete(req, res) {
  const rawPath = req.query.path != null ? String(req.query.path) : String(req.params[0] || '');
  const normalized = validateWorkspaceRelativePath(rawPath, { allowRoot: false });
  if (!normalized) {
    return res.status(400).json({ error: 'Invalid workspace file path.', code: 'INVALID_PATH' });
  }
  const cfg = resolveGromacsConfig(res);
  if (!cfg) return;
  return proxyJson(req, res, `${cfg.base}/files/delete/${encodePathSegments(normalized)}`, {
    method: 'DELETE',
    headers: {
      'X-Gromacs-Secret': cfg.secret,
      'X-Pyxis-Owner': req.gromacsOwnerKey,
    },
  });
}

router.delete('/gromacs/files', requireGromacsOwner, handleGromacsDelete);
router.delete('/gromacs/files/*', requireGromacsOwner, handleGromacsDelete);

// Encode path segments so they can't traverse (../) or inject into the
// upstream URL. Restrict to the supported workflow allowlist.
router.post('/gromacs/workflows/:workflow', requireGromacsOwner, (req, res) => {
  const workflow = String(req.params.workflow || '');
  if (!ALLOWED_GROMACS_WORKFLOWS.has(workflow)) {
    return res.status(400).json({ error: 'Invalid workflow identifier', code: 'INVALID_WORKFLOW' });
  }
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Workflow payload must be a JSON object', code: 'INVALID_PAYLOAD' });
  }
  const cfg = resolveGromacsConfig(res);
  if (!cfg) return;
  return proxyJson(req, res, `${cfg.base}/workflows/${encodeURIComponent(workflow)}`, {
    method: 'POST',
    headers: {
      'X-Gromacs-Secret': cfg.secret,
      'X-Pyxis-Owner': req.gromacsOwnerKey,
    },
  });
});

router.get('/gromacs/jobs', requireGromacsOwner, (req, res) => {
  const cfg = resolveGromacsConfig(res);
  if (!cfg) return;
  const params = new URLSearchParams();
  if (typeof req.query.status === 'string' && /^[a-z]{1,32}$/.test(req.query.status)) {
    params.set('status', req.query.status);
  }
  if (req.query.limit != null) {
    const limit = Number(req.query.limit);
    if (Number.isInteger(limit) && limit >= 1 && limit <= 500) {
      params.set('limit', String(limit));
    }
  }
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return proxyJson(req, res, `${cfg.base}/jobs${suffix}`, {
    method: 'GET',
    headers: {
      'X-Gromacs-Secret': cfg.secret,
      'X-Pyxis-Owner': req.gromacsOwnerKey,
    },
  });
});

function validateJobId(req, res, next) {
  if (!JOB_ID_RE.test(String(req.params.jobId || ''))) {
    return res.status(400).json({ error: 'Invalid job identifier', code: 'INVALID_JOB_ID' });
  }
  return next();
}

router.get(
  '/gromacs/jobs/:jobId',
  validateJobId,
  ...gromacsProxy((req) => `/jobs/${encodeURIComponent(req.params.jobId)}`, { method: 'GET' })
);

router.get(
  '/gromacs/jobs/:jobId/logs',
  validateJobId,
  ...gromacsProxy((req) => `/jobs/${encodeURIComponent(req.params.jobId)}/logs`, { method: 'GET' })
);

router.post(
  '/gromacs/jobs/:jobId/cancel',
  validateJobId,
  ...gromacsProxy((req) => `/jobs/${encodeURIComponent(req.params.jobId)}/cancel`, {
    method: 'POST',
    noBody: true,
  })
);

router.delete(
  '/gromacs/jobs/:jobId',
  validateJobId,
  ...gromacsProxy((req) => `/jobs/${encodeURIComponent(req.params.jobId)}`, { method: 'DELETE' })
);

export default router;
