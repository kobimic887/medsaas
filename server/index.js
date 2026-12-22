import https from 'https';
import fs from 'fs';
import axios from 'axios';
import { execFile } from 'child_process';
import express from 'express';
import compression from 'compression';
import cors from 'cors';
import fetch from 'node-fetch';
import { MongoClient, ObjectId } from 'mongodb';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import swaggerUi from 'swagger-ui-express';
import swaggerJsdoc from 'swagger-jsdoc';
import 'dotenv/config';
import { configDotenv } from 'dotenv';
import Stripe from 'stripe';
import path from 'path';
import { fileURLToPath } from 'url';
import dns from 'dns/promises';
import net from 'net';
import os from 'os';

import crypto from 'crypto';

// Import email templates
import { escapeHtml, generatePasswordResetEmailHTML, generateInviteEmailHTML, generateVerificationEmailHTML } from './utils/emailTemplates.js';
import { getBrandName, getPlatformName, } from './config/branding.js';
import { sendTitanEmail, testEmailConfiguration } from './utils/emailService.js';
import { validateEmailCredentials, getTitanMailHelp } from './utils/emailDebug.js';
import {
  admetJobsCollectionName,
  admetQueueHealthCheck,
  createAdmetTask,
  ensureAdmetQueueIndexes,
  getQueueStatus,
} from './utils/admetQueue.js';
// "De-SaaS" branding does not remove plans, checkout, roles, or credits.
import { buildPlanCheckoutSessionParams, getPlan, PLAN_CATALOG } from './utils/planCheckout.js';
import { createRetiredCatalogRouter, refuseRetiredCatalog } from './utils/catalogAccessPolicy.js';
import { createOwnedSearch } from './utils/ownedSearch.js';
import { precompressedAssets, staticAssetOptions } from './utils/precompressedAssets.js';
import { FoldMongoStore } from './utils/foldMongoStore.js';
import { createFoldingHistoryRouter } from './routes/foldingHistory.js';
import { createCompoundSearchesRouter } from './routes/compoundSearches.js';
import { CompoundSearchStore } from './utils/compoundSearchStore.js';
import { createWorkspaceRouter } from './routes/workspace.js';
import { MongoWorkspaceStore } from './utils/workspaceStore.js';
import { completeNvidiaFoldResponse, hasFoldCoordinates } from './utils/nvidiaFoldResponse.js';
import { reduceToMinimalSdf, extractSpecificSdfBlock } from './utils/dockingArtifacts.js';
import { configuredDiffDockPoseCount, completedDiffDockResult, resolveDiffDockUrl, resolveDockingUrl, persistedLigandServiceConfig, completedDockingResult, checkDockingResponse, dockingFailureResponse, diffDockFailureResponse } from './utils/diffdockResult.js';
import {
  buildStockSimilarityUrl,
  createStockDatasetResolver,
  DEFAULT_STOCK_FINGERPRINT_TYPE,
  DEFAULT_STOCK_SIMILARITY_METRIC,
  describeStockUpstreamError,
  parseStockSearchQuery,
  relayStockUpstreamStatus,
  stockSearchCapabilities,
  stockSearchConfig,
  StockSearchUnavailableError,
  StockSearchValidationError,
} from './utils/stockSearch.js';
import {
  buildMacrocycleSimilarityUrl,
  createMacrocycleDatasetResolver,
  MacrocycleSearchUnavailableError,
  MacrocycleSearchValidationError,
  MACROCYCLE_SOURCES,
  assertMacrocycleMetricSupported,
  macrocycleSearchConfig,
  macrocycleStatusPayload,
  combinedMacrocycleStatusPayload,
  parseMacrocycleSearchQuery,
  parseMacrocycleSearchSource,
  tagMacrocycleResults,
  tagCombinedMacrocycleResults,
} from './utils/macrocycleSearch.js';
import {
  buildOpenCompoundsStatus,
  OpenCompoundsUnavailableError,
  OpenCompoundsUpstreamError,
  OpenCompoundsValidationError,
  openCompoundsConfig,
  parseOpenCompoundsQuery,
  resultsToCsv,
  resultsToSdf,
  runOpenCompoundsSearch,
  validateAndFingerprint,
  loadRDKit,
} from './utils/openCompounds.js';
import {
  OpenCompoundsAiError,
  parseOpenCompoundsAiBody,
  resolveOpenCompoundsAiRuntime,
  runOpenCompoundsAiSearch,
} from './utils/openCompoundsAi.js';
import {
  DEFAULT_BRAND_PALETTE,
  extractBrandPalette,
  normalizeBrandPalette,
  parseAndNormalizeLogoUpload,
  serializeCompanyBranding
} from './utils/companyBranding.js';
import {
  SIMULATION_LOG_INDEXES,
  buildSimulationLogOwnership,
  buildTenantFilter,
} from './utils/simulationLogs.js';
import { ensureUserTenantOnLogin } from './utils/ensureUserTenant.js';
import {
  buildIdentityConflictFilter,
  buildIsolatedCustomerRecords,
  passwordVersionTag,
  sessionPasswordIsCurrent,
  PASSWORD_MAX_LENGTH,
  validateEmailInput,
  validatePasswordInput,
  validatePublicSignupBody,
  validateUsernameInput,
} from './utils/customerSignup.js';
import {
  claimVerificationEmail,
  isVerificationToken,
  readVerificationToken,
  releaseVerificationEmail,
  signVerificationToken,
} from './utils/emailVerification.js';
import { serializeOrderAddresses } from './utils/orderAddresses.js';
import { isAuthorizedPyxisAdmin, isDemoAccount, parsePyxisAdminUserIds } from './utils/pyxisAdmin.js';
import { createPyxisAdminRouter } from './routes/pyxisAdmin.js';
import { safeUpstreamUrl } from './utils/upstreamRetry.js';
import scientificServicesRouter from './routes/scientificServices.js';
import { createStagingDemoRouter } from './routes/stagingDemo.js';
import { createLinkFragmentsRouter } from './routes/linkFragments.js';
import { createCompoundShopRouter } from './routes/compoundShop.js';
import { handleCompoundShopSession } from './utils/compoundShopOrders.js';
import { withCompoundShopOffersChecked } from './utils/compoundShopSearch.js';
import { createStockAvailability } from './utils/stockAvailability.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables
configDotenv({ path: path.resolve(__dirname, '../.env') });
configDotenv();

// Staging/demo mode (PYXIS_DEMO_MODE=true): a database-free preview on its own
// signing secret. Folding is answered from fixtures; Simulation mirrors the
// read-only ASINEX catalog and, when configured, forwards docking to the real
// providers (owner-authorized). Billing/purchases/email stay refused. Production
// and the normal dev stack leave this unset and are completely unaffected.
const DEMO_MODE = process.env.PYXIS_DEMO_MODE === 'true';
// Full staging runs the normal Mongo-backed app under /staging/ with the same
// production account records. Keep this flag separate from the legacy demo
// router so the client can label the environment truthfully.
const STAGING_MODE = process.env.PYXIS_STAGING_MODE === 'true';
if (DEMO_MODE && STAGING_MODE) {
  console.error('PYXIS_DEMO_MODE and PYXIS_STAGING_MODE cannot both be true.');
  process.exit(1);
}

// In demo mode the server has NO MongoDB and NO Stripe/NVIDIA keys. JWT_SECRET
// is still required — the staging process must run with its OWN signing secret
// so staging tokens can never authenticate against production and vice versa.
const REQUIRED_ENV = DEMO_MODE
  ? ['JWT_SECRET']
  : ['MONGODB_URI', 'JWT_SECRET', 'STRIPE_SECRET_KEY'];
const missingRequiredEnv = REQUIRED_ENV.filter((key) => !process.env[key]);

if (missingRequiredEnv.length > 0) {
  console.error(`Missing required environment variables: ${missingRequiredEnv.join(', ')}`);
  console.error('Create a root .env file from .env.example before starting the app.');
  process.exit(1);
}

if (process.env.JWT_SECRET.length < 32) {
  console.error('JWT_SECRET must be at least 32 characters.');
  process.exit(1);
}

const JWT_SECRET = process.env.JWT_SECRET;
// Session token lifetime. Override with JWT_EXPIRES_IN (any value accepted by
// jsonwebtoken's `expiresIn`, e.g. '12h', '7d', '30d'). Defaults to 7 days so a
// login doesn't silently die after 24h; the client also auto-redirects to
// sign-in on a 401 when a token does expire.
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
// Treat the .env.example placeholder as "not configured" so the webhook fails
// with a clear message instead of a confusing signature-verification error.
const RAW_STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
const STRIPE_WEBHOOK_SECRET = /replace[_-]?me/i.test(RAW_STRIPE_WEBHOOK_SECRET)
  ? ''
  : RAW_STRIPE_WEBHOOK_SECRET;
if (!STRIPE_WEBHOOK_SECRET) {
  console.warn('[stripe] STRIPE_WEBHOOK_SECRET is not set — payment webhooks will be rejected and credits will NOT be granted until it is configured.');
}
const MONGODB_URI = process.env.MONGODB_URI;
const APP_BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');
const FRONTEND_URL = (process.env.FRONTEND_URL || '').replace(/\/$/, '');
const PUBLIC_APP_URL = FRONTEND_URL || APP_BASE_URL;
// Public signup is CLOSED unless explicitly opted into. See POST /api/signup for why.
// Opt in with ALLOW_PUBLIC_SIGNUP=true; anything else, including unset, leaves it shut.
const PUBLIC_SIGNUP_ENABLED = String(process.env.ALLOW_PUBLIC_SIGNUP || '').trim().toLowerCase() === 'true';
// Newest-first cap on /api/simulation-logs. The Control Panel renders a flat table
// with no pagination, so this is a safety ceiling rather than a page size.
const SIMULATION_LOG_PAGE_LIMIT = 500;
const TANIMOTO_API_BASE = (process.env.TANIMOTO_API_BASE || 'http://151.145.91.17:8000').replace(/\/$/, '');

// Stock-compound search (Anna's MOE export imported into a tonomitosql service;
// docs/DATA-STOCK-COMPOUNDS.md). Explicit configuration contract:
//   STOCK_SEARCH_BASE        — defaults to the shared TANIMOTO_API_BASE service so a
//                              live import needs no extra env. Set it to an isolated
//                              stack (e.g. oracleOld scratch :8010) only for
//                              dev/verification — never hardcode that address here.
//   STOCK_SEARCH_DATASET_ID  — pin the numeric dataset id (live import changes ids,
//                              so discovery by name below is the default).
//   STOCK_SEARCH_DATASET_NAME— dataset name used for discovery when the id is unset.
// Resolution is lazy + cached in-process (see stockSearchResolver below); when no
// dataset is provisioned the search routes answer 503 STOCK_SEARCH_UNAVAILABLE so
// the Simulation UI shows a clear unavailable state instead of silently falling
// back to the ASINEX corpus.
const STOCK_SEARCH_CONFIG = stockSearchConfig({ ...process.env, TANIMOTO_API_BASE });
const stockSearchResolver = createStockDatasetResolver({
  config: STOCK_SEARCH_CONFIG,
  // The search service is internal + unauthenticated. Bound quickly so an
  // unreachable host surfaces as unavailable instead of hanging a user search.
  fetchImpl: (url) => fetchWithTimeout(url, { timeoutMs: 10000 }),
});
const MACROCYCLE_SEARCH_CONFIG = macrocycleSearchConfig(process.env);
const macrocycleSearchResolver = createMacrocycleDatasetResolver({
  config: MACROCYCLE_SEARCH_CONFIG,
  fetchImpl: (url) => fetchWithTimeout(url, { timeoutMs: 10000 }),
});
const OPEN_COMPOUNDS_CONFIG = openCompoundsConfig(process.env);
// Opt-in weekly stock availability snapshot (services/owned-search/README.md,
// "Weekly stock availability snapshot"). Unset keeps the imported amounts.
const stockAvailability = createStockAvailability({
  baseUrl: process.env.STOCK_AVAILABILITY_BASE,
  fetchImpl: fetchWithTimeout,
});
// The fallback below targets a retired host. Set SDF_CONVERTER_URL explicitly
// for a working converter; measure the deployed environment before changing it.
// See docs/OPERATIONS.md. This module-scope setting requires a restart to change.
const SDF_CONVERTER_URL = process.env.SDF_CONVERTER_URL || 'http://83.229.87.94:8001/convertSTR';
if (!process.env.SDF_CONVERTER_URL) {
  console.warn('[diffdock] SDF_CONVERTER_URL is not set — falling back to the retired 83:8001 default, which is DOWN. SMILES ligands in /api/diffdock/generate will fail until this points at a live converter (Amsterdam box: https://<BOX_DOMAIN>/convertSTR).');
}
// Default ligand catalog/docking endpoints. Companies override these per-company
// from Company Admin; env vars (if set) seed the defaults for backward compatibility.
const DEFAULT_LIGAND_SERVICE_CONFIG = Object.freeze({
  catalogApiBase: (process.env.ASINEX_API_BASE || 'http://dev.asinex.com:58181').replace(/\/$/, ''),
  stockApiUrl: process.env.ASINEX_STOCK_API_URL || 'https://stock.asinex.com:5443/api/Shop',
  dockingApiUrl: process.env.ASINEX_DOCKING_API_URL || 'https://services.asinex.com:8000/docking',
  diffdockApiUrl: process.env.DIFFDOCK_API_URL || 'https://services.asinex.com:58000/molecular-docking/diffdock/generate'
});

const PASSWORD_POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,}$/;

const stripe = new Stripe(DEMO_MODE ? 'sk_test_pyxis_staging_demo_disabled' : process.env.STRIPE_SECRET_KEY);
if (DEMO_MODE) {
  console.warn('[demo] PYXIS_DEMO_MODE is on — no MongoDB, no Stripe. Folding is fixture-only; supplier catalog routes are retired; docking/DiffDock forward to the real providers only when the corresponding service envs are set (owner-authorized for staging).');
}

const FRONTEND_DIST_PATH = path.resolve(
  __dirname,
  process.env.FRONTEND_DIST || '../client/dist'
);
const FRONTEND_INDEX_PATH = path.join(FRONTEND_DIST_PATH, 'index.html');
const hasFrontendBuild = () => fs.existsSync(FRONTEND_INDEX_PATH);

const app = express();

app.post('/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (DEMO_MODE) {
    return res.status(403).json({
      error: 'Disabled in this staging demo environment. Stripe webhooks are switched off.',
      code: 'DEMO_MODE_DISABLED',
    });
  }
  if (!STRIPE_WEBHOOK_SECRET) {
    return res.status(500).json({ error: 'STRIPE_WEBHOOK_SECRET is not configured' });
  }

  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      req.body,
      req.headers['stripe-signature'],
      STRIPE_WEBHOOK_SECRET
    );
  } catch (error) {
    console.error('Stripe webhook signature verification failed:', error.message);
    return res.status(400).send(`Webhook Error: ${error.message}`);
  }

  try {
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired'].includes(event.type)
      && event.data.object.metadata?.purchaseType === 'pyxis_compounds') {
      await handleCompoundShopSession(event.data.object, {
        orders: client.db().collection('compound_orders'),
        eventType: event.type,
      });
    } else if (event.type === 'checkout.session.completed' ||
      (event.type === 'checkout.session.async_payment_succeeded' && event.data.object.metadata?.purchaseType === 'plan_tokens')) {
      await fulfillCheckoutSession(event.data.object);
    }
    res.json({ received: true });
  } catch (error) {
    console.error('Stripe webhook fulfillment failed:', error);
    res.status(500).json({ error: 'Webhook fulfillment failed' });
  }
});

// FRONTEND_URL may include /staging while the browser's Origin is only its
// scheme and host. Compare origins, not full application URLs.
const allowedOrigins = new Set([APP_BASE_URL, FRONTEND_URL].filter(Boolean).map((value) => {
  try { return new URL(value).origin; } catch { return value; }
}));

// Do not drop this line when resolving a merge: the August merge b0ea769 deleted
// it silently, and every API and structure download went out uncompressed for
// months. nginx does not compress for us. test/request-path.test.mjs guards it.
// Precompressed assets already carry Content-Encoding and are left alone; a range
// response must keep the exact bytes its Content-Range names.
app.use(compression({
  threshold: 1024,
  filter: (req, res) => !res.getHeader('Content-Range')
    && (/^chemical\//.test(String(res.getHeader('Content-Type'))) || compression.filter(req, res)),
}));
// Durable history parses its larger body only after authentication.
const parseJson = express.json({ limit: '8mb' });
app.use((req, res, next) => {
  if (!DEMO_MODE && req.method === 'POST' && /^\/api\/folding-history\/?$/i.test(req.path)) return next();
  return parseJson(req, res, next);
});
app.use(cors({
  origin(origin, callback) {
    // No Origin header (same-origin requests, curl, server-to-server) — allow.
    if (!origin) return callback(null, true);
    if (allowedOrigins.has(origin)) return callback(null, true);
    // An empty allowlist used to reflect ANY origin with credentials. Only keep
    // that permissive behavior outside production (local dev convenience); in
    // production an unconfigured allowlist must not turn into allow-all.
    if (allowedOrigins.size === 0 && process.env.NODE_ENV !== 'production') {
      return callback(null, true);
    }
    // Refuse by omitting the CORS headers, NOT by throwing.
    //
    // Throwing here used to reject the whole request, which Express turned into a
    // 500 — for every path, including index.html and /assets/*.js. Any browser
    // sending an unexpected Origin got a blank white page and a stack trace in the
    // log instead of the app. That is reachable in ordinary operations: an SSH
    // tunnel, hitting the box by IP, or any future staging hostname. It cost a
    // rehearsal here before it could cost a cutover.
    //
    // Omitting the headers is the correct refusal and loses no protection. CORS is
    // enforced by the browser: with no Access-Control-Allow-Origin, a cross-origin
    // page still cannot read the response. A 500 protected nothing extra and broke
    // same-origin serving, which is how this server delivers the entire frontend.
    return callback(null, false);
  },
  credentials: true
}));
app.use('/blobs', express.static(path.join(__dirname, 'blobs')));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // SAMEORIGIN (not DENY) so the dashboard can embed the same-origin Ketcher
  // (/ketcher/index.html) editor and Molstar (/molstar/index.html) viewer iframes.
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

if (DEMO_MODE) {
  // Demo router must run before every production route: it owns the demo auth,
  // fixture predict, folding/simulation history CRUD, catalog refusals and (when
  // the service envs are configured) real docking/DiffDock forwarding; it
  // refuses remaining paid/outbound endpoints with 403 and answers any other
  // /api path with 503 so nothing can silently fall through to the Mongo-backed
  // API or a paid provider.
  app.use(createStagingDemoRouter({ jwtSecret: JWT_SECRET, jwtExpiresIn: JWT_EXPIRES_IN }));
}

// Always enforced: environment settings and company overrides cannot restore
// the retired supplier catalog. Authenticate before explaining its retirement.
app.use(createRetiredCatalogRouter({ middleware: [ensureMongoConnected, authenticateToken, requireActiveUser] }));

if (STAGING_MODE) {
  app.get('/api/staging/status', (_req, res) => res.json({
    staging: true,
    demo: false,
    sharedProductionData: true,
    historyAvailable: true,
    provider: 'live',
    providerLive: true,
    creditsEnabled: true,
  }));
}

/**
 * The address to rate-limit against.
 *
 * In production this server sits behind nginx (`proxy_pass http://127.0.0.1:5174`), so every
 * request arrives from 127.0.0.1 and `req.ip` is the same value for all 50 users. Keying the
 * limiters on it means **30 failed logins from one person locks every account out** —
 * `authRateLimit` is 30 per 15 minutes — and five contact-form submissions close the form for
 * everybody. The limiter stops being a defence and becomes a denial of service anyone can
 * trigger. This exact defect was found live on the legacy `:3001` server the same day.
 *
 * `X-Real-IP` is the header to read, not `X-Forwarded-For`: nginx sets it with
 * `proxy_set_header X-Real-IP $remote_addr`, which **overwrites** whatever the caller sent,
 * whereas `X-Forwarded-For` is built with `$proxy_add_x_forwarded_for` and therefore begins
 * with anything the client cared to invent.
 *
 * Trusting a header means trusting whoever can set it, so this is opt-out: set `TRUST_PROXY=0`
 * if this server is ever exposed directly, where a caller could forge the header and evade the
 * limit entirely. Behind nginx — the only deployment this has — trusting it is both correct and
 * necessary.
 */
function clientAddress(req) {
  if (process.env.TRUST_PROXY !== '0') {
    const realIp = req.headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function createRateLimiter({ windowMs, max, name }) {
  const hits = new Map();
  let lastSweep = Date.now();

  return (req, res, next) => {
    const now = Date.now();

    // Drop fully-elapsed records so the Map can't grow unbounded with one-off
    // IPs that never return — each distinct IP otherwise leaves a permanent
    // entry. Swept at most once per window; deleting an expired record is
    // equivalent to resetting it, so rate-limiting behaviour is unchanged.
    if (now - lastSweep > windowMs) {
      for (const [k, v] of hits) {
        if (v.resetAt <= now) hits.delete(k);
      }
      lastSweep = now;
    }

    const key = `${name}:${clientAddress(req)}`;
    const record = hits.get(key) || { count: 0, resetAt: now + windowMs };

    if (record.resetAt <= now) {
      record.count = 0;
      record.resetAt = now + windowMs;
    }

    record.count += 1;
    hits.set(key, record);

    if (record.count > max) {
      res.setHeader('Retry-After', Math.ceil((record.resetAt - now) / 1000));
      return res.status(429).json({ error: 'Too many requests. Please retry later.' });
    }

    next();
  };
}

const authRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, name: 'auth' });
const companyAdminWriteRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, name: 'company-admin-write' });
const pyxisAdminReadRateLimit = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 180, name: 'pyxis-admin-read' });
const pyxisAdminWriteRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 60, name: 'pyxis-admin-write' });
// Separate from authRateLimit so asking for links never uses up sign-in attempts.
const verificationEmailRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, name: 'verification-email' });
const publicEmailRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5, name: 'public-email' });
const checkoutRateLimit = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20, name: 'checkout' });
// NCBI asks for no more than 3 requests/second without an API key, and each search here
// costs two upstream calls (esearch then esummary). 40 per 5 minutes per caller keeps us
// well inside that while still feeling unlimited to a person reading papers.
const pubmedRateLimit = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 40, name: 'pubmed' });
const PUBMED_API_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const PUBMED_TIMEOUT_MS = 15000;

// Outbound calls to external services had no default timeout, so a hung
// upstream could hold a connection (and file descriptor) open indefinitely —
// enough stalled requests exhaust the process's descriptors. Bound every
// outbound call: axios honours axios.defaults.timeout (per-call timeouts still
// override it); native fetch goes through fetchWithTimeout below. Interactive
// catalog/search/stock calls use the default; long-running docking jobs pass
// the longer value explicitly.
const EXTERNAL_HTTP_TIMEOUT_MS = 120000; // 2 min — interactive catalog/search/stock
const EXTERNAL_HTTP_TIMEOUT_LONG_MS = 600000; // 10 min — docking / folding jobs
// Workstation DiffDock can share a gaming GPU: allow its 30-minute compute
// budget plus transfer/serialization, independently of docking and folding.
const DIFFDOCK_HTTP_TIMEOUT_MS = 31 * 60 * 1000;
axios.defaults.timeout = EXTERNAL_HTTP_TIMEOUT_MS;

// Wrap native fetch so every outbound request is bounded. Callers may pass a
// longer `timeoutMs`; an explicit `signal` is respected and wins.
function fetchWithTimeout(url, opts = {}) {
  const { timeoutMs = EXTERNAL_HTTP_TIMEOUT_MS, ...rest } = opts;
  if (rest.signal) return fetch(url, rest);
  return fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
}

// ── NVIDIA hosted NIM access ────────────────────────────────────────────────
// Molecule generation (MolMIM) and protein folding (OpenFold3) are the only two
// features answered by health.api.nvidia.com, and they stay there permanently —
// see docs/BOX-SPEC.md. They ran on a single free-tier key each with no 429
// handling at all, so a rate-limit response was relayed verbatim to the user.
//
// Each key list is read per-service from a comma-separated env var, so an
// account with several keys can spread load without a code change. Keys are
// tried in order; a 429 or 5xx moves to the next key, and once every key is
// exhausted the request backs off and retries within a bounded budget.
const NVIDIA_RETRY_BUDGET_MS = 45000; // well under EXTERNAL_HTTP_TIMEOUT_LONG_MS
const NVIDIA_BACKOFF_BASE_MS = 1000;
const NVIDIA_BACKOFF_MAX_MS = 8000;

function parseKeyPool(...envValues) {
  const keys = [];
  for (const value of envValues) {
    if (!value) continue;
    for (const key of String(value).split(',')) {
      const trimmed = key.trim();
      if (trimmed && !keys.includes(trimmed)) keys.push(trimmed);
    }
  }
  return keys;
}

// Circuit breaker, per service. After a service has exhausted every key we stop
// sending traffic for a cool-off so a rate-limited upstream is not hammered by
// every user at once. State is per-process, which matches the existing in-memory
// rate limiters; a multi-instance deployment gets one breaker per instance.
const nvidiaBreaker = new Map();

function breakerBlockedFor(service) {
  const openUntil = nvidiaBreaker.get(service);
  if (!openUntil) return 0;
  const remainingMs = openUntil - Date.now();
  if (remainingMs <= 0) {
    nvidiaBreaker.delete(service);
    return 0;
  }
  return remainingMs;
}

class NvidiaUpstreamError extends Error {
  constructor(message, { status, retryAfterSeconds } = {}) {
    super(message);
    this.name = 'NvidiaUpstreamError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function retryAfterSecondsFrom(response) {
  const header = response?.headers?.['retry-after'] ?? response?.headers?.get?.('retry-after');
  const parsed = Number.parseInt(header, 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 300) : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * POST to a NVIDIA NIM endpoint, rotating across the service's key pool and
 * retrying rate limits within a bounded budget.
 *
 * Throws NvidiaUpstreamError with a status already translated to what this API
 * should return — never the upstream code verbatim:
 *   - upstream 401/403 becomes 502. Relaying a 401 would trip the client's
 *     global "same-origin 401 means my session died" handler and log the user
 *     out over an NVIDIA credential problem that has nothing to do with them.
 *   - exhausted rate limits become 503 + Retry-After. Relaying 429 would be
 *     indistinguishable from this API's own rate limiters firing.
 */
async function callNvidiaNim({
  service,
  url,
  payload,
  keys,
  timeoutMs = EXTERNAL_HTTP_TIMEOUT_MS,
  extraHeaders = {}
}) {
  if (!keys.length) {
    throw new NvidiaUpstreamError(`No API key configured for ${service}`, { status: 503 });
  }

  const blockedMs = breakerBlockedFor(service);
  if (blockedMs > 0) {
    throw new NvidiaUpstreamError(
      `${service} is rate limited upstream; retry shortly`,
      { status: 503, retryAfterSeconds: Math.ceil(blockedMs / 1000) }
    );
  }

  // The retry budget bounds *extra* work, not the first attempt: a fold can
  // legitimately hold the connection for minutes, so the budget is only ever
  // consulted before starting another try. Without that distinction a slow
  // upstream would be abandoned mid-flight while it was still going to answer.
  const started = Date.now();
  const budgetSpent = () => Date.now() - started >= NVIDIA_RETRY_BUDGET_MS;
  let firstTry = true;
  let attempt = 0;
  let sawRateLimit = false;
  let lastRateLimit = null;

  for (;;) {
    let sawRetryableThisPass = false;

    for (const key of keys) {
      // Guard against stacking one full timeout per key when the upstream hangs.
      if (!firstTry && budgetSpent()) break;
      firstTry = false;

      try {
        const invocationStarted = Date.now();
        let response = await axios.post(url, payload, {
          timeout: timeoutMs,
          headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...extraHeaders }
        });
        if (service === 'openfold3') {
          response = await completeNvidiaFoldResponse(response, {
            url, key, deadline: invocationStarted + timeoutMs, get: axios.get.bind(axios),
          });
        }
        nvidiaBreaker.delete(service);
        return response.data;
      } catch (error) {
        if (error.nvidiaAccepted) {
          throw new NvidiaUpstreamError(error.message, { status: error.status || 502 });
        }
        const status = error.response?.status;

        if (status === 429) {
          sawRetryableThisPass = true;
          sawRateLimit = true;
          lastRateLimit = retryAfterSecondsFrom(error.response);
          continue; // next key
        }
        if (status === 401 || status === 403) {
          console.error(`[nvidia] ${service}: key rejected with ${status}`);
          continue; // a bad key must not fail the request while others remain
        }
        if (status >= 500 || status === undefined) {
          sawRetryableThisPass = true;
          continue; // upstream fault or network error — another key may land
        }
        // 4xx that is the caller's fault (bad SMILES, malformed body). Surface it.
        throw new NvidiaUpstreamError(
          error.response?.data?.detail || error.response?.data?.error || error.message,
          { status }
        );
      }
    }

    if (!sawRetryableThisPass) {
      // Every key was rejected as invalid — retrying cannot help.
      throw new NvidiaUpstreamError(
        `${service} upstream authentication failed`,
        { status: 502 }
      );
    }

    attempt += 1;
    const backoffMs = Math.min(NVIDIA_BACKOFF_BASE_MS * 2 ** (attempt - 1), NVIDIA_BACKOFF_MAX_MS);
    const jitterMs = Math.floor(Math.random() * 250);
    if (Date.now() - started + backoffMs >= NVIDIA_RETRY_BUDGET_MS) break;
    await sleep(backoffMs + jitterMs);
  }

  // Budget spent. Only a genuine rate limit opens the breaker: timeouts and 5xx
  // also land here, and treating a single slow fold as a rate limit would
  // suppress the feature for every user and report a cause that never happened.
  if (sawRateLimit) {
    const coolOffSeconds = lastRateLimit ?? 30;
    nvidiaBreaker.set(service, Date.now() + coolOffSeconds * 1000);
    throw new NvidiaUpstreamError(
      `${service} is rate limited upstream; retry shortly`,
      { status: 503, retryAfterSeconds: coolOffSeconds }
    );
  }
  throw new NvidiaUpstreamError(`${service} upstream is unavailable`, { status: 502 });
}

/**
 * Status to return when relaying a failure from an upstream service.
 *
 * An upstream's 401/403 must never be relayed verbatim: the client treats any
 * same-origin 401 as "my session died" and logs the user out, so a credential
 * problem between this API and a backend would sign out a perfectly valid user.
 * Those become 502 — the upstream failed, the caller's session is fine.
 * A 429 likewise becomes 503, since this API has its own rate limiters and a
 * relayed 429 would be indistinguishable from one of them firing.
 */
function upstreamProxyStatus(error) {
  const status = error?.response?.status;
  if (!status) return 502;
  if (status === 401 || status === 403) return 502;
  if (status === 429) return 503;
  if (status >= 500) return 502;
  return status;
}

// Translate any error from a NVIDIA proxy route into a response, refunding the
// credit the request already paid, since no simulation was produced.
async function respondNvidiaFailure(req, res, service, error) {
  await refundSimulationToken(req, `${service}: ${error.message}`);

  if (error instanceof NvidiaUpstreamError) {
    if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
    return res.status(error.status || 502).json({ error: error.message });
  }
  console.error(`[nvidia] ${service}: unexpected failure:`, error);
  return res.status(502).json({ error: 'Upstream service failed' });
}

/**
 * @swagger
 * /api/generate-molecules:
 *   post:
 *     summary: Generate molecules using NVIDIA Health API
 *     tags:
 *       - Simulations
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               smi:
 *                 type: string
 *                 description: SMILES string
 *               min_similarity:
 *                 type: number
 *                 description: Minimum similarity
 *               num_molecules:
 *                 type: integer
 *                 description: Number of molecules
 *     responses:
 *       200:
 *         description: Molecules generated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 */
app.post('/api/generate-molecules', ensureMongoConnected, authenticateToken, requireActiveUser, consumeSimulationToken('generate-molecules'), async (req, res) => {
  const keys = parseKeyPool(process.env.NVIDIA_MOLMIM_API_KEYS, process.env.NVIDIA_MOLMIM_API_KEY);
  if (!keys.length) {
    await refundSimulationToken(req, 'molmim: no API key configured');
    return res.status(503).json({ error: 'Molecule generation is not configured' });
  }

  const {   smiles,
            minSimilarity,
            numMolecules } = req.body;
  const invoke_url = 'https://health.api.nvidia.com/v1/biology/nvidia/molmim/generate';
  const payload = {
    algorithm: 'CMA-ES',
    num_molecules: numMolecules || 30,
    property_name: 'QED',
    minimize: false,
    min_similarity: minSimilarity || 0.3,
    particles: 30,
    iterations: 10,
    smi: smiles ,
  };
  try {
    const data = await callNvidiaNim({ service: 'molmim', url: invoke_url, payload, keys });
    res.json(data);
  } catch (error) {
    await respondNvidiaFailure(req, res, 'molmim', error);
  }
});


/**
 * @swagger
 * /api/openfold3/predict:
 *   post:
 *     summary: Predict biomolecular complex structure using OpenFold3
 *     description: Proxies requests to NVIDIA NIM OpenFold3 API for protein/DNA/RNA/ligand structure prediction
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *     responses:
 *       200:
 *         description: Predicted structure in PDB or mmCIF format
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 */
app.post("/api/openfold3/predict", ensureMongoConnected, authenticateToken, requireActiveUser, consumeSimulationToken('openfold3'), async (req, res) => {
  const keys = parseKeyPool(process.env.NVIDIA_OPENFOLD_API_KEYS, process.env.NVIDIA_OPENFOLD_API_KEY);
  if (!keys.length) {
    await refundSimulationToken(req, 'openfold3: no API key configured');
    return res.status(503).json({ error: 'Protein folding is not configured' });
  }

  const invoke_url =
    "https://health.api.nvidia.com/v1/biology/openfold/openfold3/predict";
  try {
    const data = await callNvidiaNim({
      service: 'openfold3',
      url: invoke_url,
      payload: req.body,
      keys,
      timeoutMs: EXTERNAL_HTTP_TIMEOUT_LONG_MS,
      extraHeaders: { 'Content-Type': 'application/json', 'NVCF-POLL-SECONDS': '300' }
    });
    if (!hasFoldCoordinates(data)) {
      throw new NvidiaUpstreamError('Protein folding returned no coordinate structures.', { status: 502 });
    }
    res.json(data);
  } catch (error) {
    await respondNvidiaFailure(req, res, 'openfold3', error);
  }
});

// The demo router owns fixture history. Normal/full staging must persist real
// predictions in Atlas rather than advertising routes that only demos provide.
if (!DEMO_MODE) {
  app.use('/api/folding-history', createFoldingHistoryRouter({
    store: new FoldMongoStore(() => client.db().collection('folding_history')),
    middleware: [ensureMongoConnected, authenticateToken, requireActiveUser],
  }));
  // Home search history: one entry per owner and distinct collection/type/query.
  app.use('/api/compound-searches', createCompoundSearchesRouter({
    store: new CompoundSearchStore(() => client.db().collection('compound_searches')),
    middleware: [ensureMongoConnected, authenticateToken, requireActiveUser],
  }));
  // Workspace projects + saved result sets (user AND company scoped).
  // Production and full staging share Atlas: pass the client so the store
  // serializes per-owner writes with transactions against a guard document.
  app.use('/api/workspace', createWorkspaceRouter({
    store: new MongoWorkspaceStore(
      () => client.db().collection('workspace_projects'),
      () => client.db().collection('workspace_sets'),
      { getClient: () => client }
    ),
    middleware: [ensureMongoConnected, authenticateToken, requireActiveUser],
  }));
  // Separate server-authorized Pyxis staff API (explicit PYXIS_ADMIN_USER_IDS allowlist only).
  app.use('/api/pyxis-admin', createPyxisAdminRouter({
    getUsers: () => client.db().collection('users'),
    getCompanies: () => client.db().collection('companies'),
    getOrders: () => client.db().collection('compound_orders'),
    getStaffAuditLogs: () => client.db().collection('pyxis_admin_audit_logs'),
    middleware: [ensureMongoConnected, authenticateToken, requireActiveUser],
    readRateLimit: pyxisAdminReadRateLimit,
    writeRateLimit: pyxisAdminWriteRateLimit,
    getClientIp: clientAddress,
    demoMode: DEMO_MODE,
  }));
}



// Add a basic health check endpoint
app.get('/health', (_req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString(), message: 'Server is running' });
});

// Add a database health check endpoint
app.get('/health/db', async (_req, res) => {
  if (DEMO_MODE) {
    return res.json({ status: 'OK', database: 'demo (no MongoDB)', dbName: null, demo: true, timestamp: new Date().toISOString() });
  }
  try {
    await client.db().admin().ping();
    const dbStats = await client.db().stats();
    res.json({ 
      status: 'OK', 
      database: 'connected',
      dbName: client.db().databaseName,
      collections: dbStats.collections,
      timestamp: new Date().toISOString() 
    });
  } catch (error) {
    res.status(500).json({ 
      status: 'ERROR', 
      database: 'disconnected',
      error: error.message,
      timestamp: new Date().toISOString() 
    });
  }
});

// Root route serves frontend if available; falls back to API docs
app.get('/', (_req, res) => {
  if (hasFrontendBuild()) {
    return res.sendFile(FRONTEND_INDEX_PATH);
  }
  res.redirect('/api-docs');
});

// --- Wrappers for the configured Tanimoto search service ---

// Health check
/**
 * @swagger
 * /tanimoto/health:
 *   get:
 *     summary: Health check for Tanimoto API
 *     tags: [Tanimoto]
 *     responses:
 *       200:
 *         description: Health status
 */
app.get('/tanimoto/health', ensureMongoConnected, authenticateToken, requireActiveUser, async (_req, res) => {
  try {
    const response = await axios.get(`${TANIMOTO_API_BASE}/health`);
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

// Search datasets are shared by every customer, so changing them is staff work.
function requireDatasetManager(req, res, next) {
  const allowed = isAuthorizedPyxisAdmin({
    reqUser: req.user,
    dbUser: req.dbUser,
    adminUserIds: parsePyxisAdminUserIds(process.env.PYXIS_ADMIN_USER_IDS || ''),
    demoMode: DEMO_MODE,
    demoUsername: process.env.DEMO_USERNAME || '',
  });
  if (!allowed) return res.status(403).json({ error: 'Pyxis staff access required', code: 'PYXIS_ADMIN_REQUIRED' });
  next();
}

// Upload CSV
/**
 * @swagger
 * /tanimoto/v1/upload:
 *   post:
 *     summary: Upload a CSV file containing SMILES and metadata
 *     tags: [Tanimoto]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *     responses:
 *       200:
 *         description: Upload response
 */
app.post('/tanimoto/v1/upload', ensureMongoConnected, authenticateToken, requireActiveUser, requireDatasetManager, async (req, res) => {
  try {
    const response = await axios.post(`${TANIMOTO_API_BASE}/v1/upload`, req.body, {
      headers: { 'Content-Type': 'application/json' },
    });
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

// Exact molecule match
/**
 * @swagger
 * /tanimoto/v1/search/exact:
 *   get:
 *     summary: Exact molecule match search
 *     tags: [Tanimoto]
 *     parameters:
 *       - in: query
 *         name: smiles
 *         schema:
 *           type: string
 *         description: SMILES string to match
 *     responses:
 *       200:
 *         description: Exact match result
 */
app.get('/tanimoto/v1/search/exact', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const response = await axios.get(`${TANIMOTO_API_BASE}/v1/search/exact`, { params: req.query });
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

// Tanimoto similarity search
/**
 * @swagger
 * /tanimoto/v1/search/similarity:
 *   get:
 *     summary: Tanimoto similarity search
 *     tags: [Tanimoto]
 *     parameters:
 *       - in: query
 *         name: smiles
 *         schema:
 *           type: string
 *         description: SMILES string to search
 *       - in: query
 *         name: threshold
 *         schema:
 *           type: number
 *         description: Similarity threshold
 *       - in: query
 *         name: fingerprint_type
 *         schema:
 *           type: string
 *           enum: [morgan, maccs, feat_morgan, atom_pair, torsion, rdkit]
 *         description: Fingerprint type
 *       - in: query
 *         name: similarity_metric
 *         schema:
 *           type: string
 *           enum: [tanimoto, dice]
 *         description: Similarity metric
 *     responses:
 *       200:
 *         description: Similarity search result
 */
app.get('/tanimoto/v1/search/similarity', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const response = await axios.get(`${TANIMOTO_API_BASE}/v1/search/similarity`, { params: req.query });
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

// Substructure search
/**
 * @swagger
 * /tanimoto/v1/search/substructure:
 *   get:
 *     summary: Substructure search
 *     tags: [Tanimoto]
 *     parameters:
 *       - in: query
 *         name: smiles
 *         schema:
 *           type: string
 *         description: SMILES string to search
 *     responses:
 *       200:
 *         description: Substructure search result
 */
app.get('/tanimoto/v1/search/substructure', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const response = await axios.get(`${TANIMOTO_API_BASE}/v1/search/substructure`, { params: req.query });
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

// Batch search
/**
 * @swagger
 * /tanimoto/v1/search/batch:
 *   post:
 *     summary: Batch search for molecules
 *     tags: [Tanimoto]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               queries:
 *                 type: array
 *                 items:
 *                   type: string
 *               search_type:
 *                 type: string
 *                 enum: [exact, similarity, substructure]
 *               threshold:
 *                 type: number
 *               fingerprint_type:
 *                 type: string
 *                 enum: [morgan, maccs, feat_morgan, atom_pair, torsion, rdkit]
 *               similarity_metric:
 *                 type: string
 *                 enum: [tanimoto, dice]
 *     responses:
 *       200:
 *         description: Batch search result
 */
app.post('/tanimoto/v1/search/batch', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const response = await axios.post(`${TANIMOTO_API_BASE}/v1/search/batch`, req.body, {
      headers: { 'Content-Type': 'application/json' },
    });
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

// List all datasets
/**
 * @swagger
 * /tanimoto/v1/datasets:
 *   get:
 *     summary: List all datasets
 *     tags: [Tanimoto]
 *     responses:
 *       200:
 *         description: List of datasets
 */
app.get('/tanimoto/v1/datasets', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const response = await axios.get(`${TANIMOTO_API_BASE}/v1/datasets`, { params: req.query });
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

// Get dataset details
/**
 * @swagger
 * /tanimoto/v1/datasets/{dataset_id}:
 *   get:
 *     summary: Get dataset details
 *     tags: [Tanimoto]
 *     parameters:
 *       - in: path
 *         name: dataset_id
 *         required: true
 *         schema:
 *           type: string
 *         description: Dataset ID
 *     responses:
 *       200:
 *         description: Dataset details
 */
app.get('/tanimoto/v1/datasets/:dataset_id', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const response = await axios.get(`${TANIMOTO_API_BASE}/v1/datasets/${encodeURIComponent(req.params.dataset_id)}`);
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

// Delete a dataset
/**
 * @swagger
 * /tanimoto/v1/datasets/{dataset_id}:
 *   delete:
 *     summary: Delete a dataset
 *     tags: [Tanimoto]
 *     parameters:
 *       - in: path
 *         name: dataset_id
 *         required: true
 *         schema:
 *           type: string
 *         description: Dataset ID
 *     responses:
 *       200:
 *         description: Dataset deleted
 */
app.delete('/tanimoto/v1/datasets/:dataset_id', ensureMongoConnected, authenticateToken, requireActiveUser, requireDatasetManager, async (req, res) => {
  try {
    const response = await axios.delete(`${TANIMOTO_API_BASE}/v1/datasets/${encodeURIComponent(req.params.dataset_id)}`);
    res.json(response.data);
  } catch (error) {
    res.status(upstreamProxyStatus(error)).json({ error: error.message });
  }
});

const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Chem API',
      version: '1.0.0',
      description: 'API documentation for Chem project - Molecular research platform with pricing, simulations, and user management',
    },
    servers: [
      {
        url: 'http://localhost:3000',
        description: 'Local HTTP server'
      },
      {
        url: 'https://localhost:3000',
        description: 'Local HTTPS server'
      },
      {
        url: 'https://your-domain.com:3000',
        description: 'Production server'
      }
    ],
    tags: [
      {
        name: 'Authentication',
        description: 'User authentication and token management'
      },
      {
        name: 'Mol Price',
        description: 'Molecular compound pricing and search'
      },
      {
        name: 'Simulations',
        description: 'Molecular docking simulations'
      },
      {
        name: 'Projects',
        description: 'User project management'
      },
      {
        name: 'Payments',
        description: 'Stripe payment processing'
      },
      {
        name: 'Email',
        description: 'Email services'
      },
      {
        name: 'Asinex Wrapper',
        description: 'Wrapper endpoints for Asinex external API'
      },
      {
        name: 'Asinex Direct API',
        description: 'Direct proxy endpoints to Asinex API with exact same structure'
      }
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },
    security: [{ bearerAuth: [] }],
  },
  apis: ['./index.js'],
};

// Generate Swagger spec with error handling
let swaggerSpec;
try {
  swaggerSpec = swaggerJsdoc(swaggerOptions);
  console.log('✓ Swagger spec generated successfully');
  console.log('📚 API Documentation available at:');
  console.log('  - http://localhost:3000/api-docs');
  console.log('  - http://localhost:3000/api/docs');
} catch (error) {
  console.error('❌ Error generating Swagger spec:', error.message);
  // Create a minimal spec as fallback
  swaggerSpec = {
    openapi: '3.0.0',
    info: {
      title: 'Chem API',
      version: '1.0.0',
      description: 'API documentation (minimal fallback)'
    },
    paths: {}
  };
}

// Mount Swagger UI on both routes for flexibility
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// Add a route to serve the raw OpenAPI spec
app.get('/api/openapi.json', (_req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.send(swaggerSpec);
});

const uri = MONGODB_URI;
// Demo mode never constructs a Mongo client: the demo process has no database
// and must never touch the production Atlas URI.
const client = DEMO_MODE ? null : new MongoClient(uri);
let usersCollection;
let identityIndexesReady = false;
// A ping older than this is repeated. Between pings the driver's own monitoring
// clears the timestamp as soon as it sees a failure, so a lost database is
// re-checked and reconnected on the next request, not when this runs out.
const MONGO_PING_REUSE_MS = 15_000;
let lastMongoPingAt = -Infinity;
if (client) {
  const forgetMongoPing = () => { lastMongoPingAt = -Infinity; };
  client.on('serverHeartbeatFailed', forgetMongoPing);
  client.on('connectionPoolCleared', forgetMongoPing);
}
let companiesCollection;
let auditLogsCollection;
let billingEventsCollection;

// Initialize database connection
async function initializeDatabase() {
  try {
    console.log('Initializing database connection...');
    console.log('MongoDB URI:', uri.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@')); // Hide credentials
    
    await client.connect();
    await client.db().admin().ping();
    
    console.log('✓ Connected to MongoDB successfully');
    
    // Initialize collections
    usersCollection = client.db().collection('users');
    companiesCollection = client.db().collection('companies');
    auditLogsCollection = client.db().collection('audit_logs');
    billingEventsCollection = client.db().collection('billing_events');
    
    // Create indexes individually so a legacy collection quirk on one index
    // cannot skip creation of race-safety or query indexes.
    const compoundOrdersCollection = client.db().collection('compound_orders');
    const pyxisAdminAuditLogsCollection = client.db().collection('pyxis_admin_audit_logs');
    identityIndexesReady = false;
    try {
      await usersCollection.createIndex(
        { usernameLower: 1 },
        { unique: true, name: 'users_usernameLower_unique', partialFilterExpression: { usernameLower: { $type: 'string' } } },
      );
      await usersCollection.createIndex(
        { emailLower: 1 },
        { unique: true, name: 'users_emailLower_unique', partialFilterExpression: { emailLower: { $type: 'string' } } },
      );
      await usersCollection.createIndex(
        { companyId: 1 },
        { unique: true, name: 'isolated_tenant_single_user', partialFilterExpression: { isolatedTenant: true } },
      );
      identityIndexesReady = true;
    } catch (error) {
      console.error('Account creation disabled: required identity indexes unavailable', error.code);
    }
    const indexTasks = [
      () => usersCollection.createIndex({ username: 1 }, { unique: true }),
      () => usersCollection.createIndex({ email: 1 }, { unique: true }),
      () => usersCollection.createIndex({ companyId: 1 }),
      () => usersCollection.createIndex({ createdAt: -1 }),
      () => companiesCollection.createIndex({ slug: 1 }, { unique: true }),
      () => companiesCollection.createIndex({ companyId: 1 }, { unique: true, sparse: true }),
      () => auditLogsCollection.createIndex({ companyId: 1, timestamp: -1 }),
      () => auditLogsCollection.createIndex({ actorUsername: 1, timestamp: -1 }),
      () => pyxisAdminAuditLogsCollection.createIndex({ targetUserId: 1, timestamp: -1 }),
      () => pyxisAdminAuditLogsCollection.createIndex({ actorUserId: 1, timestamp: -1 }),
      () => billingEventsCollection.createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true }),
      () => billingEventsCollection.createIndex({ username: 1, createdAt: -1 }),
      () => compoundOrdersCollection.createIndex({ username: 1, companyId: 1, createdAt: -1 }),
      () => compoundOrdersCollection.createIndex({ userId: 1, createdAt: -1 }),
      () => compoundOrdersCollection.createIndex({ createdAt: -1 }),
      // Also dropped by the August merge b0ea769. Atlas may still hold some of them,
      // possibly under another name; that refusal is caught below like any other.
      ...SIMULATION_LOG_INDEXES.map((key) => () => client.db().collection('simulation_logs').createIndex(key)),
    ];
    for (const ensureIndex of indexTasks) {
      try {
        await ensureIndex();
      } catch (indexErr) {
        console.log('Note: Database index already exists or creation failed:', indexErr.message);
      }
    }
    try {
      if (STAGING_MODE && admetJobsCollectionName()) await ensureAdmetQueueIndexes(client.db());
      console.log('✓ Database indexes created/verified');
    } catch (indexErr) {
      console.log('Note: ADMET index creation failed:', indexErr.message);
    }
    
    return true;
  } catch (err) {
    console.error('❌ Failed to initialize database connection:', {
      message: err.message,
      code: err.code,
      name: err.name
    });
    
    if (err.message.includes('ECONNREFUSED')) {
      console.error('💡 Suggestion: Make sure MongoDB is running on your system');
      console.error('   - Install MongoDB: https://www.mongodb.com/try/download/community');
      console.error('   - Start MongoDB service');
      console.error('   - Or use MongoDB Atlas: https://www.mongodb.com/atlas');
    }
    
    return false;
  }
}

// Robust middleware to ensure MongoDB connection and usersCollection
async function ensureMongoConnected(_req, res, next) {
  try {
    // Check if client is connected
    if (!client.topology || !client.topology.isConnected()) {
      console.log('Attempting to connect to MongoDB...');
      lastMongoPingAt = -Infinity;
      await client.connect();
      console.log('Connected to MongoDB successfully');
    }
    
    // Test the connection by pinging, unless that just succeeded: this runs on
    // every API request and each ping is a full round trip to Atlas.
    if (performance.now() - lastMongoPingAt >= MONGO_PING_REUSE_MS) {
      await client.db().admin().ping();
      lastMongoPingAt = performance.now();
    }
    
    usersCollection = client.db().collection('users');
    companiesCollection = client.db().collection('companies');
    auditLogsCollection = client.db().collection('audit_logs');
    billingEventsCollection = client.db().collection('billing_events');
    next();
  } catch (err) {
    lastMongoPingAt = -Infinity;
    console.error('MongoDB connection error details:', {
      message: err.message,
      code: err.code,
      uri: uri.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@'), // Hide credentials in logs
    });
    
    // Try to reconnect once
    try {
      console.log('Attempting to reconnect to MongoDB...');
      // Never close the shared client here: that fails every other request in
      // progress, and concurrent retries then keep closing each other's client.
      // The driver replaces its own broken connections.
      await client.connect();
      await client.db().admin().ping();
      lastMongoPingAt = performance.now();
      usersCollection = client.db().collection('users');
      companiesCollection = client.db().collection('companies');
      auditLogsCollection = client.db().collection('audit_logs');
      billingEventsCollection = client.db().collection('billing_events');
      console.log('Reconnected to MongoDB successfully');
      next();
    } catch (reconnectErr) {
      console.error('Failed to reconnect to MongoDB:', reconnectErr.message);
      return res.status(500).json({ 
        error: 'MongoDB connection error',
        details: process.env.NODE_ENV === 'development' ? err.message : undefined
      });
    }
  }
}

// Express 4 ignores a rejected handler: the request hangs and the unhandled
// rejection ends the process, signing everyone's work out with it. Wrap every
// async route that does not answer all of its own errors.
function asyncRoute(handler) {
  return (req, res) => Promise.resolve(handler(req, res)).catch((error) => {
    console.error(`[api] ${req.method} ${req.path} failed:`, error?.message);
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });
}

// bcrypt throws on a missing hash; an account without one simply matches nothing.
function storedPasswordHash(user) {
  return typeof user.password === 'string' ? user.password : '';
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const DEFAULT_USAGE_POLICY = {
  monthlySimulationCap: null,
  defaultSimulationTokensPerUser: 50
};
const MAX_LIGAND_UPLOAD_BYTES = 2 * 1024 * 1024;

function normalizeLigandServiceConfig(rawConfig = {}) {
  const rawCatalogApiBase = typeof rawConfig.catalogApiBase === 'string' ? rawConfig.catalogApiBase.trim() : '';
  const rawStockApiUrl = typeof rawConfig.stockApiUrl === 'string' ? rawConfig.stockApiUrl.trim() : '';
  const rawDockingApiUrl = typeof rawConfig.dockingApiUrl === 'string' ? rawConfig.dockingApiUrl.trim() : '';
  const rawDiffdockApiUrl = typeof rawConfig.diffdockApiUrl === 'string' ? rawConfig.diffdockApiUrl.trim() : '';

  const catalogApiBase = rawCatalogApiBase
    ? rawCatalogApiBase.replace(/\/$/, '')
    : DEFAULT_LIGAND_SERVICE_CONFIG.catalogApiBase;
  const stockApiUrl = rawStockApiUrl
    ? rawStockApiUrl.replace(/\/$/, '')
    : DEFAULT_LIGAND_SERVICE_CONFIG.stockApiUrl;
  const dockingApiUrl = rawDockingApiUrl
    ? rawDockingApiUrl.replace(/\/$/, '')
    : DEFAULT_LIGAND_SERVICE_CONFIG.dockingApiUrl;
  const diffdockApiUrl = rawDiffdockApiUrl
    ? rawDiffdockApiUrl.replace(/\/$/, '')
    : DEFAULT_LIGAND_SERVICE_CONFIG.diffdockApiUrl;

  return {
    catalogApiBase,
    stockApiUrl,
    dockingApiUrl,
    diffdockApiUrl
  };
}

function getCurrentMonthKey(date = new Date()) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

// Number(null), Number('') and Number([]) are 0: a blank value must be refused,
// never saved as "no credits".
function wholeNumberOrNull(raw) {
  if (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeUsagePolicy(rawPolicy = {}) {
  const capRaw = rawPolicy.monthlySimulationCap;
  const defaultTokensRaw = rawPolicy.defaultSimulationTokensPerUser;

  const normalizedCap = capRaw === null || capRaw === undefined || capRaw === ''
    ? null
    : Number(capRaw);
  const normalizedDefaultTokens = Number(defaultTokensRaw);

  return {
    monthlySimulationCap: Number.isFinite(normalizedCap) && normalizedCap > 0
      ? Math.floor(normalizedCap)
      : null,
    defaultSimulationTokensPerUser: Number.isFinite(normalizedDefaultTokens) && normalizedDefaultTokens >= 0
      ? Math.floor(normalizedDefaultTokens)
      : DEFAULT_USAGE_POLICY.defaultSimulationTokensPerUser
  };
}

function normalizeMonthlyUsage(rawUsage = {}) {
  const monthKey = getCurrentMonthKey();
  if (rawUsage.monthKey !== monthKey) {
    return {
      monthKey,
      simulationsRun: 0,
      updatedAt: new Date()
    };
  }
  return {
    monthKey,
    simulationsRun: Number.isFinite(Number(rawUsage.simulationsRun))
      ? Math.max(0, Math.floor(Number(rawUsage.simulationsRun)))
      : 0,
    updatedAt: rawUsage.updatedAt || new Date()
  };
}

function parseLigandUpload(rawLigandUpload, { required = false } = {}) {
  if (!rawLigandUpload) {
    if (required) throw new Error('Ligand file upload is required');
    return null;
  }
  if (typeof rawLigandUpload !== 'object' || Array.isArray(rawLigandUpload)) {
    throw new Error('ligandUpload must be an object');
  }

  const fileName = typeof rawLigandUpload.fileName === 'string' ? rawLigandUpload.fileName.trim() : '';
  const contentType = typeof rawLigandUpload.contentType === 'string' && rawLigandUpload.contentType.trim()
    ? rawLigandUpload.contentType.trim().slice(0, 128)
    : 'application/octet-stream';
  const contentBase64 = typeof rawLigandUpload.contentBase64 === 'string'
    ? rawLigandUpload.contentBase64.trim()
    : '';

  if (!fileName) throw new Error('ligandUpload.fileName is required');
  if (!contentBase64) throw new Error('ligandUpload.contentBase64 is required');

  let decoded;
  try {
    decoded = Buffer.from(contentBase64, 'base64');
  } catch (error) {
    throw new Error(`ligandUpload.contentBase64 must be valid base64: ${error.message}`);
  }

  if (!decoded || decoded.length === 0) {
    throw new Error('Ligand upload content is empty');
  }
  if (decoded.length > MAX_LIGAND_UPLOAD_BYTES) {
    throw new Error(`Ligand file must be ${MAX_LIGAND_UPLOAD_BYTES / (1024 * 1024)}MB or smaller`);
  }

  return {
    fileName: fileName.slice(0, 255),
    contentType,
    sizeBytes: decoded.length,
    contentBase64: decoded.toString('base64'),
    uploadedAt: new Date()
  };
}

function toObjectIdSafe(value) {
  if (!value || !ObjectId.isValid(value)) return null;
  return new ObjectId(value);
}

function generateTemporaryPassword() {
  // Temporary credentials must come from a CSPRNG — Math.random()/Date.now()
  // output is predictable. The fixed affixes keep the signup password policy
  // satisfied (lower + upper + digit + special, ≥8 chars) regardless of which
  // characters the random core draws.
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let random = '';
  for (let i = 0; i < 10; i += 1) {
    random += alphabet[crypto.randomInt(alphabet.length)];
  }
  return `Tmp!${random}aA1`;
}

// The company document embeds the logo image and the uploaded ligand file, up to
// several MB, and every authenticated request reads it. They are left out unless
// includeBlobs is set. Anything that writes `branding` or `ligandUpload` back, or
// returns the logo, must set it: saving a trimmed record erases the stored bytes.
async function getCompanyRecord(companyId, { includeBlobs = false } = {}) {
  if (!companyId) return null;

  const oid = toObjectIdSafe(companyId);
  const filters = [{ companyId }];
  if (oid) filters.push({ _id: oid });

  let company = await companiesCollection.findOne(
    { $or: filters },
    includeBlobs ? {} : { projection: { 'branding.logo.data': 0, 'ligandUpload.contentBase64': 0 } }
  );
  if (!company) return null;

  const normalizedCompanyId = company.companyId || company._id.toString();
  const normalizedUsagePolicy = normalizeUsagePolicy(company.usagePolicy || {});
  const normalizedMonthlyUsage = normalizeMonthlyUsage(company.monthlyUsage || {});
  const normalizedLigandServiceConfig = normalizeLigandServiceConfig(company.ligandServiceConfig || {});

  const patch = {};
  if (!company.companyId) patch.companyId = normalizedCompanyId;
  if (!company.usagePolicy) patch.usagePolicy = normalizedUsagePolicy;
  if (!company.ligandServiceConfig) patch.ligandServiceConfig = {};
  if (!company.monthlyUsage || company.monthlyUsage.monthKey !== normalizedMonthlyUsage.monthKey) {
    patch.monthlyUsage = normalizedMonthlyUsage;
  }

  if (Object.keys(patch).length > 0) {
    patch.updatedAt = new Date();
    // A concurrent first request may already have rolled the month over
    // and reserved a run. Never overwrite its counter with our stale zero.
    const filter = { _id: company._id };
    if (patch.monthlyUsage) filter['monthlyUsage.monthKey'] = { $eq: company.monthlyUsage?.monthKey ?? null };
    const result = await companiesCollection.updateOne(filter, { $set: patch });
    if (patch.monthlyUsage && !result.matchedCount) return getCompanyRecord(companyId, { includeBlobs });
    company = { ...company, ...patch };
  }

  return {
    ...company,
    companyId: normalizedCompanyId,
    usagePolicy: normalizeUsagePolicy(company.usagePolicy || normalizedUsagePolicy),
    monthlyUsage: normalizeMonthlyUsage(company.monthlyUsage || normalizedMonthlyUsage),
    ligandServiceConfig: normalizeLigandServiceConfig(company.ligandServiceConfig || normalizedLigandServiceConfig),
    branding: {
      ...(company.branding || {}),
      palette: normalizeBrandPalette(company.branding?.palette || {}),
      isCustom: Boolean(company.branding?.palette || company.branding?.logo)
    }
  };
}

async function getRequestLigandServiceConfig(req) {
  if (!req?.user?.companyId) {
    return { ...DEFAULT_LIGAND_SERVICE_CONFIG };
  }
  const company = req.company || await getCompanyRecord(req.user.companyId);
  if (!company) {
    return { ...DEFAULT_LIGAND_SERVICE_CONFIG };
  }
  const config = normalizeLigandServiceConfig(company.ligandServiceConfig || {});
  config.diffdockApiUrl = resolveDiffDockUrl(config.diffdockApiUrl, process.env.DIFFDOCK_API_URL);
  config.dockingApiUrl = resolveDockingUrl(config.dockingApiUrl, process.env.ASINEX_DOCKING_API_URL);
  await assertConfiguredUrlsArePublic(config);
  return config;
}

function validateRequiredStringField(body, fieldName) {
  if (!Object.hasOwn(body, fieldName)) {
    return undefined;
  }
  const value = typeof body[fieldName] === 'string' ? body[fieldName].trim() : '';
  if (!value) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value;
}

// Returns true if an IP literal is loopback / private / link-local / unique-local
// / unspecified — i.e. an address a company-configured upstream must never point
// at. Used to keep admin-supplied service URLs from reaching internal hosts or
// the cloud metadata endpoint (169.254.169.254). Covers IPv4, IPv6, and
// IPv4-mapped IPv6 (::ffff:a.b.c.d).
function isDisallowedAddress(ip) {
  const v = net.isIP(ip);
  if (v === 4) {
    const o = ip.split('.').map(Number);
    if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    if (o[0] === 0) return true;                                   // 0.0.0.0/8 (unspecified)
    if (o[0] === 10) return true;                                  // 10.0.0.0/8
    if (o[0] === 127) return true;                                 // 127.0.0.0/8 (loopback)
    if (o[0] === 169 && o[1] === 254) return true;                 // 169.254.0.0/16 (link-local + metadata)
    if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;     // 172.16.0.0/12
    if (o[0] === 192 && o[1] === 168) return true;                 // 192.168.0.0/16
    if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true;    // 100.64.0.0/10 (CGNAT)
    if (o[0] === 255 && o[1] === 255 && o[2] === 255 && o[3] === 255) return true; // broadcast
    return false;
  }
  if (v === 6) {
    const lower = ip.toLowerCase();
    // IPv4-mapped / -compatible: re-check the embedded IPv4.
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/) || lower.match(/^::(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isDisallowedAddress(mapped[1]);
    if (lower === '::' || lower === '::1') return true;            // unspecified / loopback
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true; // fe80::/10 link-local
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7 unique-local
    return false;
  }
  // Not a parseable IP — treat as disallowed (caller resolves hostnames first).
  return true;
}

// Validates an admin-supplied upstream URL: must be http(s) AND resolve to a
// public address. Async because it performs DNS resolution. Used both at
// configuration time (reject private targets on save) and per request via
// assertConfiguredUrlsArePublic below (defence-in-depth against DNS rebinding).
async function assertValidHttpUrl(value, fieldName) {
  let parsed;
  try { parsed = new URL(value); } catch {
    throw new Error(`${fieldName} must be a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${fieldName} must use http or https`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, ''); // strip IPv6 brackets
  let addresses;
  if (net.isIP(hostname)) {
    addresses = [hostname];
  } else {
    try {
      const resolved = await dns.lookup(hostname, { all: true });
      addresses = resolved.map((entry) => entry.address);
    } catch {
      throw new Error(`${fieldName} host could not be resolved`);
    }
  }
  if (!addresses.length || addresses.some(isDisallowedAddress)) {
    throw new Error(`${fieldName} must point to a public host (private/internal addresses are not allowed)`);
  }
}

// Per-request SSRF guard for company-customised ligand upstreams. Re-validates
// each active scientific URL right before use. Retired catalog/shop settings
// are never contacted or resolved. A scientific host that passed the config-time
// check but later had its DNS rebound to an internal address (e.g. the cloud
// metadata endpoint 169.254.169.254) is refused. Default upstreams are
// developer/env-set and trusted, so they skip the lookup. This narrows — it
// does not fully close — the rebinding window: native fetch re-resolves on
// connect, and Bun's fetch ignores undici dispatchers so the socket can't be
// pinned to the validated IP portably. It turns "rebind once, reach internal
// forever" into "win a DNS race per request", layered on the config-time check.
async function assertConfiguredUrlsArePublic(config) {
  const checks = [];
  for (const field of ['dockingApiUrl', 'diffdockApiUrl']) {
    const value = config[field];
    if (value && value !== DEFAULT_LIGAND_SERVICE_CONFIG[field]) {
      checks.push(assertValidHttpUrl(value, field));
    }
  }
  await Promise.all(checks);
}

async function recordAuditEvent(req, action, details = {}, status = 'success') {
  try {
    if (!auditLogsCollection) return;
    const event = {
      action,
      status,
      actorUsername: req?.user?.username || details.actorUsername || null,
      actorRole: req?.user?.role || details.actorRole || null,
      companyId: req?.user?.companyId || details.companyId || null,
      companyName: req?.user?.companyName || details.companyName || null,
      targetType: details.targetType || null,
      targetId: details.targetId || null,
      details,
      ipAddress: req?.headers ? clientAddress(req) : null,
      userAgent: req?.headers?.['user-agent'] || null,
      timestamp: new Date()
    };
    await auditLogsCollection.insertOne(event);
  } catch (auditError) {
    console.error('Failed to record audit event:', auditError.message);
  }
}

async function requireCompanyAdmin(req, res, next) {
  try {
    // Demo JWTs carry demo:true even when the backing user is an owner.
    // Keep 403 (not 401) so the client does not treat this as a dead session.
    if (req.user?.demo === true) {
      return res.status(403).json({ error: 'Demo sessions cannot manage company settings' });
    }
    if (!req.user?.companyId || !req.user?.username) {
      return res.status(403).json({ error: 'Company admin access required' });
    }
    const dbUser = await usersCollection.findOne(
      { username: req.user.username, companyId: req.user.companyId },
      { projection: { username: 1, role: 1, active: 1, companyId: 1, companyName: 1, isolatedTenant: 1, password: 1, passwordChangedAt: 1 } }
    );
    if (!dbUser || !sessionMatchesAccount(req.user, dbUser)) {
      return res.status(403).json({ error: 'User not found in company context' });
    }
    if (!sessionPasswordIsCurrent(req.user, dbUser)) {
      return res.status(401).json({ error: SESSION_REVOKED_MESSAGE });
    }
    if (dbUser.active === false) {
      return res.status(403).json({ error: 'User account is disabled' });
    }
    const company = await getCompanyRecord(dbUser.companyId);
    if (!company) {
      return res.status(403).json({ error: 'Company not found' });
    }
    if (company.active === false) {
      return res.status(403).json({ error: 'Company is disabled' });
    }
    // Isolated single-customer tenants never expose company-admin or team controls.
    if (company.isolatedCustomer === true || dbUser.isolatedTenant === true) {
      return res.status(403).json({ error: 'Company admin access is not available for individual customer accounts' });
    }
    if (!['owner', 'admin'].includes(dbUser.role)) {
      return res.status(403).json({ error: 'Admin role required' });
    }
    req.user.role = dbUser.role;
    req.user.companyName = req.user.companyName || dbUser.companyName || company.name || null;
    next();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

// A demo login is shared. Owner-scoped order queries alone would still
// expose every visitor's billing and shipping details to the next visitor.
function requirePrivateBillingAccount(req, res, next) {
  if (req.user?.demo === true || isDemoAccount(req.dbUser || req.user, process.env.DEMO_USERNAME)) {
    return res.status(403).json({ code: 'DEMO_BILLING_DISABLED', error: 'Sign in with a personal account to use billing and orders.' });
  }
  next();
}

async function requireActiveUser(req, res, next) {
  try {
    if (!req.user?.username) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const userQuery = req.user.companyId
      ? { username: req.user.username, companyId: req.user.companyId }
      : { username: req.user.username };
    const dbUser = await usersCollection.findOne(userQuery, {
      projection: { creditedCheckoutKeys: 0, lastStripeSessionId: 0, orderAddresses: 0 }
    });

    if (!dbUser || !sessionMatchesAccount(req.user, dbUser)) {
      return res.status(403).json({ error: 'User not found' });
    }
    // 401: this session is dead, unlike the 403 refusals around it.
    if (!sessionPasswordIsCurrent(req.user, dbUser)) {
      return res.status(401).json({ error: SESSION_REVOKED_MESSAGE });
    }
    delete dbUser.password; // needed only for the check above; never reaches a handler
    if (dbUser.active === false) {
      return res.status(403).json({ error: 'User account is disabled' });
    }
    if (dbUser.companyId) {
      const company = await getCompanyRecord(dbUser.companyId);
      if (!company) return res.status(403).json({ error: 'Company not found' });
      if (company.active === false) return res.status(403).json({ error: 'Company is disabled' });
      req.user.companyId = dbUser.companyId;
      req.user.companyName = dbUser.companyName || company.name || null;
      req.user.role = dbUser.role || req.user.role || 'member';
      // Read fresh on this request; handlers reuse it instead of reading again.
      // It has no logo or ligand-file bytes, so never write it back.
      req.company = company;
    }

    req.dbUser = dbUser;
    next();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/**
 * Atomically take one simulation credit. The balance test lives in the update filter, not in
 * a preceding read: two concurrent requests against a single remaining token would both pass
 * a separate read and drive the balance negative.
 *
 * Returns {ok: true} on success, {ok: false, error} otherwise. Sets req.simulationTokenCharged
 * so refundSimulationToken can give the credit back if the work it paid for never happened.
 *
 * Pass refundOnDisconnect: false for any route that persists a cacheable result. See the
 * backstop below — for those routes the work outlives the connection and a disconnect refund
 * hands back a credit for a dock that completes, gets stored, and is then served free.
 */
async function chargeSimulationToken(req, res, feature, { refundOnDisconnect = true } = {}) {
  const identity = creditAccountFilter(req);

  const result = await usersCollection.updateOne(
    { ...identity, active: { $ne: false }, simulationTokens: { $gt: 0 } },
    {
      $inc: { simulationTokens: -1 },
      $set: { updatedAt: new Date() }
    }
  );

  if (result.matchedCount === 0) {
    // Only on the failure path: work out which precondition failed so the caller can say.
    const userDoc = await usersCollection.findOne(identity, {
      projection: { active: 1, simulationTokens: 1 }
    });
    if (userDoc?.active === false) {
      return { ok: false, error: 'User account is disabled' };
    }
    return { ok: false, error: 'No simulation tokens left' };
  }

  req.simulationTokenCharged = feature;
  unfinishedCharges.add(req);

  // Backstop. Metered routes have many early returns between the charge and the
  // upstream call — a missing key, a bad SMILES, an unreachable PDB — and each one
  // used to keep the credit. Rather than rely on every branch remembering to
  // refund, settle up when the response ends: a request that ends in an error
  // status produced no simulation, so it owes nothing. Explicit refunds clear the
  // flag first, so this cannot double-refund.
  //
  // Bun 1.3.12 can emit neither response 'finish' nor 'close' after a client
  // disconnect, even when the handler later ends an error response. Check status
  // at end() as well as finish; do not make error refunds depend on socket events.
  // req 'close' is NOT a disconnect signal: it fires on completed request bodies,
  // and Bun's req.socket.destroyed can remain false after the client leaves.
  // No reliable disconnect signal was found in Bun's node:http adapter; retain
  // response 'close' as a best-effort refund where supported. A disconnected
  // request that later succeeds cannot be refunded reliably on Bun 1.3.12.
  //
  // The distinction matters and is not cosmetic. Nothing cancels the upstream call
  // when the client disconnects — AbortSignal.timeout aborts on time, not on the
  // browser going away — so the work continues either way. Where nothing is
  // persisted (the NVIDIA routes, DiffDock) the user got no artifact, and
  // refunding is right. Where the result is written to simulation_logs and served
  // from cache on the next identical request (/api/simulation), the dock happens,
  // is stored, and is then free forever after — so refunding on disconnect would
  // give the credit away for work that was delivered. A "persisted" flag cannot
  // fix that: 'close' fires long before insertOne runs.
  const refundErrorStatus = () => {
    if (res.statusCode >= 400 && req.simulationTokenCharged) {
      refundSimulationToken(req, `HTTP ${res.statusCode}`).catch(() => {});
    }
  };
  if (res && typeof res.end === 'function') {
    const originalEnd = res.end;
    res.end = function (...args) {
      refundErrorStatus();
      unfinishedCharges.delete(req);
      return originalEnd.apply(this, args);
    };
  }
  if (res && typeof res.on === 'function') {
    res.on('finish', refundErrorStatus);
    if (refundOnDisconnect) {
      res.on('close', () => {
        if (!res.writableEnded && req.simulationTokenCharged) {
          refundSimulationToken(req, 'client disconnected before a result was sent').catch(() => {});
        }
      });
    }
  }

  await recordAuditEvent(req, 'usage.token.consume', {
    targetType: 'feature',
    targetId: feature,
    feature
  });

  return { ok: true };
}

// The account this request was authorized for. A username can be reused while a long
// run is in progress, and the refund must not go to the new holder.
function creditAccountFilter(req) {
  return {
    username: req.user.username,
    ...(req.user.companyId && { companyId: req.user.companyId }),
    ...(req.dbUser?._id && { _id: req.dbUser._id })
  };
}

// Requests that took a credit and have not answered yet. A restart kills them, so
// shutdown refunds what is left here.
const unfinishedCharges = new Set();
function markWorkDelivered(req) {
  unfinishedCharges.delete(req);
  req.reservedCompanyRun = null;
}

function consumeSimulationToken(feature) {
  return async (req, res, next) => {
    try {
      const charged = await chargeSimulationToken(req, res, feature);
      if (!charged.ok) {
        return res.status(403).json({ error: charged.error });
      }
      next();
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  };
}

/**
 * Give back the credit consumeSimulationToken took, when the simulation it paid for never
 * ran. Every metered route decrements before calling its upstream, so an upstream that is
 * down — Asinex during a Moscow outage, NVIDIA returning 429 — would otherwise charge for
 * work that produced nothing.
 *
 * Safe to call unconditionally in a catch block: it is a no-op unless this request charged,
 * and it clears the flag so a second call cannot mint a credit. Never throws — a failed
 * refund must not replace the upstream error the caller is about to report.
 */
async function refundSimulationToken(req, reason) {
  const feature = req?.simulationTokenCharged;
  unfinishedCharges.delete(req);
  if (!feature) return false;
  req.simulationTokenCharged = null;

  try {
    const result = await usersCollection.updateOne(
      creditAccountFilter(req),
      {
        $inc: { simulationTokens: 1 },
        $set: { updatedAt: new Date() }
      }
    );

    if (result.matchedCount === 0) return false;

    await recordAuditEvent(req, 'usage.token.refund', {
      targetType: 'feature',
      targetId: feature,
      feature,
      reason: typeof reason === 'string' ? reason.slice(0, 200) : 'upstream failure'
    });
    return true;
  } catch (error) {
    console.error(`[credits] refund failed for ${req.user?.username} on ${feature}:`, error.message);
    return false;
  }
}

function secretsEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireAdmetCallbackAuth(req, res, next) {
  const expectedSecret = process.env.ADMET_CALLBACK_SECRET;
  if (!expectedSecret) {
    return res.status(503).json({ error: 'ADMET_CALLBACK_SECRET is not configured' });
  }
  const providedSecret = req.get('x-admet-secret');
  // 403, not 401 — the client logs out on any same-origin 401, and this is a
  // worker shared-secret check, not a user session.
  if (!secretsEqual(providedSecret, expectedSecret)) {
    return res.status(403).json({ error: 'Invalid ADMET callback secret' });
  }
  if (!admetJobsCollectionName()) {
    return res.status(503).json({ error: 'ADMET queue is not configured' });
  }
  next();
}

function requireAdmetQueue(res) {
  if (process.env.ADMET_CALLBACK_SECRET && admetJobsCollectionName()) return true;
  res.status(503).json({
    code: 'SERVICE_NOT_CONFIGURED',
    error: 'ADMET prediction is not configured on this server. No credits were charged.'
  });
  return false;
}

// Public progress never includes raw worker errors or molecular inputs.
function admetProgress(job) {
  switch (job?.status) {
    case 'queued': return { status: 'queued', message: 'Waiting for the ADMET worker.' };
    case 'running': return { status: 'running', message: 'Calculating ADMET properties.' };
    case 'error': return { status: 'error', message: 'ADMET prediction failed. No result was saved.' };
    case 'done': return { status: 'error', message: 'Processing finished but no saved result was found.' };
    default: return { status: 'missing', message: 'No ADMET job was found.' };
  }
}

function getPublicAppUrl() {
  if (PUBLIC_APP_URL) return PUBLIC_APP_URL;
  if (process.env.NODE_ENV !== 'production') {
    return `http://localhost:${process.env.PORT || 3000}`;
  }
  throw new Error('FRONTEND_URL or BASE_URL must be configured to generate public email links');
}

async function fulfillCheckoutSession(session) {
  if (!billingEventsCollection || !usersCollection) {
    throw new Error('Database collections are not initialized');
  }

  const metadata = session.metadata || {};
  const stripeSessionId = session.id;
  if (typeof stripeSessionId !== 'string' || !stripeSessionId) {
    throw new Error('Stripe checkout session ID is missing');
  }
  const existingEvent = await billingEventsCollection.findOne({ stripeSessionId });
  if (existingEvent?.status === 'fulfilled') {
    return existingEvent;
  }

  if ((session.mode === 'payment' || metadata.purchaseType === 'plan_tokens') && session.payment_status !== 'paid') {
    // A delayed unpaid delivery must never overwrite a concurrent paid receipt.
    const unpaid = {
      stripeSessionId,
      status: 'ignored_unpaid',
      stripePaymentStatus: session.payment_status,
      updatedAt: new Date()
    };
    if (existingEvent) {
      await billingEventsCollection.updateOne(
        { stripeSessionId, status: { $ne: 'fulfilled' } },
        { $set: unpaid }
      );
    } else {
      await billingEventsCollection.updateOne(
        { stripeSessionId },
        { $setOnInsert: { ...unpaid, createdAt: new Date() } },
        { upsert: true }
      );
    }
    return null;
  }

  const credits = Number(metadata.credits || 0);
  const username = metadata.username || null;
  const companyId = metadata.companyId || null;

  if (metadata.purchaseType === 'plan_tokens') {
    if (!username || !Number.isSafeInteger(credits) || credits <= 0) {
      throw new Error('Stripe session is missing username or credits metadata');
    }

    // The buyer's account id too: the username may belong to someone else by now.
    const buyerId = toObjectIdSafe(metadata.userId);
    const userFilter = { username, ...(companyId && { companyId }), ...(buyerId && { _id: buyerId }) };
    // The balance and receipt must change in one Mongo write. Retain every key:
    // a retry can arrive after another purchase if billing_events failed to save.
    const checkoutKey = crypto.createHash('sha256').update(stripeSessionId).digest('hex');
    const updateResult = await usersCollection.updateOne(
      { ...userFilter, creditedCheckoutKeys: { $ne: checkoutKey }, lastStripeSessionId: { $ne: stripeSessionId } },
      {
        $inc: { simulationTokens: credits },
        $addToSet: { creditedCheckoutKeys: checkoutKey },
        $set: {
          lastPlanPurchased: metadata.plan || null,
          lastStripeSessionId: stripeSessionId,
          updatedAt: new Date()
        }
      }
    );

    if (updateResult.matchedCount === 0) {
      // Repair bookkeeping on a retry. Backfill the previous implementation's
      // last-session marker too, without incrementing the balance again.
      const receipt = await usersCollection.updateOne(
        { ...userFilter, $or: [{ creditedCheckoutKeys: checkoutKey }, { lastStripeSessionId: stripeSessionId }] },
        { $addToSet: { creditedCheckoutKeys: checkoutKey } }
      );
      if (!receipt.matchedCount) throw new Error('No user found for Stripe fulfillment');
    }
  }

  await billingEventsCollection.updateOne(
    { stripeSessionId },
    {
      $set: {
        stripeSessionId,
        status: 'fulfilled',
        purchaseType: metadata.purchaseType || 'unknown',
        plan: metadata.plan || null,
        username,
        companyId,
        credits,
        amountTotal: session.amount_total || null,
        currency: session.currency || null,
        stripeCustomerId: session.customer || null,
        stripePaymentStatus: session.payment_status || null,
        fulfilledAt: new Date(),
        updatedAt: new Date()
      },
      $setOnInsert: { createdAt: new Date() }
    },
    { upsert: true }
  );

  return { stripeSessionId, username, companyId, credits };
}
/**
 * @swagger
 * /create-checkout-session-onetime:
 *   post:
 *     summary: Buy a server-priced credit pack (molecule checkout is retired)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [planName]
 *             properties:
 *               planName:
 *                 type: string
 *                 enum: [Standard, Academic, Professional]
 *     responses:
 *       200:
 *         description: Credit-pack checkout session created
 *       503:
 *         description: CATALOG_RETIRED for molecule or legacy amount requests
 */
app.post('/create-checkout-session-onetime', checkoutRateLimit, ensureMongoConnected, authenticateToken, requireActiveUser, requirePrivateBillingAccount, async (req, res) => {
  try {
    const { planName } = req.body;
    const appUrl = getPublicAppUrl(req);
    const plan = getPlan(planName);

    if (plan) {
      if (plan.priceCents <= 0) {
        return res.status(400).json({ error: 'Trial plans do not use Stripe checkout' });
      }

      const session = await stripe.checkout.sessions.create(buildPlanCheckoutSessionParams({
        appUrl,
        plan,
        user: req.user,
      }));

      await billingEventsCollection.updateOne(
        { stripeSessionId: session.id },
        {
          $set: {
            stripeSessionId: session.id,
            status: 'pending',
            purchaseType: 'plan_tokens',
            plan: plan.displayName,
            username: req.user.username,
            companyId: req.user.companyId || null,
            credits: plan.credits,
            amountTotal: plan.priceCents,
            currency: 'usd',
            updatedAt: new Date()
          },
          $setOnInsert: { createdAt: new Date() }
        },
        { upsert: true }
      );

      return res.json({ url: session.url, sessionId: session.id });
    }

    // No legacy cart or arbitrary client total may bypass the retired supplier
    // catalog. Credit packs above remain server-priced and independent.
    return refuseRetiredCatalog(req, res);
  } catch (error) {
    console.error('Error creating one-time checkout session:', error);
    res.status(500).json({ error: 'Unable to start checkout. Please try again.' });
  }
});

// Linker data and geometry run on the scientific host. Unconfigured builds
// report unavailable; uploaded structures never go to an external supplier.
app.use('/api/link-fragments', ensureMongoConnected, authenticateToken, requireActiveUser,
  createLinkFragmentsRouter({ baseUrl: process.env.LINK_FRAGMENTS_BASE }));

// Owned-catalog checkout uses signed search rows and the shared workbook price
// book. Keep it separate from retired supplier aliases and credit-pack billing.
app.use('/api/compound-shop/checkout', checkoutRateLimit);
// Keep private signup defaults out of the general user and session payloads.
app.get('/api/compound-shop/addresses', ensureMongoConnected, authenticateToken, requireActiveUser, requirePrivateBillingAccount, async (req, res) => {
  try {
    const owner = await usersCollection.findOne(
      { _id: req.dbUser._id },
      { projection: { orderAddresses: 1 } }
    );
    res.set('Cache-Control', 'private, no-store');
    res.json(serializeOrderAddresses(owner?.orderAddresses));
  } catch (error) {
    console.error('[compound-shop] saved addresses read failed:', error.message);
    res.status(500).json({ error: 'Unable to load saved addresses.' });
  }
});
app.use('/api/compound-shop', ensureMongoConnected, authenticateToken, requireActiveUser, requirePrivateBillingAccount,
  createCompoundShopRouter({
    stripe,
    getOrders: () => client.db().collection('compound_orders'),
    secret: JWT_SECRET,
    getAppUrl: getPublicAppUrl,
    stockAvailability,
  }));

// Credit-plan checkout is restricted to company admins. Credits are granted only
// by the verified Stripe webhook. Supplier molecule checkout is retired. See docs/STRIPE_LIVE_CUTOVER.md.
app.post('/create-checkout-session', checkoutRateLimit, ensureMongoConnected, authenticateToken, requireCompanyAdmin, requirePrivateBillingAccount, async (req, res) => {
  try {
    const { planName } = req.body;
    const plan = getPlan(planName);
    if (!plan || plan.priceCents <= 0) {
      return res.status(400).json({ error: 'Unknown paid plan' });
    }

    const appUrl = getPublicAppUrl(req);
    
    const session = await stripe.checkout.sessions.create(buildPlanCheckoutSessionParams({
      appUrl,
      plan,
      user: req.user,
    }));

    await billingEventsCollection.updateOne(
      { stripeSessionId: session.id },
      {
        $set: {
          stripeSessionId: session.id,
          status: 'pending',
          purchaseType: 'plan_tokens',
          plan: plan.displayName,
          username: req.user.username,
          companyId: req.user.companyId || null,
          credits: plan.credits,
          amountTotal: plan.priceCents,
          currency: 'usd',
          updatedAt: new Date()
        },
        $setOnInsert: { createdAt: new Date() }
      },
      { upsert: true }
    );

    res.json({ url: session.url, sessionId: session.id });
  } catch (error) {
    console.error('Error creating checkout session:', error);
    res.status(500).json({ error: 'Unable to start checkout. Please try again.' });
  }
});

// Get session details endpoint
app.get('/checkout-session/:sessionId', ensureMongoConnected, authenticateToken, requireActiveUser, requirePrivateBillingAccount, async (req, res) => {
  try {
    const session = await stripe.checkout.sessions.retrieve(req.params.sessionId);
    if (session.metadata?.username !== req.dbUser.username
      || (session.metadata.companyId && session.metadata.companyId !== req.dbUser.companyId)
      || (session.metadata.userId && session.metadata.userId !== String(req.dbUser._id))) {
      return res.status(403).json({ error: 'Checkout session does not belong to this user' });
    }
    res.json(session);
  } catch (error) {
    console.error('Error retrieving session:', error);
    res.status(500).json({ error: 'Unable to retrieve checkout details. Please try again.' });
  }
});



/**
 * @swagger
 * /api/signup:
 *   post:
 *     summary: Signup a new user
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               username:
 *                 type: string
 *               password:
 *                 type: string
 *               email:
 *                 type: string
 *               organization:
 *                 type: string
 *                 description: Company name (required) — drives multi-tenant branding
 *     responses:
 *       200:
 *         description: Signup successful
 *       403:
 *         description: Public signup is closed (the default). Accounts are invite-only.
 */
app.post('/api/signup', authRateLimit, ensureMongoConnected, asyncRoute(async (req, res) => {
  // Public signup is closed by default (ALLOW_PUBLIC_SIGNUP=true opts in).
  // When open, every signup creates ONE isolated single-customer tenant and
  // ONE member login — never joining or claiming an existing organization, and
  // granting no owner/team/company-admin powers. 403, not 401 — the client logs
  // out on any same-origin 401, and this is authorization, not a dead session.
  if (!PUBLIC_SIGNUP_ENABLED) {
    await recordAuditEvent(req, 'auth.signup.rejected_closed', {
      username: typeof req.body?.username === 'string' ? req.body.username.trim().slice(0, 64) : undefined,
    }, 'failure');
    return res.status(403).json({
      error: 'Public signup is closed. Ask an administrator for an invitation.',
    });
  }

  try {
    if (!identityIndexesReady) return res.status(503).json({ error: 'Account creation is temporarily unavailable.' });
    const validated = validatePublicSignupBody(req.body, PASSWORD_POLICY);
    if (validated.error) {
      return res.status(400).json({ error: validated.error });
    }

    const {
      username,
      usernameLower,
      email,
      emailLower,
      password,
      organization,
      contactName,
      phone,
      orderAddresses,
    } = validated;

    const existing = await usersCollection.findOne(
      buildIdentityConflictFilter({ username, email }),
      { projection: { _id: 1 } }
    );
    if (existing) {
      return res.status(409).json({ error: 'User or email already exists' });
    }

    const hash = await bcrypt.hash(password, 10);
    const now = new Date();
    const {
      userObjectId,
      companyId,
      companyDoc,
      userDoc,
    } = buildIsolatedCustomerRecords({
      username,
      usernameLower,
      email,
      emailLower,
      passwordHash: hash,
      organization,
      contactName,
      phone,
      orderAddresses,
      defaultUsagePolicy: DEFAULT_USAGE_POLICY,
      monthKey: getCurrentMonthKey(now),
      now,
    });

    // Atlas publishes both records atomically. Only standalone Mongo needs compensation.
    try {
      const hello = await client.db().command({ hello: 1 });
      if (hello.setName || hello.msg === 'isdbgrid' || hello.serviceId) {
        await client.withSession((session) => session.withTransaction(async () => {
          await usersCollection.insertOne(userDoc, { session });
          await companiesCollection.insertOne(companyDoc, { session });
        }));
      } else {
        await usersCollection.insertOne(userDoc);
        try {
          await companiesCollection.insertOne(companyDoc);
        } catch (error) {
          await usersCollection.deleteOne({ _id: userObjectId });
          throw error;
        }
      }
    } catch (insertError) {
      if (insertError?.code === 11000) {
        return res.status(409).json({ error: 'User or email already exists' });
      }
      throw insertError;
    }

    const userId = userObjectId.toHexString();
    const token = signSessionToken(userDoc);
    res.json({
      message: 'Signup successful.',
      token,
      user: {
        userId,
        username,
        email,
        companyId,
        companyName: organization,
        role: 'member',
        accountType: 'customer',
        simulationTokens: userDoc.simulationTokens,
        verified: true,
        mustChangePassword: false
      },
      company: { id: companyId, name: organization },
      role: 'member'
    });

    await recordAuditEvent(req, 'company.user.signup', {
      actorUsername: username,
      actorRole: 'member',
      targetType: 'user',
      targetId: username,
      companyId,
      companyName: organization,
      role: 'member',
      isolatedTenant: true
    });
  } catch (error) {
    console.error('[auth] public signup failed:', error.message);
    res.status(500).json({ error: 'Unable to complete signup. Please try again.' });
  }
}));

app.get('/api/verify-email', ensureMongoConnected, asyncRoute(async (req, res) => {
  const { token } = req.query;
  if (!token) return res.status(400).send('Invalid verification link');
  try {
    const link = readVerificationToken(token, JWT_SECRET);
    const accountId = link && toObjectIdSafe(link.userId);
    // The address must still be the one the link was mailed to. Opening a link twice is fine.
    const account = accountId && await usersCollection.findOneAndUpdate(
      { _id: accountId, email: link.email, active: { $ne: false } },
      { $set: { verified: true }, $unset: { verificationEmailSends: '' } },
      { returnDocument: 'after', includeResultMetadata: false, projection: { username: 1, companyName: 1 } }
    );
    if (!account) throw new Error('Invalid verification link');
    const { username, companyName } = account;
    
    // Send success HTML page
    const signInUrl = `${getPublicAppUrl()}/auth/sign-in`;
    // Any signed-up user chooses the company name in their own token.
    const brandName = escapeHtml(getBrandName(companyName));
    const successHTML = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Email Verified - ${brandName}</title>
        <style>
            body {
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                background: linear-gradient(135deg, #1e3a8a 0%, #3b82f6 100%);
                margin: 0;
                padding: 20px;
                min-height: 100vh;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .container {
                background: white;
                padding: 40px;
                border-radius: 12px;
                box-shadow: 0 10px 25px rgba(0,0,0,0.1);
                text-align: center;
                max-width: 500px;
                width: 100%;
            }
            .success-icon {
                width: 64px;
                height: 64px;
                background: #10b981;
                border-radius: 50%;
                display: flex;
                align-items: center;
                justify-content: center;
                margin: 0 auto 20px;
                color: white;
                font-size: 24px;
            }
            h1 {
                color: #1e3a8a;
                margin-bottom: 10px;
                font-size: 24px;
            }
            p {
                color: #4b5563;
                margin-bottom: 30px;
                line-height: 1.6;
            }
            .login-button {
                background: linear-gradient(135deg, #3b82f6 0%, #1e40af 100%);
                color: white;
                padding: 12px 24px;
                text-decoration: none;
                border-radius: 8px;
                display: inline-block;
                font-weight: 600;
                transition: transform 0.2s;
            }
            .login-button:hover {
                transform: translateY(-1px);
            }
            .logo {
                font-size: 20px;
                font-weight: bold;
                color: #1e3a8a;
                margin-bottom: 20px;
            }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="logo">${escapeHtml(getBrandName(companyName).toUpperCase())}</div>
            <div class="success-icon">✓</div>
            <h1>Email Verified Successfully!</h1>
            <p>Welcome to ${brandName}, ${escapeHtml(username || 'User')}! Your email has been verified and your account is now active.</p>
            <p>You can now access all features of our molecular research platform.</p>
            <a href="${signInUrl}" class="login-button">Sign In to Your Account</a>
        </div>
    </body>
    </html>`;
    
    res.send(successHTML);
  } catch (_err) {
    const requestLinkUrl = `${getPublicAppUrl()}/auth/sign-in?verifyEmail=1`;
    const errorHTML = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Verification Error - ${getPlatformName()}</title>
        <style>
            body {
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                background: linear-gradient(135deg, #dc2626 0%, #991b1b 100%);
                margin: 0;
                padding: 20px;
                min-height: 100vh;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .container {
                background: white;
                padding: 40px;
                border-radius: 12px;
                box-shadow: 0 10px 25px rgba(0,0,0,0.1);
                text-align: center;
                max-width: 500px;
                width: 100%;
            }
            .error-icon {
                width: 64px;
                height: 64px;
                background: #dc2626;
                border-radius: 50%;
                display: flex;
                align-items: center;
                justify-content: center;
                margin: 0 auto 20px;
                color: white;
                font-size: 24px;
            }
            h1 {
                color: #dc2626;
                margin-bottom: 10px;
                font-size: 24px;
            }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="error-icon">✗</div>
            <h1>Verification Failed</h1>
            <p>The verification link is invalid or has expired.</p>
            <p><a href="${requestLinkUrl}">Request a new verification email</a></p>
        </div>
    </body>
    </html>`;
    res.status(400).send(errorHTML);
  }
}));

// Resolve a company's branded email palette, failing open to the default.
// Email sends must never break because branding is missing or malformed:
// a null company or a normalizeBrandPalette throw both yield DEFAULT_BRAND_PALETTE.
function resolveCompanyEmailPalette(company) {
  try {
    return normalizeBrandPalette(company?.branding?.palette || {});
  } catch {
    return DEFAULT_BRAND_PALETTE;
  }
}

async function sendVerificationLink(user) {
  let claimedAt = null;
  try {
    const company = user.companyId ? await getCompanyRecord(user.companyId) : null;
    if (user.companyId && (!company || company.active === false)) return;

    const now = new Date();
    if (!await claimVerificationEmail(usersCollection, user._id, now)) return;
    claimedAt = now;

    const appUrl = getPublicAppUrl();
    const verificationUrl = `${appUrl}/api/verify-email?token=${encodeURIComponent(signVerificationToken(user, JWT_SECRET))}`;
    await sendTitanEmail({
      name: user.username,
      subject: `Verify your email - ${getBrandName(user.companyName)}`,
      message: [
        'Use the link below to verify your email address. This link expires in 24 hours.',
        verificationUrl,
        'If you did not create this account, you can ignore this email.'
      ].join('\n\n'),
      recipientEmail: user.email.trim(),
      htmlContent: generateVerificationEmailHTML(user.username, verificationUrl, {
        companyName: user.companyName,
        platformName: getPlatformName(),
        signInUrl: `${appUrl}/auth/sign-in`,
        palette: resolveCompanyEmailPalette(company)
      })
    });
  } catch (error) {
    console.error('Verification email failed:', error.message);
    if (claimedAt) {
      await releaseVerificationEmail(usersCollection, user._id, claimedAt)
        .catch((releaseError) => console.error('Verification email release failed:', releaseError.message));
    }
  }
}

// Answers the same for every identifier, and before any mail work starts: neither the
// text nor the response time may tell a stranger whether an account exists or is unverified.
app.post('/api/verify-email/request', verificationEmailRateLimit, ensureMongoConnected, asyncRoute(async (req, res) => {
  const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
  if (!identifier || identifier.length > 254) {
    return res.status(400).json({ error: 'Email or username is required' });
  }

  // Same matching as sign-in, limited to accounts that still need a link.
  const idPattern = `^\\s*${escapeRegExp(identifier)}\\s*$`;
  const user = await usersCollection.findOne({
    verified: { $ne: true },
    active: { $ne: false },
    $or: [
      { username: identifier },
      { usernameLower: identifier.toLowerCase() },
      { username: { $regex: idPattern } },
      { email: { $regex: idPattern, $options: 'i' } }
    ]
  }, { projection: { username: 1, email: 1, companyId: 1, companyName: 1 } });

  res.json({ message: 'If this account still needs verification, a link has been sent. Links can be requested every 5 minutes, up to 5 a day.' });

  if (typeof user?.email === 'string' && user.email.trim() && !isDemoAccount(user, process.env.DEMO_USERNAME)) {
    void sendVerificationLink(user);
  }
}));

app.post('/api/password-reset/request', authRateLimit, ensureMongoConnected, asyncRoute(async (req, res) => {
  const identifier = typeof req.body?.email === 'string' && req.body.email.trim()
    ? req.body.email.trim()
    : (typeof req.body?.username === 'string' ? req.body.username.trim() : '');

  if (!identifier || identifier.length > 254) {
    return res.status(400).json({ error: 'Email or username is required' });
  }

  const identifierLower = identifier.toLowerCase();
  const idPattern = `^\\s*${escapeRegExp(identifier)}\\s*$`;
  const user = await usersCollection.findOne({
    $or: [
      { email: identifierLower },
      { emailLower: identifierLower },
      { email: { $regex: idPattern, $options: 'i' } },
      { username: identifier },
      { usernameLower: identifierLower },
      { username: { $regex: idPattern } }
    ]
  });

  const demoUsername = (process.env.DEMO_USERNAME || '').trim();
  let resetCompany = null;
  let companyAllowed = true;
  if (user?.companyId) {
    try {
      resetCompany = await getCompanyRecord(user.companyId);
      companyAllowed = Boolean(resetCompany && resetCompany.active !== false);
    } catch (companyError) {
      console.warn('Password reset company lookup failed:', companyError.message);
      companyAllowed = false;
    }
  }

  // Never send a password reset email for disabled accounts, disabled companies,
  // or the configured demo account, while returning the same generic response to
  // avoid account enumeration.
  if (user?.email && user.active !== false && companyAllowed && !isDemoAccount(user, demoUsername)) {
    const resetToken = jwt.sign(
      {
        reset: true,
        userId: user._id.toString(),
        email: user.email,
        username: user.username,
        pwv: passwordVersionTag(user.password),
      },
      JWT_SECRET,
      { expiresIn: '30m' }
    );
    const resetUrl = `${getPublicAppUrl(req)}/auth/sign-in?resetToken=${encodeURIComponent(resetToken)}`;

    const resetPalette = resolveCompanyEmailPalette(resetCompany);
    const resetHtml = generatePasswordResetEmailHTML(user.username, resetUrl, {
      palette: resetPalette,
      companyName: user.companyName
    });

    try {
      await sendTitanEmail({
        name: user.username,
        subject: `Reset your ${getBrandName(user.companyName)} password`,
        message: [
          'Use the link below to reset your password. This link expires in 30 minutes.',
          resetUrl,
          'If you did not request this reset, you can ignore this email.'
        ].join('\n\n'),
        recipientEmail: user.email,
        htmlContent: resetHtml
      });
    } catch (error) {
      console.error('Password reset email failed:', error.message);
    }
  }

  res.json({ message: 'If the account exists, a reset email has been sent.' });
}));

app.post('/api/password-reset/confirm', authRateLimit, ensureMongoConnected, async (req, res) => {
  const { token, password } = req.body || {};
  if (typeof token !== 'string' || !token || typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Reset token and new password are required' });
  }
  const passwordCheck = validatePasswordInput(password, PASSWORD_POLICY);
  if (passwordCheck.error) {
    return res.status(400).json({ error: passwordCheck.error });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded.reset || typeof decoded.email !== 'string' || !decoded.email) {
      return res.status(400).json({ error: 'Invalid reset token' });
    }

    let lookupFilter;
    if (decoded.userId !== undefined) {
      const oid = toObjectIdSafe(String(decoded.userId));
      if (!oid) return res.status(400).json({ error: 'Invalid reset token' });
      lookupFilter = { _id: oid, email: decoded.email };
      if (typeof decoded.username === 'string' && decoded.username) {
        lookupFilter.username = decoded.username;
      }
    } else {
      lookupFilter = { email: decoded.email };
      if (typeof decoded.username === 'string' && decoded.username) {
        lookupFilter.username = decoded.username;
      }
    }

    const targetUser = await usersCollection.findOne(lookupFilter);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    const demoUsername = (process.env.DEMO_USERNAME || '').trim();
    if (isDemoAccount(targetUser, demoUsername)) {
      return res.status(403).json({ error: 'Password reset is not permitted for the demo account' });
    }
    if (targetUser.active === false) {
      return res.status(403).json({ error: 'User account is disabled' });
    }
    if (targetUser.companyId) {
      const company = await getCompanyRecord(targetUser.companyId);
      if (!company || company.active === false) {
        return res.status(403).json({ error: 'Company is disabled' });
      }
    }
    if (typeof decoded.pwv === 'string') {
      const currentTag = passwordVersionTag(targetUser.password);
      if (!secretsEqual(decoded.pwv, currentTag)) {
        return res.status(400).json({ error: 'Invalid or expired reset token' });
      }
    }

    const hash = await bcrypt.hash(password, 10);
    // Match the hash read above: two submits of one link must not both win.
    const saved = await usersCollection.updateOne(
      { _id: targetUser._id, password: targetUser.password ?? null },
      {
        $set: {
          password: hash,
          mustChangePassword: false,
          passwordChangedAt: new Date(),
          updatedAt: new Date()
        }
      }
    );

    if (!saved.matchedCount) return res.status(400).json({ error: 'Invalid or expired reset token' });

    await recordAuditEvent(req, 'auth.password.reset_confirm', {
      actorUsername: targetUser.username,
      actorRole: targetUser.role || 'member',
      companyId: targetUser.companyId || null,
      companyName: targetUser.companyName || null,
      targetType: 'user',
      targetId: targetUser.username
    });

    res.json({ message: 'Password reset successful' });
  } catch (_error) {
    res.status(400).json({ error: 'Invalid or expired reset token' });
  }
});

/**
 * @swagger
 * /api/signin:
 *   post:
 *     summary: Signin a user
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               username:
 *                 type: string
 *               password:
 *                 type: string
 *     responses:
 *       200:
 *         description: Signin successful
 */
/**
 * @swagger
 * /api/demo-session:
 *   post:
 *     summary: Start a read-only demo session without credentials
 *     tags: [Authentication]
 *     responses:
 *       200:
 *         description: Demo session issued (same shape as /api/signin)
 *       404:
 *         description: No demo account is configured
 */
// "Proceed to Demo" — the button the legacy sign-in page has always had, kept
// because it is a wanted product feature.
//
// What changes is only where the credentials live. The legacy implementation put
// them in the component:
//
//     const handleDemoLogin = async () => { setEmail("tester123"); setPassword("Tester!23");
//
// The legacy public site served that frontend from a Vite dev server, so anyone
// could read them unminified at /src/pages/auth/sign-in.jsx and sign in as that
// account directly — no button needed. Public is now pyxis-web + client/dist on
// :5174 (Vite :5173 is rollback only). Moving the lookup server-side means the
// browser never sees a password, and the demo account's password can be rotated
// without touching the frontend.
//
// DEMO_USERNAME is required; unset means no demo and the button hides itself.
// The account is an ordinary user record, so every downstream guard — active,
// verified, company, credits — applies to it unchanged.
app.post('/api/demo-session', authRateLimit, ensureMongoConnected, asyncRoute(async (req, res) => {
  const demoUsername = (process.env.DEMO_USERNAME || '').trim();
  if (!demoUsername) {
    return res.status(404).json({ error: 'No demo account is configured' });
  }
  if (demoUsername.toLowerCase() === 'tester123') {
    console.warn('demo-session: DEMO_USERNAME matches legacy tester123 account; using configured server-side user record');
  }
  const user = await usersCollection.findOne({ username: demoUsername });
  if (!user) {
    console.warn(`demo-session: DEMO_USERNAME="${demoUsername}" matches no user`);
    return res.status(404).json({ error: 'No demo account is configured' });
  }
  if (user.active === false || !user.verified) {
    return res.status(403).json({ error: 'The demo account is not available right now' });
  }
  if (user.companyId) {
    const company = await getCompanyRecord(user.companyId);
    if (!company || company.active === false) {
      return res.status(403).json({ error: 'The demo account is not available right now' });
    }
  }
  // Same lazy tenant backfill as /api/signin — demo JWTs must carry companyId when safe.
  const tenantUser = await ensureUserTenantOnLogin({
    usersCollection,
    companiesCollection,
    user,
  });
  const token = signSessionToken(tenantUser, { demo: true });
  res.json({
    message: 'Demo session started',
    token,
    user: {
      username: tenantUser.username,
      email: tenantUser.email,
      companyId: tenantUser.companyId || null,
      companyName: tenantUser.companyName || null,
      role: tenantUser.role || 'member',
      simulationTokens: typeof tenantUser.simulationTokens === 'number' ? tenantUser.simulationTokens : 0,
      verified: tenantUser.verified,
      mustChangePassword: false,
      demo: true
    }
  });
  await recordAuditEvent(req, 'auth.demo_session.start', {
    actorUsername: tenantUser.username,
    targetType: 'user',
    targetId: user.username
  });
}));

/**
 * @swagger
 * /api/demo-session:
 *   get:
 *     summary: Whether a demo account is configured (drives the button's visibility)
 *     tags: [Authentication]
 */
app.get('/api/demo-session', (_req, res) => {
  res.json({ available: Boolean((process.env.DEMO_USERNAME || '').trim()) });
});

app.post('/api/signin', authRateLimit, ensureMongoConnected, asyncRoute(async (req, res) => {
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  // Identifier may be a username or an email; trim it and match email
  // case-insensitively so autofill quirks don't lock users out.
  const identifier = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  if (!identifier || !password) return res.status(400).json({ error: 'Username and password required' });
  if (identifier.length > 254 || password.length > PASSWORD_MAX_LENGTH) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  // Whitespace-tolerant regexes also match legacy records stored with padding
  // before signup started trimming inputs.
  const idPattern = `^\\s*${escapeRegExp(identifier)}\\s*$`;
  const user = await usersCollection.findOne({
    $or: [
      { username: identifier },
      { usernameLower: identifier.toLowerCase() },
      { username: { $regex: idPattern } },
      { email: { $regex: idPattern, $options: 'i' } }
    ]
  });
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  if (user.active === false) return res.status(403).json({ error: 'User account is disabled' });
  if (user.companyId) {
    const company = await getCompanyRecord(user.companyId);
    if (!company) return res.status(403).json({ error: 'Company not found' });
    if (company.active === false) return res.status(403).json({ error: 'Company is disabled' });
  }
  const valid = await bcrypt.compare(password, storedPasswordHash(user));
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
  // Only after the password: a stranger must not learn that an account is unverified.
  if (!user.verified) {
    return res.status(403).json({
      code: 'EMAIL_NOT_VERIFIED',
      error: 'Your email address is not verified yet. Request a new verification link to continue.'
    });
  }
  // Prefer ensure-on-login over bulk Atlas surgery: when exactly one company exists,
  // stamp missing companyId/role/active so this JWT is tenant-ready. No JWT_SECRET rotate.
  const tenantUser = await ensureUserTenantOnLogin({
    usersCollection,
    companiesCollection,
    user,
  });
  const token = signSessionToken(tenantUser);
  res.json({
    message: 'Signin successful',
    token,
    user: {
      username: tenantUser.username,
      email: tenantUser.email,
      companyId: tenantUser.companyId || null,
      companyName: tenantUser.companyName || null,
      role: tenantUser.role || 'member',
      simulationTokens: typeof tenantUser.simulationTokens === 'number' ? tenantUser.simulationTokens : 0,
      verified: tenantUser.verified,
      mustChangePassword: tenantUser.mustChangePassword === true
    }
  });

  await recordAuditEvent(req, 'company.user.signin', {
    actorUsername: tenantUser.username,
    actorRole: tenantUser.role || 'member',
    companyId: tenantUser.companyId || null,
    companyName: tenantUser.companyName || null,
    targetType: 'user',
    targetId: tenantUser.username
  });
}));

app.post('/api/change-password', authRateLimit, ensureMongoConnected, authenticateToken, requireActiveUser, asyncRoute(async (req, res) => {
  const demoUsername = (process.env.DEMO_USERNAME || '').trim();
  if (req.user?.demo === true || isDemoAccount(req.dbUser, demoUsername)) {
    return res.status(403).json({ error: 'Demo sessions cannot change account passwords' });
  }
  const { currentPassword, newPassword } = req.body || {};
  if (typeof newPassword !== 'string' || !newPassword) {
    return res.status(400).json({ error: 'newPassword is required' });
  }
  const passwordCheck = validatePasswordInput(newPassword, PASSWORD_POLICY);
  if (passwordCheck.error) {
    return res.status(400).json({ error: passwordCheck.error });
  }

  const userQuery = req.user.companyId
    ? { username: req.user.username, companyId: req.user.companyId }
    : { username: req.user.username };
  const user = await usersCollection.findOne(userQuery);
  if (!user) return res.status(404).json({ error: 'User not found' });

  if (user.mustChangePassword !== true) {
    if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > PASSWORD_MAX_LENGTH) {
      return res.status(400).json({ error: 'currentPassword is required' });
    }
    const currentPasswordValid = await bcrypt.compare(currentPassword, storedPasswordHash(user));
    if (!currentPasswordValid) {
      // 400, not 401: the session is valid; only the submitted currentPassword
      // field is wrong. A 401 here would trip the client's auth interceptor and
      // wrongly log the user out for a typo.
      return res.status(400).json({ error: 'Current password is incorrect' });
    }
  }

  const hash = await bcrypt.hash(newPassword, 10);
  // Match the hash verified above, as the reset link does: a reset that lands in
  // between must win, not be overwritten by the session it just revoked.
  const saved = await usersCollection.updateOne(
    { _id: user._id, password: user.password ?? null },
    {
      $set: {
        password: hash,
        mustChangePassword: false,
        passwordChangedAt: new Date(),
        updatedAt: new Date()
      }
    }
  );

  if (!saved.matchedCount) {
    return res.status(409).json({ error: 'Your password was changed somewhere else. Please sign in again.' });
  }

  await recordAuditEvent(req, 'auth.password.change', {
    targetType: 'user',
    targetId: req.user.username
  });

  // Every earlier session is now dead, this one included. The caller must store this
  // token in place of its own to stay signed in.
  res.json({
    message: 'Password changed successfully',
    token: signSessionToken({ ...user, password: hash })
  });
}));

app.get('/api/hello', (_req, res) => {
  res.send('{"data":"hello"}');
});

// Admin-only debug endpoint to check if a user exists without exposing passwords.
app.get('/api/test-user/:username', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const { username } = req.params;
    // Scope the lookup to the admin's own company — this endpoint must not
    // disclose the existence of users in other tenants.
    const user = await usersCollection.findOne(
      { username, companyId: req.user.companyId },
      { projection: { password: 0, creditedCheckoutKeys: 0, lastStripeSessionId: 0, orderAddresses: 0 } }
    );
    
    if (user) {
      res.json({ 
        exists: true, 
        user: {
          username: user.username,
          email: user.email,
          verified: user.verified
        }
      });
    } else {
      res.json({ exists: false, username });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// limit=0, NaN and negative limits mean "everything" or an error to Mongo.
function boundedInt(raw, fallback, min, max) {
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

// Mol Price API Endpoints
/**
 * @swagger
 * /api/mol-price:
 *   get:
 *     summary: Get molecules with pagination and search
 *     tags: [Mol Price]
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 10
 *         description: Maximum number of molecules to return
 *       - in: query
 *         name: skip
 *         schema:
 *           type: integer
 *           default: 0
 *         description: Number of molecules to skip (for pagination)
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search in ASINEX_ID, IUPAC_NAME, SMILES_STRING, or BRUTTO_FORMULA
 *     responses:
 *       200:
 *         description: List of molecules with pagination info
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 total:
 *                   type: integer
 *                 count:
 *                   type: integer
 *                 limit:
 *                   type: integer
 *                 skip:
 *                   type: integer
 *                 molecules:
 *                   type: array
 *                   items:
 *                     type: object
 *       500:
 *         description: Server error
 */
app.get('/api/mol-price', ensureMongoConnected, async (req, res) => {
  try {
    const { search } = req.query;
    const limit = boundedInt(req.query.limit, 10, 1, 100);
    const skip = boundedInt(req.query.skip, 0, 0, 10_000_000);
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    let filter = {};
    if (search) {
      const safe = escapeRegExp(String(search));
      filter = {
        $or: [
          { ASINEX_ID: { $regex: safe, $options: 'i' } },
          { IUPAC_NAME: { $regex: safe, $options: 'i' } },
          { SMILES_STRING: { $regex: safe, $options: 'i' } },
           { INCHI: { $regex: safe, $options: 'i' } },
           { INCHIKEY: { $regex: safe, $options: 'i' } },
          { BRUTTO_FORMULA: { $regex: safe, $options: 'i' } }
        ]
      };
    }
    
    const totalCount = await molPriceCollection.countDocuments(filter);
    const molecules = await molPriceCollection
      .find(filter)
      .limit(limit)
      .skip(skip)
      .toArray();
    
    res.json({
      total: totalCount,
      count: molecules.length,
      limit,
      skip,
      molecules
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/mol-price/count:
 *   get:
 *     summary: Get total count of molecules
 *     tags: [Mol Price]
 *     responses:
 *       200:
 *         description: Total molecule count
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 count:
 *                   type: integer
 *       500:
 *         description: Server error
 */
app.get('/api/mol-price/count', ensureMongoConnected, async (_req, res) => {
  try {
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    const count = await molPriceCollection.countDocuments();
    res.json({ count });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/mol-price/search:
 *   get:
 *     summary: Advanced search for molecules
 *     tags: [Mol Price]
 *     parameters:
 *       - in: query
 *         name: query
 *         schema:
 *           type: string
 *         description: Search across ASINEX_ID, IUPAC_NAME, SMILES_STRING, BRUTTO_FORMULA
 *       - in: query
 *         name: smiles
 *         schema:
 *           type: string
 *         description: Search within SMILES strings only
 *       - in: query
 *         name: formula
 *         schema:
 *           type: string
 *         description: Search within molecular formulas only
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 10
 *         description: Maximum number of results
 *       - in: query
 *         name: skip
 *         schema:
 *           type: integer
 *           default: 0
 *         description: Number of results to skip
 *     responses:
 *       200:
 *         description: Search results
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 query:
 *                   type: object
 *                 total:
 *                   type: integer
 *                 count:
 *                   type: integer
 *                 molecules:
 *                   type: array
 *                   items:
 *                     type: object
 *       500:
 *         description: Server error
 */
app.get('/api/mol-price/search', ensureMongoConnected, async (req, res) => {
  try {
    // A repeated or bracketed parameter arrives as an object, not text.
    const [query, smiles, formula] = ['query', 'smiles', 'formula']
      .map((name) => (typeof req.query[name] === 'string' ? req.query[name] : undefined));
    const limit = boundedInt(req.query.limit, 10, 1, 100);
    const skip = boundedInt(req.query.skip, 0, 0, 10_000_000);
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    let filter = {};
    if (query) {
      const safe = escapeRegExp(String(query));
      filter = {
        $or: [
          { ASINEX_ID: { $regex: safe, $options: 'i' } },
          { IUPAC_NAME: { $regex: safe, $options: 'i' } },
          { INCHI: { $regex: safe, $options: 'i' } },
          { INCHIKEY: { $regex: safe, $options: 'i' } },
          { SMILES_STRING: { $regex: safe, $options: 'i' } },
          { ASINEX_ID: query },
          { IUPAC_NAME:  query },
          { INCHI:   query  },
          { INCHIKEY:  query },
          { SMILES_STRING:  query },
         // { BRUTTO_FORMULA: { $regex: query, $options: 'i' } }
        ]
      };
    }
    if (smiles) {
      filter.SMILES_STRING = smiles; // value only, not an object
    }
    if (formula) {
      filter.BRUTTO_FORMULA = { $regex: escapeRegExp(String(formula)), $options: 'i' };
    }
    
    const totalCount = await molPriceCollection.countDocuments(filter);
    const molecules = await molPriceCollection
      .find(filter)
      .limit(limit)
      .skip(skip)
      .toArray();
    
    res.json({
      query: { query, smiles, formula },
      total: totalCount,
      count: molecules.length,
      molecules
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/mol-price/{id}:
 *   get:
 *     summary: Get specific molecule by ASINEX_ID
 *     tags: [Mol Price]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: ASINEX_ID of the molecule (URL encode spaces as %20)
 *     responses:
 *       200:
 *         description: Molecule details
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 _id:
 *                   type: string
 *                 ASINEX_ID:
 *                   type: string
 *                 IUPAC_NAME:
 *                   type: string
 *                 SMILES_STRING:
 *                   type: string
 *                 BRUTTO_FORMULA:
 *                   type: string
 *                 MW_STRUCTURE:
 *                   type: number
 *                 AVAILABLE_MG:
 *                   type: integer
 *                 PRICE_1MG:
 *                   type: number
 *                 PRICE_2MG:
 *                   type: number
 *                 PRICE_5MG:
 *                   type: number
 *                 PRICE_10MG:
 *                   type: number
 *       404:
 *         description: Molecule not found
 *       500:
 *         description: Server error
 */
app.get('/api/mol-price/:id', ensureMongoConnected, async (req, res) => {
  try {
    const { id } = req.params;
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    const molecule = await molPriceCollection.findOne({ 
      ASINEX_ID: decodeURIComponent(id) 
    });
    
    if (!molecule) {
      return res.status(404).json({ error: 'Molecule not found' });
    }
    
    res.json(molecule);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/mol-price-stats:
 *   get:
 *     summary: Get collection statistics
 *     tags: [Mol Price]
 *     responses:
 *       200:
 *         description: Statistical information about the molecule collection
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalMolecules:
 *                   type: integer
 *                   description: Total number of molecules
 *                 avgPrice1mg:
 *                   type: number
 *                   description: Average price for 1mg
 *                 maxPrice1mg:
 *                   type: number
 *                   description: Maximum price for 1mg
 *                 minPrice1mg:
 *                   type: number
 *                   description: Minimum price for 1mg
 *                 avgMolecularWeight:
 *                   type: number
 *                   description: Average molecular weight
 *                 maxMolecularWeight:
 *                   type: number
 *                   description: Maximum molecular weight
 *                 minMolecularWeight:
 *                   type: number
 *                   description: Minimum molecular weight
 *                 totalAvailableMg:
 *                   type: number
 *                   description: Total available stock in milligrams
 *       500:
 *         description: Server error
 */
app.get('/api/mol-price-stats', ensureMongoConnected, async (_req, res) => {
  try {
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    const stats = await molPriceCollection.aggregate([
      {
        $group: {
          _id: null,
          totalMolecules: { $sum: 1 },
          avgPrice1mg: { $avg: '$PRICE_1MG' },
          maxPrice1mg: { $max: '$PRICE_1MG' },
          minPrice1mg: { $min: '$PRICE_1MG' },
          avgMolecularWeight: { $avg: '$MW_STRUCTURE' },
          maxMolecularWeight: { $max: '$MW_STRUCTURE' },
          minMolecularWeight: { $min: '$MW_STRUCTURE' },
          totalAvailableMg: { $sum: '$AVAILABLE_MG' }
        }
      }
    ]).toArray();
    
    res.json(stats[0] || {});
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Map an upstream proxy response status for relaying to the client. These routes
// already ran authenticateToken, so a 401 from the upstream means the SERVER's
// credentials to that service failed — surface it as 502 (Bad Gateway) rather
// than forwarding 401, which would trip the client's auth interceptor and log
// the authenticated user out for an upstream problem.
function relayUpstreamStatus(status) {
  return status === 401 ? 502 : status;
}

// Password-reset and verification links are signed with the same secret and sit in browser
// history and mail logs, so they must never work as a session.
function verifySessionToken(token) {
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return decoded.reset || isVerificationToken(decoded) ? null : decoded;
  } catch {
    return null;
  }
}

// Usernames can be reused after an account is removed. A session belongs to the
// account it was issued for, not to whoever holds the name now.
function sessionMatchesAccount(session, account) {
  return !session.userId || String(session.userId) === String(account._id);
}

const SESSION_REVOKED_MESSAGE = 'Your password was changed. Please sign in again.';

// Every session is issued here, so each one carries the password tag (`pwv`) that
// sessionPasswordIsCurrent checks. Pass the account exactly as it was read when the
// password was verified: a re-read could bless a sign-in that raced a password change.
function signSessionToken(account, extraClaims = {}) {
  return jwt.sign({
    username: account.username,
    email: account.email,
    userId: account._id.toString(),
    companyId: account.companyId || null,
    companyName: account.companyName || null,
    role: account.role || 'member',
    pwv: passwordVersionTag(account.password),
    ...extraClaims
  }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });
  const user = verifySessionToken(token);
  // 401 (not 403): the token is missing/expired/invalid, so the client should
  // re-authenticate. Authorization failures (wrong role, disabled account, no
  // tokens left) deliberately stay 403 — the client must NOT log out on those.
  if (!user) return res.status(401).json({ error: 'Invalid token' });
  req.user = user;
  next();
}

app.post('/api/shop', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);



// Docking takes minutes. A double click, or a reload and a second try, used to
// charge and dock the same pair twice. Identical requests from one company now
// run one at a time, so the later one finds the saved result and stays free.
const runningDocks = new Map();
function oneDockAtATime(handler) {
  return async (req, res) => {
    const { pdbid, smiles } = req.method === 'GET' ? req.query : (req.body || {});
    if ([pdbid, smiles].some((value) => typeof value !== 'string' || !value)) {
      return res.status(400).json({ error: 'pdbid and smiles are required' });
    }
    if (/[,;\r\n]|%(?:2c|3b|0a|0d)/i.test(smiles)) {
      return res.status(400).json({ error: 'Docking accepts one molecule at a time.' });
    }
    const key = JSON.stringify([req.user.companyId || null, req.user.companyId ? null : req.user.username, pdbid, smiles]);
    const previous = runningDocks.get(key) || Promise.resolve();
    let release;
    const mine = previous.then(() => new Promise((resolve) => { release = resolve; }));
    runningDocks.set(key, mine);
    await previous;
    try {
      await handler(req, res);
    } finally {
      release();
      if (runningDocks.get(key) === mine) runningDocks.delete(key);
    }
  };
}

// Count a run before it starts, in one conditional write. Counting afterwards let
// every request already in progress past the company's monthly cap.
async function reserveCompanyRun(req) {
  const company = await getCompanyRecord(req.user.companyId); // rolls the month over
  if (!company) return true;
  const { monthKey } = company.monthlyUsage;
  const cap = company.usagePolicy.monthlySimulationCap;
  const now = new Date();
  const reserved = await companiesCollection.updateOne(
    {
      _id: company._id,
      'monthlyUsage.monthKey': monthKey,
      ...(cap !== null && { 'monthlyUsage.simulationsRun': { $not: { $gte: cap } } })
    },
    {
      $inc: { 'monthlyUsage.simulationsRun': 1 },
      $set: { 'monthlyUsage.updatedAt': now, updatedAt: now }
    }
  );
  if (!reserved.matchedCount) return false;
  req.reservedCompanyRun = { _id: company._id, 'monthlyUsage.monthKey': monthKey };
  return true;
}

// Give the run back when nothing was docked. Never throws, like the credit refund.
async function releaseCompanyRun(req) {
  const reserved = req.reservedCompanyRun;
  if (!reserved) return;
  req.reservedCompanyRun = null;
  await companiesCollection.updateOne(reserved, { $inc: { 'monthlyUsage.simulationsRun': -1 } })
    .catch((error) => console.error('[simulation] monthly usage release failed:', error.message));
}

app.get('/api/simulation', ensureMongoConnected, authenticateToken, requireActiveUser, oneDockAtATime(async (req, res) => {
  const { pdbid, smiles } = req.query;
  let dockingSucceeded = false;
  try {
    const simulationLogs = client.db().collection('simulation_logs');
    const tenantFilter = buildTenantFilter(req.user);
    const company = req.company || null;

    if (req.user.companyId && !company) {
      return res.status(403).json({ error: 'Company not found' });
    }
    if (company && company.active === false) {
      return res.status(403).json({ error: 'Company is disabled' });
    }

    // Look for a saved result before the monthly cap: reopening one runs nothing, and
    // an identical request that waited for this pair must get the result, not a refusal.
    const existing = await simulationLogs.findOne({
      ...tenantFilter,
      pdbid,
      smiles
    });
    if (existing) {
      await recordAuditEvent(req, 'simulation.cache_hit', {
        targetType: 'simulation',
        targetId: existing.simulationKey,
        pdbid,
        smiles,
        mode: 'GET'
      });
      return res.json({ ...existing.result, simulationKey: existing.simulationKey });
    }
    const usagePolicy = company ? normalizeUsagePolicy(company.usagePolicy || {}) : { ...DEFAULT_USAGE_POLICY };
    const monthlyUsage = company ? normalizeMonthlyUsage(company.monthlyUsage || {}) : null;
    if (
      company &&
      usagePolicy.monthlySimulationCap !== null &&
      monthlyUsage.simulationsRun >= usagePolicy.monthlySimulationCap
    ) {
      return res.status(403).json({
        error: 'Monthly simulation cap reached for your company',
        usage: monthlyUsage.simulationsRun,
        monthlySimulationCap: usagePolicy.monthlySimulationCap
      });
    }

    // Charge the credit. Kept inline rather than moved to consumeSimulationToken because a
    // cache hit above returns before this point and must stay free. Conditional update, not
    // findOne-then-update: two concurrent requests on a single remaining token would both
    // pass a separate read and drive the balance negative.
    const { dockingApiUrl } = await getRequestLigandServiceConfig(req);
    if (req.user.companyId && !await reserveCompanyRun(req)) {
      return res.status(403).json({ error: 'Monthly simulation cap reached for your company' });
    }
    const charged = await chargeSimulationToken(req, res, 'simulation', { refundOnDisconnect: false });
    if (!charged.ok) {
      await releaseCompanyRun(req);
      return res.status(403).json({ error: charged.error });
    }
    // Generate a 12-character random key
    const simulationKey = Array.from({length: 12}, () =>
      Math.random().toString(36).charAt(2)
    ).join('');
    // Call external API
    const url = `${dockingApiUrl}/${encodeURIComponent(pdbid)}&${encodeURIComponent(smiles)}`;
    const response = await fetchWithTimeout(url, { redirect: 'error', timeoutMs: EXTERNAL_HTTP_TIMEOUT_LONG_MS,
      method: 'GET',
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'Content-Type': 'application/json'
      }
    });
    // The status was previously ignored, so an error body from the docking service
    // was stored as a result and served from cache forever after.
    await checkDockingResponse(response);
    const data = completedDockingResult(await response.json());
    dockingSucceeded = true;
    // Record invocation in MongoDB, including the result and simulationKey.
    // Dual-write nested user.username so legacy Control Panel filters still match.
    await simulationLogs.insertOne({
      ...buildSimulationLogOwnership(req.user),
      pdbid,
      smiles,
      result: data,
      simulationKey,
      timestamp: new Date()
    });
    markWorkDelivered(req);

    // Bookkeeping only. The result is already persisted and the user has paid for
    // work that was done, so a failure here must not fail the request — that would
    // refund a dock that succeeded and is now a free cache hit forever after.
    try {
      await recordAuditEvent(req, 'simulation.run', {
        targetType: 'simulation',
        targetId: simulationKey,
        pdbid,
        smiles,
        mode: 'GET'
      });
    } catch (bookkeepingError) {
      console.error(`[simulation] GET ${simulationKey} bookkeeping failed:`, bookkeepingError.message);
    }

    res.json({ ...data, simulationKey });
  } catch (error) {
    // Nothing was returned to the user, so the credit goes back either way. The
    // status distinguishes cause: reporting a Mongo failure as a docking outage
    // would send launch-day debugging at the wrong machine.
    const refunded = await refundSimulationToken(req, `simulation GET: ${error.message}`);
    await releaseCompanyRun(req);
    await recordAuditEvent(req, 'simulation.run', {
      targetType: 'simulation',
      targetId: `${pdbid || ''}:${smiles || ''}`,
      mode: 'GET',
      error: error.message
    }, 'error');
    if (dockingSucceeded) {
      return res.status(500).json({ error: 'Failed to record the simulation result' });
    }
    const failure = dockingFailureResponse(error, refunded);
    res.status(failure.status).json(failure.body);
  }
}));

/**
 * @swagger
 * /api/simulation:
 *   post:
 *     summary: Run simulation with POST method (requires JWT)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: includeResult
 *         schema:
 *           type: boolean
 *           default: true
 *         description: Set to false to receive only the simulationKey
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               pdbid:
 *                 type: string
 *                 description: Protein Data Bank ID
 *               smiles:
 *                 type: string
 *                 description: SMILES string for the molecule
 *             required:
 *               - pdbid
 *               - smiles
 *     responses:
 *       200:
 *         description: Simulation result
 *       400:
 *         description: Missing required parameters
 *       403:
 *         description: No simulation tokens left
 *       500:
 *         description: Server error
 */
app.post('/api/simulation', ensureMongoConnected, authenticateToken, requireActiveUser, oneDockAtATime(async (req, res) => {
  const { pdbid, smiles } = req.body;
  // The dashboard only needs the key and loads structures from the artifact routes.
  const keyOnly = req.query.includeResult === 'false';
  let dockingSucceeded = false;
  try {
    const simulationLogs = client.db().collection('simulation_logs');
    const tenantFilter = buildTenantFilter(req.user);
    const company = req.company || null;

    if (req.user.companyId && !company) {
      return res.status(403).json({ error: 'Company not found' });
    }
    if (company && company.active === false) {
      return res.status(403).json({ error: 'Company is disabled' });
    }

    // Look for a saved result before the monthly cap: reopening one runs nothing, and
    // an identical request that waited for this pair must get the result, not a refusal.
    const existing = await simulationLogs.findOne({
      ...tenantFilter,
      pdbid,
      smiles
    }, { projection: keyOnly ? { simulationKey: 1 } : { simulationKey: 1, result: 1 } });
    if (existing) {
      await recordAuditEvent(req, 'simulation.cache_hit', {
        targetType: 'simulation',
        targetId: existing.simulationKey,
        pdbid,
        smiles,
        mode: 'POST'
      });
      return res.json({ ...(keyOnly ? {} : existing.result), simulationKey: existing.simulationKey });
    }
    const usagePolicy = company ? normalizeUsagePolicy(company.usagePolicy || {}) : { ...DEFAULT_USAGE_POLICY };
    const monthlyUsage = company ? normalizeMonthlyUsage(company.monthlyUsage || {}) : null;
    if (
      company &&
      usagePolicy.monthlySimulationCap !== null &&
      monthlyUsage.simulationsRun >= usagePolicy.monthlySimulationCap
    ) {
      return res.status(403).json({
        error: 'Monthly simulation cap reached for your company',
        usage: monthlyUsage.simulationsRun,
        monthlySimulationCap: usagePolicy.monthlySimulationCap
      });
    }

    // Charge the credit — see the GET handler for why this stays inline and is a
    // conditional update rather than a separate read.
    const { dockingApiUrl } = await getRequestLigandServiceConfig(req);
    if (req.user.companyId && !await reserveCompanyRun(req)) {
      return res.status(403).json({ error: 'Monthly simulation cap reached for your company' });
    }
    const charged = await chargeSimulationToken(req, res, 'simulation', { refundOnDisconnect: false });
    if (!charged.ok) {
      await releaseCompanyRun(req);
      return res.status(403).json({ error: charged.error });
    }
    // Generate a 12-character random key
    const simulationKey = Array.from({length: 12}, () =>
      Math.random().toString(36).charAt(2)
    ).join('');
    // Call external API with POST method
    const response = await fetchWithTimeout(dockingApiUrl, { redirect: 'error', timeoutMs: EXTERNAL_HTTP_TIMEOUT_LONG_MS,
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        pdbID: pdbid,
        smiles: smiles === decodeURIComponent(smiles) ? encodeURIComponent(smiles) : smiles
      })
    });
    // See the GET handler: an ignored status cached error bodies as results.
    await checkDockingResponse(response);
    const data = completedDockingResult(await response.json());
    dockingSucceeded = true;
    // Dual-write nested user.username so legacy Control Panel filters still match.
    await simulationLogs.insertOne({
      ...buildSimulationLogOwnership(req.user),
      pdbid,
      smiles,
      result: data,
      simulationKey,
      timestamp: new Date(),
      method: 'POST'
    });
    markWorkDelivered(req);

    // Bookkeeping only — see the GET handler. A failure here must not fail a
    // request whose result is already persisted.
    try {
      await recordAuditEvent(req, 'simulation.run', {
        targetType: 'simulation',
        targetId: simulationKey,
        pdbid,
        smiles,
        mode: 'POST'
      });
    } catch (bookkeepingError) {
      console.error(`[simulation] POST ${simulationKey} bookkeeping failed:`, bookkeepingError.message);
    }

    res.json({ ...(keyOnly ? {} : data), simulationKey });
  } catch (error) {
    // Nothing returned to the user, so the credit goes back either way; the status
    // distinguishes a docking outage from a failure to record a successful dock.
    const refunded = await refundSimulationToken(req, `simulation POST: ${error.message}`);
    await releaseCompanyRun(req);
    await recordAuditEvent(req, 'simulation.run', {
      targetType: 'simulation',
      targetId: `${pdbid || ''}:${smiles || ''}`,
      mode: 'POST',
      error: error.message
    }, 'error');
    if (dockingSucceeded) {
      return res.status(500).json({ error: 'Failed to record the simulation result' });
    }
    const failure = dockingFailureResponse(error, refunded);
    res.status(failure.status).json(failure.body);
  }
}));

app.get('/api/simulation-logs', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const simulationLogs = client.db().collection('simulation_logs');
    const tenantFilter = buildTenantFilter(req.user);
    const logs = await simulationLogs
      .find(tenantFilter, { projection: { result: 0 } })
      .sort({ timestamp: -1 })
      .limit(SIMULATION_LOG_PAGE_LIMIT)
      .toArray();
    res.json(logs);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/sanitizedpdb/:simulationKey', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  const { simulationKey } = req.params;
  try {
    const simulationLogs = client.db().collection('simulation_logs');
    const tenantFilter = buildTenantFilter(req.user);
    // Find simulation by simulationKey
    const existing = await simulationLogs.findOne(
      { simulationKey, ...tenantFilter },
      { projection: { simulationKey: 1, 'result.pdb': 1 } }
    );
    if (existing && existing.result && existing.result.pdb) {
      // Replace \n with CRLF
      const pdbCRLF = existing.result.pdb.replace(/\n/g, '\r\n');
      res.setHeader('Content-Disposition', `attachment; filename="${existing.simulationKey || 'simulation'}.pdb"`);
      res.setHeader('Content-Type', 'chemical/x-pdb');
      return res.send(pdbCRLF);
    }
    res.status(404).json({ error: 'Simulation result not found' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


/**
 * @swagger
 * /api/sanitizedsdf/{simulationKey}:
 *   get:
 *     summary: Download sanitized SDF file for a simulation
 *     tags: [Simulations]
 *     parameters:
 *       - in: path
 *         name: simulationKey
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Sanitized SDF file
 *         content:
 *           chemical/x-sdf:
 *             schema:
 *               type: string
 *               format: binary
 *       404:
 *         description: Simulation result not found
 *       500:
 *         description: Server error
 */
app.get('/api/sanitizedsdf/:simulationKey', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  const { simulationKey } = req.params;
  try {
    const simulationLogs = client.db().collection('simulation_logs');
    const tenantFilter = buildTenantFilter(req.user);
    // Find simulation by simulationKey
    const existing = await simulationLogs.findOne(
      { simulationKey, ...tenantFilter },
      { projection: { simulationKey: 1, 'result.sdf': 1 } }
    );
    if (existing && existing.result && existing.result.sdf) {
      // Replace \n with CRLF
      const sdfCRLF = existing.result.sdf.replace(/\n/g, '\r\n');
      res.setHeader('Content-Disposition', `attachment; filename="${existing.simulationKey || 'simulation'}.sdf"`);
      res.setHeader('Content-Type', 'chemical/x-sdf');
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.send(sdfCRLF);
    }
    res.status(404).json({ error: 'Simulation result not found' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


/**
 * @swagger
 * /api/sanitizedminimalsdf/{simulationKey}:
 *   get:
 *     summary: Download sanitized minimal SDF file (unique SMILES, minimal score)
 *     tags: [Simulations]
 *     parameters:
 *       - in: path
 *         name: simulationKey
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Sanitized minimal SDF file
 *         content:
 *           chemical/x-sdf:
 *             schema:
 *               type: string
 *               format: binary
 *       404:
 *         description: Simulation result not found
 *       500:
 *         description: Server error
 */
app.get('/api/sanitizedminimalsdf/:simulationKey', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
 const { simulationKey } = req.params;
  try {
    const simulationLogs = client.db().collection('simulation_logs');
    const tenantFilter = buildTenantFilter(req.user);
    // Find simulation by simulationKey
    const existing = await simulationLogs.findOne(
      { simulationKey, ...tenantFilter },
      { projection: { simulationKey: 1, 'result.sdf': 1 } }
    );
    if (existing && existing.result && existing.result.sdf) {
      const reducedSDF = reduceToMinimalSdf(existing.result.sdf);
      // Replace \n with CRLF
      const sdfCRLF = reducedSDF.replace(/\n/g, '\r\n');
      res.setHeader('Content-Disposition', `attachment; filename="${existing.simulationKey || 'simulation'}.sdf"`);
      res.setHeader('Content-Type', 'chemical/x-sdf');
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.send(sdfCRLF);
    }
    res.status(404).json({ error: 'Simulation result not found' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/sanitizedspecificsdf/{simulationKey}/{smiles}:
 *   get:
 *     summary: Download SDF block for a specific SMILES from a simulation
 *     tags: [Simulations]
 *     parameters:
 *       - in: path
 *         name: simulationKey
 *         required: true
 *         schema:
 *           type: string
 *         description: Simulation key
 *       - in: path
 *         name: smiles
 *         required: true
 *         schema:
 *           type: string
 *         description: SMILES string to filter for
 *     responses:
 *       200:
 *         description: SDF block for the requested SMILES
 *         content:
 *           chemical/x-sdf:
 *             schema:
 *               type: string
 *               format: binary
 *       404:
 *         description: Simulation result or SMILES not found
 *       500:
 *         description: Server error
 */
app.get('/api/sanitizedspecificsdf/:simulationKey/:smiles', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
 const { simulationKey, smiles } = req.params;
  try {
    const simulationLogs = client.db().collection('simulation_logs');
    const tenantFilter = buildTenantFilter(req.user);
    // Find simulation by simulationKey
    const existing = await simulationLogs.findOne(
      { simulationKey, ...tenantFilter },
      { projection: { simulationKey: 1, 'result.sdf': 1 } }
    );
    if (existing && existing.result && existing.result.sdf) {
      const foundBlock = extractSpecificSdfBlock(existing.result.sdf, smiles);
      if (foundBlock) {
        // Replace \n with CRLF
        const sdfCRLF = foundBlock.replace(/\n/g, '\r\n') + '\r\n$$$$\r\n';
        res.setHeader('Content-Disposition', `attachment; filename="${existing.simulationKey || 'simulation'}_${smiles}.sdf"`);
        res.setHeader('Content-Type', 'chemical/x-sdf');
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.send(sdfCRLF);
      } else {
        return res.status(404).json({ error: 'SMILES not found in SDF' });
      }
    }
    res.status(404).json({ error: 'Simulation result not found' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});



// Add this to your Express server setup
app.post('/api/validate-token', ensureMongoConnected, asyncRoute(async (req, res) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.json({ valid: false, error: 'No token provided' });
  const decoded = verifySessionToken(token);
  if (!decoded?.username) return res.json({ valid: false, error: 'Invalid token' });
  const userQuery = decoded.companyId
    ? { username: decoded.username, companyId: decoded.companyId }
    : { username: decoded.username };
  const user = await usersCollection.findOne(userQuery, { projection: { creditedCheckoutKeys: 0, lastStripeSessionId: 0, orderAddresses: 0 } });
  if (!user || !sessionMatchesAccount(decoded, user)) return res.json({ valid: false, error: 'User not found' });
  if (!sessionPasswordIsCurrent(decoded, user)) return res.json({ valid: false, error: SESSION_REVOKED_MESSAGE });
  delete user.password; // the response below spreads this record
  if (user.active === false) return res.json({ valid: false, error: 'User account is disabled' });
  if (decoded.companyId && user.companyId && decoded.companyId !== user.companyId) {
    return res.json({ valid: false, error: 'Tenant mismatch' });
  }
  if (user.companyId) {
    const company = await getCompanyRecord(user.companyId);
    if (!company) return res.json({ valid: false, error: 'Company not found' });
    if (company.active === false) return res.json({ valid: false, error: 'Company is disabled' });
  }
  res.json({
    valid: true,
    user: {
      ...user,
      role: user.role || 'member',
      companyId: user.companyId || null,
      companyName: user.companyName || null,
      active: user.active !== false
    }
  });
}));

app.get('/api/company/branding', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const company = await getCompanyRecord(req.user.companyId, { includeBlobs: true });
    if (!company) {
      return res.status(404).json({ error: 'Company not found' });
    }
    res.json({ branding: serializeCompanyBranding(company) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/company/branding/extract', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const company = await getCompanyRecord(req.user.companyId);
    if (!company) {
      return res.status(404).json({ error: 'Company not found' });
    }
    if (company.active === false) {
      return res.status(403).json({ error: 'Company is disabled' });
    }

    try {
      const normalizedLogo = await parseAndNormalizeLogoUpload(req.body?.logoUpload);
      const palette = await extractBrandPalette(normalizedLogo.data);
      return res.json({ palette });
    } catch (validationError) {
      return res.status(400).json({ error: validationError.message });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.patch('/api/company/branding', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    // Full record: a palette-only save copies the stored logo back below.
    const company = await getCompanyRecord(req.user.companyId, { includeBlobs: true });
    if (!company) {
      return res.status(404).json({ error: 'Company not found' });
    }
    if (company.active === false) {
      return res.status(403).json({ error: 'Company is disabled' });
    }

    const paletteFields = ['primary', 'accent', 'light', 'dark'];
    if (
      !req.body?.palette
      || paletteFields.some((field) => !Object.hasOwn(req.body.palette, field))
    ) {
      return res.status(400).json({ error: 'A complete primary, accent, light, and dark palette is required' });
    }

    let palette;
    let normalizedLogo = null;
    try {
      palette = normalizeBrandPalette(req.body.palette);
      if (Object.hasOwn(req.body, 'logoUpload')) {
        normalizedLogo = await parseAndNormalizeLogoUpload(req.body.logoUpload);
      }
    } catch (validationError) {
      return res.status(400).json({ error: validationError.message });
    }

    const updatedAt = new Date();
    const branding = { palette, updatedAt };
    const logo = normalizedLogo || company.branding?.logo || null;
    if (logo) {
      branding.logo = logo;
    }

    await companiesCollection.updateOne(
      { companyId: req.user.companyId },
      { $set: { branding, updatedAt } }
    );

    await recordAuditEvent(req, 'company.branding.update', {
      targetType: 'company',
      targetId: req.user.companyId,
      updatedFields: normalizedLogo ? ['palette', 'logo'] : ['palette'],
      logoFileName: normalizedLogo?.fileName || null,
      logoSizeBytes: normalizedLogo?.sizeBytes || null
    });

    res.json({
      message: 'Branding saved',
      branding: serializeCompanyBranding({ branding })
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/company/usage', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    if (!req.user.companyId) {
      return res.status(400).json({ error: 'Company context is required' });
    }

    const company = await getCompanyRecord(req.user.companyId);
    if (!company) {
      return res.status(404).json({ error: 'Company not found' });
    }

    const members = await usersCollection.find(
      { companyId: req.user.companyId },
      {
        projection: {
          username: 1,
          email: 1,
          role: 1,
          active: 1,
          simulationTokens: 1,
          createdAt: 1
        }
      }
    ).sort({ createdAt: 1 }).toArray();

    const usagePolicy = normalizeUsagePolicy(company.usagePolicy || {});
    const monthlyUsage = normalizeMonthlyUsage(company.monthlyUsage || {});
    const activeMembers = members.filter((member) => member.active !== false);
    const totalTokensRemaining = activeMembers.reduce(
      (sum, member) => sum + (Number.isFinite(member.simulationTokens) ? member.simulationTokens : 0),
      0
    );

    const monthlySimulationCap = usagePolicy.monthlySimulationCap;
    const monthlyUsagePercent = monthlySimulationCap
      ? Math.min(100, Math.round((monthlyUsage.simulationsRun / monthlySimulationCap) * 100))
      : null;

    res.json({
      company: {
        id: company.companyId,
        name: company.name,
        active: company.active !== false,
        ligandServiceConfig: normalizeLigandServiceConfig(company.ligandServiceConfig || {}),
        ligandUpload: company.ligandUpload
          ? {
              fileName: company.ligandUpload.fileName,
              contentType: company.ligandUpload.contentType,
              sizeBytes: company.ligandUpload.sizeBytes,
              uploadedAt: company.ligandUpload.uploadedAt
            }
          : null
      },
      usagePolicy,
      usage: {
        monthKey: monthlyUsage.monthKey,
        simulationsRun: monthlyUsage.simulationsRun,
        monthlySimulationCap,
        monthlyUsagePercent,
        monthlyRemaining: monthlySimulationCap !== null
          ? Math.max(0, monthlySimulationCap - monthlyUsage.simulationsRun)
          : null,
        activeMembers: activeMembers.length,
        totalMembers: members.length,
        disabledMembers: members.filter((member) => member.active === false).length,
        totalTokensRemaining
      },
      members
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.patch('/api/company/usage-policy', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const company = await getCompanyRecord(req.user.companyId);
    if (!company) {
      return res.status(404).json({ error: 'Company not found' });
    }

    const currentPolicy = normalizeUsagePolicy(company.usagePolicy || {});
    const updates = {};

    if (Object.hasOwn(req.body, 'monthlySimulationCap')) {
      const capRaw = req.body.monthlySimulationCap;
      if (capRaw === null || capRaw === '' || capRaw === undefined) {
        updates.monthlySimulationCap = null;
      } else {
        // A cap that rounds down to 0 would be stored as "no cap".
        const cap = wholeNumberOrNull(capRaw);
        if (!cap) return res.status(400).json({ error: 'The monthly simulation cap must be a positive whole number, or empty for no cap' });
        updates.monthlySimulationCap = cap;
      }
    }

    if (Object.hasOwn(req.body, 'defaultSimulationTokensPerUser')) {
      const defaultTokens = wholeNumberOrNull(req.body.defaultSimulationTokensPerUser);
      if (defaultTokens === null) {
        return res.status(400).json({ error: 'Default user tokens must be 0 or a positive whole number' });
      }
      updates.defaultSimulationTokensPerUser = defaultTokens;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No usage policy fields provided' });
    }

    const nextPolicy = {
      ...currentPolicy,
      ...updates
    };

    await companiesCollection.updateOne(
      { companyId: req.user.companyId },
      { $set: { usagePolicy: nextPolicy, updatedAt: new Date() } }
    );

    if (req.body.applyDefaultTokensToAllMembers === true && updates.defaultSimulationTokensPerUser !== undefined) {
      await usersCollection.updateMany(
        { companyId: req.user.companyId, active: { $ne: false } },
        { $set: { simulationTokens: nextPolicy.defaultSimulationTokensPerUser } }
      );
    }

    await recordAuditEvent(req, 'company.usage_policy.update', {
      targetType: 'company',
      targetId: req.user.companyId,
      updates: nextPolicy,
      applyDefaultTokensToAllMembers: req.body.applyDefaultTokensToAllMembers === true
    });

    res.json({
      message: 'Usage policy updated',
      usagePolicy: nextPolicy
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.patch('/api/company/ligand-upload', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const company = await getCompanyRecord(req.user.companyId);
    if (!company) {
      return res.status(404).json({ error: 'Company not found' });
    }

    let normalizedLigandUpload;
    try {
      normalizedLigandUpload = parseLigandUpload(req.body?.ligandUpload, { required: true });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    await companiesCollection.updateOne(
      { companyId: req.user.companyId },
      { $set: { ligandUpload: normalizedLigandUpload, updatedAt: new Date() } }
    );

    await recordAuditEvent(req, 'company.ligand_upload.update', {
      targetType: 'company',
      targetId: req.user.companyId,
      fileName: normalizedLigandUpload.fileName,
      sizeBytes: normalizedLigandUpload.sizeBytes
    });

    res.json({
      message: 'Ligand file uploaded',
      ligandUpload: {
        fileName: normalizedLigandUpload.fileName,
        contentType: normalizedLigandUpload.contentType,
        sizeBytes: normalizedLigandUpload.sizeBytes,
        uploadedAt: normalizedLigandUpload.uploadedAt
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.patch('/api/company/ligand-service-config', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const company = await getCompanyRecord(req.user.companyId);
    if (!company) {
      return res.status(404).json({ error: 'Company not found' });
    }

    const currentConfig = normalizeLigandServiceConfig(company.ligandServiceConfig || {});
    const updates = {};
    try {
      for (const fieldName of ['catalogApiBase', 'stockApiUrl', 'dockingApiUrl', 'diffdockApiUrl']) {
        const value = validateRequiredStringField(req.body || {}, fieldName);
        if (value !== undefined) {
          await assertValidHttpUrl(value, fieldName);
          updates[fieldName] = value;
        }
      }
    } catch (validationError) {
      return res.status(400).json({ error: validationError.message });
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No ligand service config fields provided' });
    }

    const ligandServiceConfig = normalizeLigandServiceConfig({ ...currentConfig, ...updates });
    await companiesCollection.updateOne(
      { companyId: req.user.companyId },
      { $set: { ligandServiceConfig: persistedLigandServiceConfig(ligandServiceConfig, DEFAULT_LIGAND_SERVICE_CONFIG), updatedAt: new Date() } }
    );

    await recordAuditEvent(req, 'company.ligand_service_config.update', {
      targetType: 'company',
      targetId: req.user.companyId,
      updates: ligandServiceConfig
    });

    res.json({
      message: 'Ligand service config updated',
      ligandServiceConfig
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/company/members', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const members = await usersCollection.find(
      { companyId: req.user.companyId },
      { projection: { password: 0, creditedCheckoutKeys: 0, lastStripeSessionId: 0, orderAddresses: 0 } }
    ).sort({ createdAt: 1 }).toArray();
    res.json({ members });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/company/members', companyAdminWriteRateLimit, ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  if (!identityIndexesReady) return res.status(503).json({ error: 'Account creation is temporarily unavailable.' });
  try {
    const { role = 'member', password } = req.body || {};
    const usernameCheck = validateUsernameInput(req.body?.username);
    if (usernameCheck.error) {
      return res.status(400).json({ error: usernameCheck.error });
    }
    const emailCheck = validateEmailInput(req.body?.email);
    if (emailCheck.error) {
      return res.status(400).json({ error: emailCheck.error });
    }
    const { username, usernameLower } = usernameCheck;
    const { email, emailLower } = emailCheck;

    if (!['member', 'admin'].includes(role)) {
      return res.status(400).json({ error: 'role must be either member or admin' });
    }

    if (password !== undefined && password !== null && password !== '') {
      const passwordCheck = validatePasswordInput(password, PASSWORD_POLICY);
      if (passwordCheck.error) {
        return res.status(400).json({ error: passwordCheck.error });
      }
    }

    const existing = await usersCollection.findOne(
      buildIdentityConflictFilter({ username, email }),
      { projection: { _id: 1 } }
    );
    if (existing) {
      return res.status(409).json({ error: 'User with this username or email already exists' });
    }

    const company = await getCompanyRecord(req.user.companyId);
    if (!company) {
      return res.status(404).json({ error: 'Company not found' });
    }
    if (company.active === false) {
      return res.status(403).json({ error: 'Company is disabled' });
    }
    if (company.isolatedCustomer === true || company.allowMemberInvites === false) {
      return res.status(403).json({ error: 'Member invitations are not available for individual customer accounts' });
    }

    const hasCustomPassword = typeof password === 'string' && password.length > 0;
    const generatedPassword = hasCustomPassword ? password : generateTemporaryPassword();
    const passwordHash = await bcrypt.hash(generatedPassword, 10);
    const usagePolicy = normalizeUsagePolicy(company.usagePolicy || {});
    const createdAt = new Date();

    const newMember = {
      username,
      usernameLower,
      email,
      emailLower,
      password: passwordHash,
      verified: true,
      mustChangePassword: !hasCustomPassword,
      role,
      active: true,
      companyId: req.user.companyId,
      companyName: company.name,
      simulationTokens: usagePolicy.defaultSimulationTokensPerUser,
      createdAt,
      updatedAt: createdAt
    };

    try {
      await usersCollection.insertOne(newMember);
    } catch (insertError) {
      if (insertError?.code === 11000) {
        return res.status(409).json({ error: 'User with this username or email already exists' });
      }
      throw insertError;
    }

    await recordAuditEvent(req, 'company.member.create', {
      targetType: 'user',
      targetId: username,
      role,
      mustChangePassword: !hasCustomPassword
    });

    const inviteEmailQueued = Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS);
    if (inviteEmailQueued) {
      const signInUrl = `${getPublicAppUrl()}/auth/sign-in`;
      const passwordLine = hasCustomPassword
        ? 'Use the initial password shared by your company admin.'
        : `Temporary password: ${generatedPassword}`;
      const invitePalette = resolveCompanyEmailPalette(company);
      const inviteHtml = generateInviteEmailHTML({
        invitee: username,
        inviter: req.user.username,
        companyName: company.name,
        role,
        passwordLine,
        signInUrl,
        palette: invitePalette
      });
      void sendTitanEmail({
        name: username,
        subject: `${company.name} invited you to ${getPlatformName()}`,
        message: [
          `${req.user.username} invited you to join ${company.name} on ${getPlatformName()}.`,
          `Role: ${role}`,
          passwordLine,
          `Sign in: ${signInUrl}`
        ].join('\n\n'),
        recipientEmail: email,
        htmlContent: inviteHtml
      }).catch((inviteEmailError) => {
        console.warn('Failed to send member invite email:', inviteEmailError.message);
      });
    }

    res.status(201).json({
      message: 'Team member created successfully',
      member: {
        username: newMember.username,
        email: newMember.email,
        role: newMember.role,
        active: true,
        simulationTokens: newMember.simulationTokens,
        mustChangePassword: newMember.mustChangePassword,
        createdAt: newMember.createdAt
      },
      inviteEmailSent: false,
      inviteEmailQueued,
      temporaryPassword: !hasCustomPassword ? generatedPassword : undefined
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.patch('/api/company/members/:username', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const targetUsername = req.params.username;
    if (!targetUsername) {
      return res.status(400).json({ error: 'username path param is required' });
    }

    const targetMember = await usersCollection.findOne({
      username: targetUsername,
      companyId: req.user.companyId
    });
    if (!targetMember) {
      return res.status(404).json({ error: 'Member not found' });
    }

    const updates = {};

    if (Object.hasOwn(req.body, 'role')) {
      const nextRole = req.body.role;
      if (!['member', 'admin'].includes(nextRole)) {
        return res.status(400).json({ error: 'role must be member or admin' });
      }
      if (targetMember.role === 'owner') {
        return res.status(400).json({ error: 'Owner role cannot be changed' });
      }
      updates.role = nextRole;
    }

    if (Object.hasOwn(req.body, 'active')) {
      if (typeof req.body.active !== 'boolean') {
        return res.status(400).json({ error: 'active must be a boolean' });
      }
      if (targetMember.role === 'owner' && req.body.active === false) {
        return res.status(400).json({ error: 'Owner cannot be disabled' });
      }
      if (targetMember.username === req.user.username && req.body.active === false) {
        return res.status(400).json({ error: 'You cannot disable your own account' });
      }
      updates.active = req.body.active;
    }

    if (Object.hasOwn(req.body, 'simulationTokens')) {
      const tokens = wholeNumberOrNull(req.body.simulationTokens);
      if (tokens === null) {
        return res.status(400).json({ error: 'Tokens must be 0 or a positive whole number' });
      }
      updates.simulationTokens = tokens;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No supported update fields provided' });
    }

    await usersCollection.updateOne(
      { username: targetUsername, companyId: req.user.companyId },
      { $set: { ...updates, updatedAt: new Date() } }
    );

    await recordAuditEvent(req, 'company.member.update', {
      targetType: 'user',
      targetId: targetUsername,
      updates
    });

    res.json({ message: 'Member updated successfully', updates });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/company/members/:username', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const targetUsername = req.params.username;
    if (!targetUsername) {
      return res.status(400).json({ error: 'username path param is required' });
    }
    if (targetUsername === req.user.username) {
      return res.status(400).json({ error: 'You cannot remove your own account' });
    }

    const targetMember = await usersCollection.findOne({
      username: targetUsername,
      companyId: req.user.companyId
    });
    if (!targetMember) {
      return res.status(404).json({ error: 'Member not found' });
    }
    if (targetMember.role === 'owner') {
      return res.status(400).json({ error: 'Owner cannot be removed' });
    }

    await usersCollection.deleteOne({
      username: targetUsername,
      companyId: req.user.companyId
    });

    await recordAuditEvent(req, 'company.member.delete', {
      targetType: 'user',
      targetId: targetUsername
    });

    res.json({ message: 'Member removed successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/company/audit-logs', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    if (!req.user.companyId) {
      return res.status(400).json({ error: 'Company context is required' });
    }

    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 500) : 100;
    const filter = { companyId: req.user.companyId };
    // The table shows "company.usage_policy.update" as "Company Usage_policy
    // Update", so match any part of the name in either case, with a space, dot
    // or underscore between words. Never pass typed text to $regex unescaped.
    if (typeof req.query.action === 'string') {
      const words = req.query.action.slice(0, 100).split(/[\s._]+/).filter(Boolean)
        .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      if (words.length) filter.action = { $regex: words.join('[\\s._]+'), $options: 'i' };
    }
    if (typeof req.query.status === 'string' && req.query.status.trim()) filter.status = req.query.status.trim();

    const logs = await auditLogsCollection.find(filter)
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray();

    res.json({ logs });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Direct Asinex API Proxy Endpoints
// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.get('/api/exact/:smiles', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.get('/api/all/:id_:pageSize', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.get('/api/id/:id_number', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

app.post('/api/api4/bas', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.post('/api/api4/structure', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.post('/api/api4/substructure', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.post('/api/api4/similarity', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.post('/api/api4/mw', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// ── Stock purchasable pack offers (DISABLED) ────────────────────────────────
// Owner decision 2026-09-13: stock compounds are not purchasable and /api4/bas
// pricing is retired, so this route no longer resolves quotes. It stays
// registered as an explicit refusal (not a 404) so stale clients get a
// definitive "disabled" signal. Staging refuses earlier with DEMO_MODE_DISABLED.
// See docs/DATA-STOCK-COMPOUNDS.md § Purchasable offers (disabled).

/**
 * @swagger
 * /api/stock-offers:
 *   post:
 *     summary: Disabled — stock compound pricing was retired by owner decision
 *     tags: [Stock Search]
 *     responses:
 *       401:
 *         description: Missing or invalid session
 *       503:
 *         description: STOCK_OFFERS_DISABLED — stock compounds are not purchasable
 */
app.post('/api/stock-offers', ensureMongoConnected, authenticateToken, requireActiveUser, (_req, res) => {
  return res.status(503).json({
    error: 'Stock compounds are not purchasable right now.',
    code: 'STOCK_OFFERS_DISABLED',
  });
});

// ── Stock-compound similarity search (Simulation) ───────────────────────────
// Anna's stock export (630k+ compounds) is searched by STRUCTURE through a
// tonomitosql dataset (docs/DATA-STOCK-COMPOUNDS.md). These routes are the only
// way the browser reaches that internal service: same auth chain as the ASINEX
// proxies, server-side dataset resolution from STOCK_SEARCH_* env, ranked
// results paginated by offset/limit. When the dataset is not provisioned the
// routes answer 503 STOCK_SEARCH_UNAVAILABLE (a configuration state, not a dead
// session) so the Simulation page shows a clear unavailable message instead of
// silently falling back to the ASINEX corpus.

/**
 * @swagger
 * /api/stock-search/status:
 *   get:
 *     summary: Stock-compound search availability (dataset provisioned?)
 *     tags: [Stock Search]
 *     responses:
 *       200:
 *         description: >
 *           { available: true, dataset: { id, name, rowCount } } when the
 *           configured dataset resolves; { available: false, reason } when the
 *           backend is unreachable or no stock dataset is provisioned.
 */
app.get('/api/stock-search/status', ensureMongoConnected, authenticateToken, requireActiveUser, async (_req, res) => {
  try {
    const dataset = await stockSearchResolver.resolve();
    return res.json({
      available: true,
      dataset: {
        id: dataset.id,
        name: dataset.name,
        rowCount: dataset.rowCount ?? null,
      },
      // The engine computes RDKit fingerprints from SMILES for both library and
      // query; morgan (ECFP4) + tanimoto are the defaults we search with.
      fingerprintType: DEFAULT_STOCK_FINGERPRINT_TYPE,
      similarityMetric: DEFAULT_STOCK_SIMILARITY_METRIC,
      // Fingerprint/metric options the Simulation client may offer — all binary
      // RDKit bit vectors computed engine-side.
      capabilities: stockSearchCapabilities(),
    });
  } catch (error) {
    if (error instanceof StockSearchUnavailableError) {
      return res.json({ available: false, reason: error.message });
    }
    console.error('Stock search status error:', error);
    return res.json({ available: false, reason: 'Stock-compound search could not be checked right now.' });
  }
});

/**
 * @swagger
 * /api/stock-search/similarity:
 *   get:
 *     summary: Ranked similarity search over the stock-compound dataset
 *     tags: [Stock Search]
 *     parameters:
 *       - in: query
 *         name: smiles
 *         required: true
 *         schema:
 *           type: string
 *         description: Query SMILES string
 *       - in: query
 *         name: threshold
 *         schema:
 *           type: number
 *           default: 0.5
 *           description: >
 *             Minimum similarity (0.1-1.0). Bounds are shared by both metrics
 *             (both are 0..1 binary scores); the meaning of a given threshold
 *             differs by metric by design.
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           default: 0
 *           description: Result offset for pagination
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 50
 *           description: Page size (max 100)
 *       - in: query
 *         name: fingerprint_type
 *         schema:
 *           type: string
 *           enum: [morgan, maccs, feat_morgan, atom_pair, torsion, rdkit]
 *           default: morgan
 *         description: >
 *           RDKit fingerprint computed engine-side from SMILES for library and
 *           query. All options are binary bit vectors; there is no count-vector
 *           option.
 *       - in: query
 *         name: similarity_metric
 *         schema:
 *           type: string
 *           enum: [tanimoto, dice]
 *           default: tanimoto
 *         description: Binary similarity formula over the chosen fingerprint.
 *     responses:
 *       200:
 *         description: >
 *           Engine payload { found, count, results, query_smiles } plus
 *           method { fingerprint_type, similarity_metric, threshold } echoing
 *           the searched method — each result { molecule_id, canonical_smiles,
 *           similarity, metadata } with metadata { ID, MAIN_BAS, compound_id,
 *           CURRENT_TOT_AMOUNT_UM, CURRENT_TOT_NETTO_MG } from the import.
 *           Results are sorted per page by similarity desc, then molecule_id.
 *       400:
 *         description: Invalid smiles/threshold/offset/limit/fingerprint_type/similarity_metric (validation)
 *       503:
 *         description: Stock dataset not provisioned (STOCK_SEARCH_UNAVAILABLE)
 *       502:
 *         description: Upstream search service unreachable/failed
 */
app.get('/api/stock-search/similarity', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  let params;
  try {
    params = parseStockSearchQuery(req.query);
  } catch (error) {
    if (error instanceof StockSearchValidationError) {
      return res.status(400).json({ error: error.message });
    }
    throw error;
  }

  let dataset;
  try {
    dataset = await stockSearchResolver.resolve();
  } catch (error) {
    if (error instanceof StockSearchUnavailableError) {
      console.warn(`Stock search unavailable: ${error.message}`);
      return res.status(503).json({ error: error.message, code: error.code });
    }
    throw error;
  }

  const upstreamUrl = buildStockSimilarityUrl({
    baseUrl: STOCK_SEARCH_CONFIG.baseUrl,
    datasetId: dataset.id,
    smiles: params.smiles,
    threshold: params.threshold,
    offset: params.offset,
    limit: params.limit,
    fingerprintType: params.fingerprintType,
    similarityMetric: params.similarityMetric,
  });

  try {
    const started = Date.now();
    const response = await fetchWithTimeout(upstreamUrl, {
      headers: { Accept: 'application/json' },
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }

    if (!response.ok) {
      const status = relayStockUpstreamStatus(response.status);
      return res.status(status).json({
        error: describeStockUpstreamError(response.status, data, { elapsedMs: Date.now() - started, threshold: params.threshold }),
        ...(status === 502 ? { details: `Upstream HTTP ${response.status}` } : {}),
      });
    }

    if (response.headers.get('content-type')) {
      res.setHeader('Content-Type', response.headers.get('content-type'));
    }
    if (typeof data === 'object' && data !== null) {
      // Engine ranks with similarity DESC, m.id ASC before OFFSET (tonomitosql
      // ≥ 1e71b0c). Re-sort each relayed page the same way as defense in depth,
      // and echo the searched method so the client can label results with what
      // was actually searched (not what the UI happens to show).
      if (Array.isArray(data.results)) {
        data.results = [...data.results].sort((a, b) => {
          const bySimilarity = (b?.similarity ?? 0) - (a?.similarity ?? 0);
          if (bySimilarity !== 0) return bySimilarity;
          const aId = a?.molecule_id ?? '';
          const bId = b?.molecule_id ?? '';
          return aId < bId ? -1 : aId > bId ? 1 : 0;
        });
      }
      return res.json({
        ...await withCompoundShopOffersChecked(data, 'stock', { secret: JWT_SECRET, stockAvailability }),
        method: {
          fingerprint_type: params.fingerprintType,
          similarity_metric: params.similarityMetric,
          threshold: params.threshold,
        },
      });
    }
    return res.send(data);
  } catch (error) {
    console.error(`Stock search proxy error url=${safeUpstreamUrl(upstreamUrl)}:`, error.message || error);
    return res.status(502).json({
      error: 'Stock search is temporarily unavailable',
      details: error.message,
    });
  }
});

// Owned source-scoped ID/graph/batch search never reaches retired supplier routes.
const ownedSearch = createOwnedSearch({
  graphBase: process.env.OWNED_SEARCH_BASE || '', fetchImpl: fetchWithTimeout,
  stockConfig: STOCK_SEARCH_CONFIG, stockResolver: stockSearchResolver,
  macroConfig: MACROCYCLE_SEARCH_CONFIG, macroResolver: macrocycleSearchResolver,
  openConfig: OPEN_COMPOUNDS_CONFIG, secret: JWT_SECRET, stockAvailability,
});
app.get('/api/owned-search/status', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try { return res.json(await ownedSearch.status(req.query.source, req.query.sources)); }
  catch (error) { return res.status(error.status || 502).json({ error: error.message }); }
});
app.post('/api/owned-search', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try { return res.json(await ownedSearch.run(req.body)); }
  catch (error) { return res.status(error.status || 502).json({ error: error.message, code: error.code || 'OWNED_SEARCH_UNAVAILABLE' }); }
});

// September 23 macrocycle exports are independent datasets. The combined view
// ranks both without erasing their real/virtual identities. A missing import
// returns an explicit unavailable state; the older stock dataset is never a
// substitute. Amount and lead-time metadata are informational, not prices.
app.get('/api/macrocycles/status', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  let source;
  try { source = parseMacrocycleSearchSource(req.query.source); }
  catch (error) {
    if (error instanceof MacrocycleSearchValidationError) return res.status(400).json({ error: error.message, code: error.code });
    throw error;
  }
  try {
    if (source === 'both') {
      const datasets = await Promise.all(MACROCYCLE_SOURCES.map((name) => macrocycleSearchResolver.resolve(name)));
      return res.json(combinedMacrocycleStatusPayload(datasets));
    }
    const dataset = await macrocycleSearchResolver.resolve(source);
    return res.json(macrocycleStatusPayload(source, dataset));
  } catch (error) {
    if (error instanceof MacrocycleSearchUnavailableError) {
      return res.json({ available: false, source, reason: error.message });
    }
    console.error('Macrocycle search status error:', error);
    return res.json({ available: false, source, reason: 'Macrocycle search could not be checked right now.' });
  }
});

app.get('/api/macrocycles/similarity', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  let params;
  try { params = parseMacrocycleSearchQuery(req.query); }
  catch (error) {
    if (error instanceof MacrocycleSearchValidationError) return res.status(400).json({ error: error.message, code: error.code });
    throw error;
  }
  let datasets;
  try {
    datasets = await Promise.all((params.source === 'both' ? MACROCYCLE_SOURCES : [params.source])
      .map((source) => macrocycleSearchResolver.resolve(source)));
  }
  catch (error) {
    if (error instanceof MacrocycleSearchUnavailableError) {
      return res.status(503).json({ error: error.message, code: error.code });
    }
    throw error;
  }
  try {
    for (const dataset of datasets) assertMacrocycleMetricSupported({ ...params, source: dataset.source }, dataset);
  }
  catch (error) {
    if (error instanceof MacrocycleSearchValidationError) return res.status(400).json({ error: error.message, code: error.code });
    throw error;
  }
  const upstreamUrl = buildMacrocycleSimilarityUrl({ config: MACROCYCLE_SEARCH_CONFIG, datasets, params });
  try {
    const response = await fetchWithTimeout(upstreamUrl, { headers: { Accept: 'application/json' } });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    if (!response.ok) {
      const status = relayStockUpstreamStatus(response.status);
      return res.status(status).json({
        error: describeStockUpstreamError(response.status, data).replaceAll('Stock search', 'Macrocycle search'),
        ...(status === 502 ? { details: `Upstream HTTP ${response.status}` } : {}),
      });
    }
    const payload = params.source === 'both'
      ? tagCombinedMacrocycleResults(data, datasets, params)
      : tagMacrocycleResults(data, params.source, datasets[0], params);
    return res.json(await withCompoundShopOffersChecked(payload, params.source, { secret: JWT_SECRET, stockAvailability }));
  } catch (error) {
    console.error(`Macrocycle search proxy error url=${safeUpstreamUrl(upstreamUrl)}:`, error.message || error);
    return res.status(502).json({ error: 'Macrocycle search is temporarily unavailable' });
  }
});

// ── Open compounds (Simulation) ─────────────────────────────────────────────
// Public ChEMBL similarity → local RDKit Morgan (r=2, 2048-bit) Tanimoto
// re-score. Query SMILES are sent to ChEMBL; never cache cross-user. AI assist
// is optional and off unless explicitly configured — scores are never model-
// written. docs/DATA-OPEN-COMPOUNDS.md.

/**
 * @swagger
 * /api/open-compounds/status:
 *   get:
 *     summary: Open-compounds search availability and fingerprint declaration
 *     tags: [Open Compounds]
 */
app.get('/api/open-compounds/status', ensureMongoConnected, authenticateToken, requireActiveUser, async (_req, res) => {
  const aiRuntime = resolveOpenCompoundsAiRuntime(OPEN_COMPOUNDS_CONFIG.ai, process.env);
  const status = buildOpenCompoundsStatus(OPEN_COMPOUNDS_CONFIG, aiRuntime);
  if (!status.available) {
    return res.status(503).json({ ...status, code: 'OPEN_COMPOUNDS_UNAVAILABLE' });
  }
  return res.json(status);
});

/**
 * @swagger
 * /api/open-compounds/similarity:
 *   get:
 *     summary: Ranked ChEMBL similarity with local RDKit Morgan Tanimoto scores
 *     tags: [Open Compounds]
 */
app.get('/api/open-compounds/similarity', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  let params;
  try {
    params = parseOpenCompoundsQuery(req.query);
  } catch (error) {
    if (error instanceof OpenCompoundsValidationError) {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    throw error;
  }

  try {
    const payload = await runOpenCompoundsSearch({
      config: OPEN_COMPOUNDS_CONFIG,
      params,
      fetchImpl: (url, opts = {}) => fetchWithTimeout(url, opts),
    });
    // Strip internal molblock map from the JSON response.
    const { _molblocksById, ...publicPayload } = payload;
    return res.json(publicPayload);
  } catch (error) {
    if (error instanceof OpenCompoundsValidationError) {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    if (error instanceof OpenCompoundsUnavailableError) {
      return res.status(503).json({ error: error.message, code: error.code });
    }
    if (error instanceof OpenCompoundsUpstreamError) {
      console.warn(`Open compounds upstream: ${error.message}`);
      return res.status(error.status || 502).json({
        error: error.message,
        code: error.code,
        partial: Boolean(error.partial),
      });
    }
    console.error('Open compounds search error:', error.message || error);
    return res.status(502).json({
      error: 'Open compounds search is temporarily unavailable',
      code: 'OPEN_COMPOUNDS_UPSTREAM',
      details: error.message,
    });
  }
});

/**
 * @swagger
 * /api/open-compounds/ai-search:
 *   post:
 *     summary: AI tool-loop open-compounds search (model calls ChEMBL/RDKit tool)
 *     tags: [Open Compounds]
 *     description: >
 *       Real model round-trip. The model must call search_similar_open_compounds;
 *       displayed scores/IDs come only from the validated tool path. Does not
 *       silently fall back to deterministic search on AI failure.
 */
app.post('/api/open-compounds/ai-search', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  let parsed;
  try {
    parsed = parseOpenCompoundsAiBody(req.body || {});
  } catch (error) {
    if (error instanceof OpenCompoundsValidationError) {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    throw error;
  }

  const aiRuntime = resolveOpenCompoundsAiRuntime(OPEN_COMPOUNDS_CONFIG.ai, process.env);
  if (!aiRuntime.enabled) {
    return res.status(503).json({
      error: aiRuntime.reason,
      code: 'OPEN_COMPOUNDS_AI_UNAVAILABLE',
      ai: {
        enabled: false,
        reason: aiRuntime.reason,
        deterministicFallbackLabel: 'Search without AI',
      },
    });
  }

  try {
    const payload = await runOpenCompoundsAiSearch({
      config: OPEN_COMPOUNDS_CONFIG,
      runtime: aiRuntime,
      params: parsed.params,
      instruction: parsed.instruction,
      fetchImpl: (url, opts = {}) => fetchWithTimeout(url, opts),
    });
    const { _molblocksById, ...publicPayload } = payload;
    return res.json(publicPayload);
  } catch (error) {
    if (error instanceof OpenCompoundsValidationError) {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    if (error instanceof OpenCompoundsAiError) {
      console.warn(`Open compounds AI: ${error.code}: ${error.message}`);
      return res.status(error.status || 502).json({
        error: error.message,
        code: error.code,
      });
    }
    if (error instanceof OpenCompoundsUnavailableError) {
      return res.status(503).json({ error: error.message, code: error.code });
    }
    if (error instanceof OpenCompoundsUpstreamError) {
      return res.status(error.status || 502).json({
        error: error.message,
        code: error.code,
        partial: Boolean(error.partial),
      });
    }
    console.error('Open compounds AI search error:', error.message || error);
    return res.status(502).json({
      error: 'Open compounds AI search failed',
      code: 'OPEN_COMPOUNDS_AI_UPSTREAM',
    });
  }
});

/**
 * @swagger
 * /api/open-compounds/export:
 *   get:
 *     summary: CSV or SDF export of the same ranked open-compounds result set
 *     tags: [Open Compounds]
 *     description: >
 *       Re-runs the deterministic search with the same query params and exports
 *       the full ranked set (up to maxResults). SDF structures are RDKit-
 *       validated molblocks; DOCKING_READY is always false unless ligand
 *       preparation was performed (it was not).
 */
app.get('/api/open-compounds/export', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  let params;
  try {
    params = parseOpenCompoundsQuery({
      ...req.query,
      offset: '0',
      limit: '100',
    });
    // Export always takes the full ranked window (≤ maxResults), not a page.
    params.offset = 0;
    params.limit = params.maxResults;
  } catch (error) {
    if (error instanceof OpenCompoundsValidationError) {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    throw error;
  }

  const format = String(req.query.format || 'csv').trim().toLowerCase();
  if (format !== 'csv' && format !== 'sdf') {
    return res.status(400).json({ error: 'format must be csv or sdf', code: 'OPEN_COMPOUNDS_VALIDATION' });
  }

  try {
    const payload = await runOpenCompoundsSearch({
      config: OPEN_COMPOUNDS_CONFIG,
      params,
      fetchImpl: (url, opts = {}) => fetchWithTimeout(url, opts),
    });
    const rows = payload.results.map((row) => ({
      ...row,
      molblock: payload._molblocksById?.[row.chemblId] || null,
    }));

    if (format === 'csv') {
      const csv = resultsToCsv({
        querySmiles: payload.query_smiles_canonical || params.smiles,
        threshold: params.threshold,
        results: rows,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="open-compounds.csv"');
      return res.send(csv);
    }

    // Ensure every row has a validated molblock (re-parse if the page mapper stripped it).
    const RDKit = await loadRDKit();
    const withBlocks = [];
    for (const row of rows) {
      if (row.molblock) {
        withBlocks.push(row);
        continue;
      }
      const validated = validateAndFingerprint(RDKit, row.smiles);
      if (!validated?.molblock) {
        return res.status(400).json({
          error: `Could not build a validated SDF for ${row.chemblId}`,
          code: 'OPEN_COMPOUNDS_VALIDATION',
        });
      }
      withBlocks.push({ ...row, molblock: validated.molblock });
    }
    const sdf = resultsToSdf(withBlocks);
    res.setHeader('Content-Type', 'chemical/x-mdl-sdfile');
    res.setHeader('Content-Disposition', 'attachment; filename="open-compounds.sdf"');
    return res.send(sdf);
  } catch (error) {
    if (error instanceof OpenCompoundsValidationError) {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    if (error instanceof OpenCompoundsUnavailableError) {
      return res.status(503).json({ error: error.message, code: error.code });
    }
    if (error instanceof OpenCompoundsUpstreamError) {
      return res.status(error.status || 502).json({
        error: error.message,
        code: error.code,
        partial: Boolean(error.partial),
      });
    }
    console.error('Open compounds export error:', error.message || error);
    return res.status(502).json({
      error: 'Open compounds export is temporarily unavailable',
      code: 'OPEN_COMPOUNDS_UPSTREAM',
      details: error.message,
    });
  }
});

/**
 * @swagger
 * /api/diffdock/generate:
 *   post:
 *     summary: Generate molecular docking poses using DiffDock
 *     tags: [Asinex Direct API]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               protein:
 *                 type: string
 *                 description: Protein structure (PDB format or identifier)
 *               ligand:
 *                 type: string
 *                 description: Ligand structure
 *               ligandKind:
 *                 type: string
 *                 enum: [id, smiles]
 *                 description: Explicit input type. Omit only for legacy requests.
 *               ligandFileType:
 *                 type: string
 *                 enum: [mol2, sdf, pdb]
 *                 default: mol2
 *                 description: File type of the ligand
 *               num_poses:
 *                 type: integer
 *                 default: 10
 *                 description: Number of poses to generate
 *               time_divisions:
 *                 type: integer
 *                 default: 20
 *                 description: Number of time divisions for diffusion
 *               steps:
 *                 type: integer
 *                 default: 18
 *                 description: Number of diffusion steps
 *               save_trajectory:
 *                 type: boolean
 *                 default: false
 *                 description: Whether to save the trajectory
 *               skip_gen_conformer:
 *                 type: boolean
 *                 default: false
 *                 description: Whether to skip conformer generation
 *               is_staged:
 *                 type: boolean
 *                 default: false
 *                 description: Whether to use staged inference
 *             required:
 *               - protein
 *               - ligand
 *           example:
 *             protein: "1cx7"
 *             ligand: "ZU5"
 *             ligand_file_type: sdf
 *             num_poses: 1
 *             time_divisions: 20
 *             steps: 18
 *             save_trajectory: false
 *             skip_gen_conformer: false
 *             is_staged: false
 *     responses:
 *       200:
 *         description: DiffDock docking results with generated poses
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *       400:
 *         description: Invalid request parameters
 *       500:
 *         description: Server error or DiffDock service unavailable
 */
// Supplier catalog retirement does not disable the owner-authorized scientific providers.
async function validateDiffdockProvider(req, res, next) {
  // Checked before the credit is taken: a list or an object is not a structure.
  if (![req.body?.protein, req.body?.ligand].every((value) => typeof value === 'string' && value.trim())) return res.status(400).json({ error: 'protein and ligand are required' });
  const { ligand, ligandKind } = req.body;
  if (ligandKind !== undefined && !['id', 'smiles'].includes(ligandKind)) {
    return res.status(400).json({ error: 'Invalid ligand kind.' });
  }
  if (/[,;\r\n]/.test(ligand)) return res.status(400).json({ error: 'DiffDock accepts one molecule at a time.' });
  // Only legacy clients omit the kind. Selected structures can be as short as IDs.
  req.useLigandId = ligandKind === 'id' || (ligandKind === undefined && ligand.length < 4);
  if (req.useLigandId && !/^[a-z0-9]{1,5}$/i.test(ligand)) return res.status(400).json({ error: 'Invalid ligand ID.' });
  try {
    req.diffdockNumPoses = configuredDiffDockPoseCount(process.env.DIFFDOCK_NUM_POSES);
    await getRequestLigandServiceConfig(req);
    return next();
  } catch (error) {
    return res.status(503).json({ error: 'Scientific provider configuration is unavailable', details: error.message });
  }
}

app.post('/api/diffdock/generate', ensureMongoConnected, authenticateToken, requireActiveUser, validateDiffdockProvider, consumeSimulationToken('diffdock'), async (req, res) => {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  let phase = 'prepare-inputs';
  try {
    const { diffdockApiUrl } = await getRequestLigandServiceConfig(req);
    const {
      protein,
      ligandFileType = 'sdf',
      ligand,     
      time_divisions = 20,
      steps = 18,
      save_trajectory = false,
      is_staged = false
    } = req.body;

    if (!protein || !ligand) {
      return res.status(400).json({ error: 'protein and ligand are required' });
    }
  
    let ligand_bytes;
    let ligand_raw;
    let protein_bytes;
    try {
        const pdbResponse = await fetchWithTimeout(`https://files.rcsb.org/download/${encodeURIComponent(protein.trim().toUpperCase())}.pdb`, {
          method: 'GET',
          headers: {
            'Accept': 'text/plain'
          }
        });

        if (pdbResponse.status >= 500) throw new Error(`protein source answered ${pdbResponse.status}`);
        if (!pdbResponse.ok) {
          return res.status(400).json({ error: `Failed to fetch protein PDB file: ${pdbResponse.statusText}` });
        }

        const pdbContent = await pdbResponse.text();
        
        // Extract only ATOM lines and escape newlines
        const atomLines = pdbContent
          .split('\n')
          .filter(line => line.startsWith('ATOM'))
          .join('\n');
        
        protein_bytes = atomLines.replace(/\n/g, '\\\n');

      
        if (req.useLigandId)
          {
          // Fetch and process ligand SDF file
          const sdfResponse = await fetchWithTimeout(`https://files.rcsb.org/ligands/download/${ligand}_ideal.sdf`, {
            method: 'GET',
            headers: {
              'Accept': 'text/plain'
            }
          });

          if (sdfResponse.status >= 500) throw new Error(`ligand source answered ${sdfResponse.status}`);
          if (!sdfResponse.ok) {
            return res.status(400).json({ error: `Failed to fetch ligand SDF file: ${sdfResponse.statusText}` });
          }

          const sdfContent = await sdfResponse.text();
          const normalizedSdf = sdfContent.replace(/\r\n/g, '\n');
          const sdfWithDelimiter = normalizedSdf.includes('$$$$') ? normalizedSdf : `${normalizedSdf}\n$$$$\n`;
          ligand_raw = sdfWithDelimiter;
          ligand_bytes = sdfWithDelimiter.replace(/\n/g, '\\\n');

        }
        else{
          const smilesRequestBody = { smiles: ligand };
          logToFile(`SMILES->SDF REQUEST: smiles_chars=${String(ligand || '').length}`);
          const sdfResponse = await fetchWithTimeout(SDF_CONVERTER_URL, {
            method: 'POST',
            headers: {
              'Accept': 'application/json',
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(smilesRequestBody)
          });

          if (sdfResponse.status >= 500) throw new Error(`converter answered ${sdfResponse.status}`);
          if (!sdfResponse.ok) {
            logToFile('SMILES->SDF RESPONSE ERROR: ' + sdfResponse.statusText);
            return res.status(400).json({ error: `Failed to convert SMILES to SDF: ${sdfResponse.statusText}` });
          }

          const sdfJson = await sdfResponse.json();
          logToFile(`SMILES->SDF RESPONSE: sdf_bytes=${Buffer.byteLength(String(sdfJson?.sdf || ''))}`);
          const sdfContent = sdfJson.sdf;
          const normalizedSdf = sdfContent.replace(/\r\n/g, '\n');
          const sdfWithDelimiter = normalizedSdf.includes('$$$$') ? normalizedSdf : `${normalizedSdf}\n$$$$\n`;
          ligand_raw = sdfWithDelimiter;
          ligand_bytes = sdfWithDelimiter.replace(/\n/g, '\\n');
        }
    } 
    catch (error) {
      // The source did not answer. Not the customer's input, and never raw socket text.
      logToFile(`DIFFDOCK INPUT ERROR: id=${requestId} ${error.message}`);
      return res.status(502).json({ error: 'The protein or ligand structure could not be downloaded. Please try again shortly.' });
    }

    
    const makeDiffDockRequest = async (ligandPayload) => {
      const requestBody = {
        ligand: ligandPayload,
        ligand_file_type: ligandFileType,
        protein: protein_bytes,
        num_poses: req.diffdockNumPoses,
        time_divisions: time_divisions,
        steps: steps,
        save_trajectory: save_trajectory,
        is_staged: is_staged
      };
      logToFile(
        `makeDiffDockRequest REQUEST: ligand_file_type=${ligandFileType} ` +
        `ligand_bytes=${Buffer.byteLength(String(ligandPayload || ''))} ` +
        `protein_bytes=${Buffer.byteLength(String(protein_bytes || ''))} ` +
        `num_poses=${requestBody.num_poses}`
      );
      phase = 'compute';
      logToFile(`DIFFDOCK START: id=${requestId} endpoint=${new URL(diffdockApiUrl).origin}`);
      const response = await fetchWithTimeout(diffdockApiUrl, { redirect: 'error', timeoutMs: DIFFDOCK_HTTP_TIMEOUT_MS,
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'X-Pyxis-Request-Id': requestId
        },
        body: JSON.stringify(requestBody)
      });

      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { data = text; }
      const errorSnippet = typeof data === 'string'
        ? data.slice(0, 240)
        : String(data?.details || data?.error || '').slice(0, 240);
      logToFile(
        `makeDiffDockRequest RESPONSE: id=${requestId} status=${response.status} elapsed_ms=${Date.now() - startedAt} ` +
        `bytes=${Buffer.byteLength(text)}` +
        (errorSnippet ? ` snippet=${errorSnippet}` : '')
      );
      return { response, data };
    };

    let { response, data } = await makeDiffDockRequest(ligand_bytes);

    const detailsMessage = typeof data === 'object' && data !== null ? data.details : null;
    if (detailsMessage && typeof detailsMessage === 'string' && detailsMessage.includes('Fail to read ligand molecule description') && ligand_raw && ligand_raw !== ligand_bytes) {
      console.warn('DiffDock failed to parse escaped ligand; retrying with raw ligand content.');
      ({ response, data } = await makeDiffDockRequest(ligand_raw));
    }

    // HTTP 200/status=failed (or padded empty poses) is not paid scientific work.
    // Validate before answering and refund explicitly, even after a disconnect.
    if (!response.ok) {
      const error = new Error('DiffDock service is unavailable');
      if (response.status === 503 && data?.code === 'DIFFDOCK_BUSY') error.code = 'DIFFDOCK_BUSY';
      throw error;
    }
    phase = 'validate-result';
    return res.json(completedDiffDockResult(data, req.diffdockNumPoses));
  } catch (error) {
    const refunded = await refundSimulationToken(req, `diffdock: ${error.message}`);
    const failure = diffDockFailureResponse(error, refunded, requestId);
    logToFile(`DIFFDOCK ERROR: id=${requestId} phase=${phase} elapsed_ms=${Date.now() - startedAt} code=${failure.code}`);
    console.error('DiffDock API proxy error:', requestId, error.message);
    const { status, ...body } = failure;
    return res.status(status).json({ ...body, requestId });
  }
});

/**
 * @swagger
 * /api/diffdock/generate_file:
 *   post:
 *     summary: Generate molecular docking poses using DiffDock script and return output.json
 *     tags: [DiffDock]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               protein:
 *                 type: string
 *                 description: Protein structure (PDB format or identifier)
 *               ligand:
 *                 type: string
 *                 description: Ligand structure (SMILES or SDF format)
 *             required:
 *               - protein
 *               - ligand
 *           example:
 *             protein: "1A2B"
 *             ligand: "CC(=O)Oc1ccccc1C(=O)O"
 *     responses:
 *       200:
 *         description: DiffDock output.json file containing docking results
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *       400:
 *         description: Invalid request parameters
 *       500:
 *         description: Server error or script execution failed
 */
app.post('/api/diffdock/generate_file', ensureMongoConnected, authenticateToken, requireActiveUser, consumeSimulationToken('diffdock-file'), async (req, res) => {
  try {
    const { protein, ligand } = req.body;

    if (!protein || !ligand) {
      return res.status(400).json({ error: 'protein and ligand are required' });
    }
    // protein is a PDB entry id, ligand a chemical component id. Reject anything
    // else before it reaches the shell script.
    if (!/^[A-Za-z0-9]{4}$/.test(protein)) {
      return res.status(400).json({ error: 'protein must be a 4-character PDB ID' });
    }
    if (!/^[A-Za-z0-9]{1,8}$/.test(ligand)) {
      return res.status(400).json({ error: 'ligand must be an alphanumeric component ID' });
    }

    // Each request gets its own work dir — a shared output.json let concurrent
    // requests read each other's docking results.
    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'diffdock-'));
    const cleanup = () => fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});

    execFile('./diff_dock.sh', [protein, ligand, workDir], { cwd: process.cwd() }, (error, _stdout, stderr) => {
      if (error) {
        console.error('Script execution error:', error);
        console.error('stderr:', stderr);
        cleanup();
        return res.status(500).json({ error: 'Failed to execute DiffDock script' });
      }

      fs.readFile(path.join(workDir, 'output.json'), 'utf8', (readError, data) => {
        if (readError) {
          console.error('File read error:', readError);
          cleanup();
          return res.status(500).json({ error: 'DiffDock produced no output' });
        }

        try {
          const jsonData = JSON.parse(data);
          res.json({
            success: true,
            message: 'DiffDock script executed successfully',
            data: jsonData,
            timestamp: new Date().toISOString()
          });
        } catch (parseError) {
          console.error('JSON parse error:', parseError);
          res.status(500).json({ error: 'DiffDock output could not be parsed' });
        } finally {
          cleanup();
        }
      });
    });
  } catch (error) {
    console.error('DiffDock script API error:', error);
    res.status(500).json({ error: 'Failed to execute DiffDock script' });
  }
});

// Asinex API Wrapper Endpoints

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.get('/api/asinex/all/:id_:pageSize', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.get('/api/asinex/id/:id_number', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.get('/api/asinex/exact/:smiles', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.get('/api/asinex/substructure/:id_:pageSize/:smiles', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.post('/api/asinex/search', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// Retired supplier endpoint: authenticated local 503 CATALOG_RETIRED.
app.get('/api/asinex/health', ensureMongoConnected, authenticateToken, requireActiveUser, refuseRetiredCatalog);

// The worker authenticates with its callback secret, not a browser session.
app.put('/api/simulation/:simulationKey/admet', ensureMongoConnected, requireAdmetCallbackAuth, saveAdmetResult);

/**
 * @swagger
 * /api/send-email:
 *   post:
 *     summary: Send an email using the configured email service
 *     tags: [Email]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *                 description: Name of the sender/recipient for email formatting
 *                 example: "John Doe"
 *               subject:
 *                 type: string
 *                 description: Email subject line
 *                 example: "Welcome to Pyxis Discovery"
 *               message:
 *                 type: string
 *                 description: Email body/content
 *                 example: "Thank you for joining our platform!"
 *               recipientEmail:
 *                 type: string
 *                 format: email
 *                 description: Email address of the recipient
 *                 example: "user@example.com"
 *             required:
 *               - name
 *               - subject
 *               - message
 *               - recipientEmail
 *     responses:
 *       200:
 *         description: Email sent successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Email sent successfully"
 *       400:
 *         description: Missing required fields
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 error:
 *                   type: string
 *                   example: "All fields including recipient email are required"
 *       500:
 *         description: Email sending failed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 error:
 *                   type: string
 *                   example: "Your message could not be sent right now. Please try again later."
 */
// Email sending endpoint. Keep it above the authenticated `app.use('/api', …)`
// mount: visitors use the contact form signed out, and below it they get 401.
app.post('/api/send-email', publicEmailRateLimit, async (req, res) => {
  try {
    const { name, subject, message, recipientEmail } = req.body;
    if (![name, subject, message].every((value) => typeof value === 'string' && value.trim())) {
      return res.status(400).json({
        success: false,
        error: 'name, subject, and message are required'
      });
    }

    // SECURITY: this endpoint is public (contact form). The destination is
    // server-controlled — NOT taken from the request — so it cannot be abused
    // as an open relay to send mail to arbitrary recipients. Any client-supplied
    // recipientEmail is treated only as the visitor's own contact address and
    // surfaced in the body for the support team to reply to.
    const destination = process.env.CONTACT_RECIPIENT || process.env.EMAIL_USER;
    if (!destination) {
      console.error('send-email: no CONTACT_RECIPIENT/EMAIL_USER configured');
      return res.status(500).json({ success: false, error: 'Email destination is not configured' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const senderContact = typeof recipientEmail === 'string' && emailRegex.test(recipientEmail.trim())
      ? recipientEmail.trim()
      : null;

    const bodyWithContact = senderContact
      ? `From: ${name} <${senderContact}>\n\n${message}`
      : `From: ${name}\n\n${message}`;

    await sendTitanEmail({
      name,
      subject: `[Contact] ${subject}`,
      message: bodyWithContact,
      recipientEmail: destination
    });
    res.json({ success: true, message: 'Email sent successfully' });
  } catch (error) {
    console.error('Email sending error:', error);
    res.status(500).json({
      success: false,
      error: 'Your message could not be sent right now. Please try again later.'
    });
  }
});

// Require a valid session for the scientific microservice proxies. These were
// previously mounted with no auth, exposing compute (GROMACS/glioblastoma) and
// the upstream URL path params to anonymous callers.
app.use('/api', ensureMongoConnected, authenticateToken, requireActiveUser, scientificServicesRouter);

const PORT = process.env.PORT || 3000;
// Staging binds to loopback (BIND_HOST=127.0.0.1) so the process is only
// reachable through nginx, never directly. Production keeps 0.0.0.0.
const BIND_HOST = process.env.BIND_HOST || '0.0.0.0';

let httpServer = null;
// Initialize database and start server
async function startServer() {
  if (DEMO_MODE) {
    console.log('⏭ Skipping MongoDB initialization (PYXIS_DEMO_MODE). Demo store is in-process only.');
  } else {
    // Initialize database connection
    const dbInitialized = await initializeDatabase();
    
    if (!dbInitialized) {
      console.error('❌ Failed to initialize database. Server will not start.');
      console.error('Please ensure MongoDB is running and accessible.');
      process.exit(1);
    }
  }

  // Try HTTPS first (for production), fallback to HTTP (for development)
  try {
    const sslKeyPath = process.env.SSL_KEY_PATH;
    const sslCertPath = process.env.SSL_CERT_PATH;
    if (!sslKeyPath || !sslCertPath) {
      throw new Error('SSL_KEY_PATH and SSL_CERT_PATH are not configured');
    }
    const httpsOptions = {
      key: fs.readFileSync(sslKeyPath),
      cert: fs.readFileSync(sslCertPath)
    };
    httpServer = https.createServer(httpsOptions, app).listen(PORT, BIND_HOST, () => {
      console.log(`✅ HTTPS Server running on port ${PORT}`);
      console.log(`📚 API Documentation: https://localhost:${PORT}/api-docs`);
    });
  } catch (_error) {
    console.log('SSL certificates not found, starting HTTP server for development...');
    httpServer = app.listen(PORT, BIND_HOST, () => {
      console.log(`✅ HTTP Server running on port ${PORT}`);
      console.log(`📚 API Documentation: http://localhost:${PORT}/api-docs`);
      console.log(`🔍 Health Check: http://localhost:${PORT}/health`);
    });
  }
}

// Handle graceful shutdown. systemd restarts with SIGTERM. Short requests get a
// moment to finish; a dock can run for half an hour, so it is refunded instead of
// keeping the site down until it ends.
const SHUTDOWN_GRACE_MS = 3000;
let shuttingDown = false;
async function shutDown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n🛑 Shutting down server...');
  try {
    if (httpServer) {
      const closed = new Promise((resolve) => { httpServer.close(resolve); });
      httpServer.closeIdleConnections?.();
      await Promise.race([closed, sleep(SHUTDOWN_GRACE_MS)]);
    }
    if (client) {
      await Promise.all([...unfinishedCharges].map(async (req) => {
        await refundSimulationToken(req, 'server restarted before the result was ready');
        await releaseCompanyRun(req);
      }));
      await client.close();
      console.log('✓ MongoDB connection closed');
    }
  } catch (err) {
    console.error('Error during shutdown:', err.message);
  }
  process.exit(0);
}
process.on('SIGINT', shutDown);
process.on('SIGTERM', shutDown);

/**
 * @swagger
 * /create-checkout-session:
 *   post:
 *     summary: Create a one-time credit-pack checkout session (company admin)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [planName]
 *             properties:
 *               planName:
 *                 type: string
 *                 enum: [Standard, Academic, Professional]
 *                 description: Price and credits are determined by the server
 *     responses:
 *       200:
 *         description: Checkout session created
 */

/**
 * @swagger
 * /checkout-session/{sessionId}:
 *   get:
 *     summary: Get Stripe checkout session details
 *     parameters:
 *       - in: path
 *         name: sessionId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Session details
 */

/**
 * @swagger
 * /api/hello:
 *   get:
 *     summary: Returns hello data
 *     responses:
 *       200:
 *         description: Returns hello
 */

/**
 * @swagger
 * /api/data:
 *   post:
 *     summary: Echoes POSTed data
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *     responses:
 *       200:
 *         description: Echoed data
 */

/**
 * @swagger
 * /api/shop:
 *   post:
 *     summary: Proxy to external Shop API (requires JWT)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *     responses:
 *       200:
 *         description: Shop API response
 */

/**
 * @swagger
 * /api/simulation:
 *   get:
 *     summary: Run simulation (requires JWT)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: pdbid
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: smiles
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Simulation result
 */

/**
 * @swagger
 * /api/simulation-logs:
 *   get:
 *     summary: Get simulation logs for the authenticated user
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of simulation logs
 */

/**
 * @swagger
 * /api/sanitized/{simulationKey}:
 *   get:
 *     summary: Download sanitized PDB file by simulationKey (requires JWT)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: simulationKey
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Sanitized PDB file
 */

/**
 * @swagger
 * /api/validate-token:
 *   get:
 *     summary: Validate JWT token
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Token validation result
 */

/**
 * @swagger
 * /api/validate-token:
 *   post:
 *     summary: Validate JWT token (POST)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Token validation result
 */

/**
 * @swagger
 * /api/issueSimulationTokens:
 *   post:
 *     summary: Issue or reset simulationTokens for the authenticated user
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: simulationTokens updated
 */
app.post('/api/billing/claim-trial', ensureMongoConnected, authenticateToken, requireActiveUser, requirePrivateBillingAccount, async (req, res) => {
  try {
    const trialPlan = PLAN_CATALOG.Trial;
    const userFilter = req.user.companyId
      ? { username: req.user.username, companyId: req.user.companyId, trialClaimed: { $ne: true } }
      : { username: req.user.username, trialClaimed: { $ne: true } };

    const result = await usersCollection.updateOne(
      userFilter,
      {
        $inc: { simulationTokens: trialPlan.credits },
        $set: {
          trialClaimed: true,
          trialClaimedAt: new Date(),
          updatedAt: new Date()
        }
      }
    );

    if (result.matchedCount === 0) {
      return res.status(409).json({ error: 'Trial tokens have already been claimed' });
    }

    await recordAuditEvent(req, 'billing.trial.claim', {
      targetType: 'user',
      targetId: req.user.username,
      credits: trialPlan.credits
    });

    res.json({ message: 'Trial tokens claimed', credits: trialPlan.credits });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/issueSimulationTokens', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const username = typeof req.body.username === 'string' && req.body.username.trim()
      ? req.body.username.trim()
      : req.user.username;
    if (!username) return res.status(400).json({ error: 'No username provided' });
    const amount = req.body.simulationTokens === undefined ? 50 : wholeNumberOrNull(req.body.simulationTokens);
    if (amount === null) return res.status(400).json({ error: 'Tokens must be 0 or a positive whole number' });
    const userFilter = { username, companyId: req.user.companyId };
    const result = await usersCollection.updateOne(
      userFilter,
      { $set: { simulationTokens: amount, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) {
      return res.status(404).json({ error: 'User not found in your company' });
    }
    await recordAuditEvent(req, 'company.tokens.user_reset', {
      targetType: 'user',
      targetId: username,
      simulationTokens: amount
    });
    res.json({ message: `simulationTokens set to ${amount}`, result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Test email configuration endpoint
app.get('/api/test-email', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (_req, res) => {
  const result = await testEmailConfiguration();
  if (result.success) {
    res.json(result);
  } else {
    res.status(500).json(result);
  }
});

// Email credentials debugging endpoint
app.get('/api/debug-email', ensureMongoConnected, authenticateToken, requireCompanyAdmin, (_req, res) => {
  const validation = validateEmailCredentials();
  const help = getTitanMailHelp();
  
  res.json({
    validation,
    help,
    timestamp: new Date().toISOString()
  });
});

// Send test email endpoint
app.post('/api/send-test-email', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (req, res) => {
  try {
    const { recipientEmail } = req.body;
    
    if (!recipientEmail) {
      return res.status(400).json({ 
        success: false, 
        error: 'recipientEmail is required' 
      });
    }

    await sendTitanEmail({ 
      name: 'Test User',
      subject: `Test Email from ${getPlatformName()}`,
      message: 'This is a test email to verify SMTP configuration.\n\nIf you receive this, your email setup is working correctly!',
      recipientEmail
    });
    
    res.json({ 
      success: true, 
      message: 'Test email sent successfully',
      sentTo: recipientEmail
    });
  } catch (error) {
    console.error('Test email sending error:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to send test email',
      details: error.message
    });
  }
});

/**
 * @swagger
 * /api/projects:
 *   post:
 *     summary: Create a new project
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *     responses:
 *       200:
 *         description: Project created
 */
app.post('/api/projects', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  const { name } = req.body;
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Project name is required' });
  try {
    const projectsCollection = client.db().collection('projects');
    const project = {
      name,
      userid: req.user.username, // or req.user.id if you use a numeric id
      companyId: req.user.companyId || null,
      companyName: req.user.companyName || null,
      createdAt: new Date()
    };
    const result = await projectsCollection.insertOne(project);
    await recordAuditEvent(req, 'project.create', {
      targetType: 'project',
      targetId: result.insertedId.toString(),
      name: project.name
    });
    res.json({ message: 'Project created', project: { ...project, id: result.insertedId } });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/pubmed/search:
 *   get:
 *     summary: Search PubMed for literature on a target, compound or disease
 *     tags: [Literature]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: q
 *         required: true
 *         schema: { type: string }
 *         description: Free-text query, e.g. "glioblastoma temozolomide"
 *       - in: query
 *         name: retmax
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 20 }
 *     responses:
 *       200:
 *         description: Matching articles, newest-relevance first
 *       400:
 *         description: Missing or unusable query
 *       502:
 *         description: PubMed did not answer
 */
app.get('/api/pubmed/search', pubmedRateLimit, ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!query) {
    return res.status(400).json({ error: 'A search query is required' });
  }
  if (query.length > 300) {
    return res.status(400).json({ error: 'Search query must be 300 characters or fewer' });
  }

  const requested = Number.parseInt(req.query.retmax, 10);
  const retmax = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 50) : 20;

  // Deliberately NOT metered. This costs us nothing per call — no GPU, no upstream
  // licence, no credits — so charging a simulation token for a literature search
  // would be inventing a cost that does not exist. The rate limiter above is there
  // to respect NCBI's published 3-requests-per-second ceiling, not to ration users.
  try {
    const search = await axios.get(`${PUBMED_API_BASE}/esearch.fcgi`, {
      params: { db: 'pubmed', term: query, retmax, retmode: 'json', sort: 'relevance' },
      timeout: PUBMED_TIMEOUT_MS
    });

    const result = search.data?.esearchresult || {};
    const ids = Array.isArray(result.idlist) ? result.idlist.filter(Boolean) : [];
    const total = Number.parseInt(result.count, 10) || 0;

    if (ids.length === 0) {
      return res.json({ query, total: 0, articles: [] });
    }

    // esearch returns ids only; esummary turns them into something displayable.
    const summary = await axios.get(`${PUBMED_API_BASE}/esummary.fcgi`, {
      params: { db: 'pubmed', id: ids.join(','), retmode: 'json' },
      timeout: PUBMED_TIMEOUT_MS
    });

    const records = summary.data?.result || {};
    const articles = ids
      .map((id) => records[id])
      .filter(Boolean)
      .map((record) => {
        // elocationid is usually "doi: 10.xxxx/yyy"; articleids is the reliable source.
        const doi = Array.isArray(record.articleids)
          ? (record.articleids.find((entry) => entry?.idtype === 'doi')?.value || null)
          : null;
        return {
          pmid: record.uid,
          title: record.title || '(no title)',
          journal: record.fulljournalname || record.source || '',
          pubdate: record.pubdate || '',
          authors: Array.isArray(record.authors)
            ? record.authors.filter((a) => a?.authtype === 'Author').map((a) => a.name)
            : [],
          doi,
          url: `https://pubmed.ncbi.nlm.nih.gov/${record.uid}/`
        };
      });

    res.json({ query, total, articles });
  } catch (error) {
    // Never relay an upstream status verbatim: a same-origin 401 clears the
    // session, and NCBI's throttling 429 is not the caller's fault either.
    console.error('[pubmed] search failed:', error.message);
    res.status(502).json({ error: 'PubMed is not answering right now. Try again shortly.' });
  }
});

/**
 * @swagger
 * /api/activity:
 *   get:
 *     summary: Get latest activity (users, projects, simulations)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Latest activity
 */
app.get('/api/activity', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const db = client.db();
    const userFilter = req.user.companyId
      ? { companyId: req.user.companyId }
      : { username: req.user.username };
    const projectFilter = req.user.companyId
      ? { companyId: req.user.companyId }
      : { userid: req.user.username };
    // Same dual-shape ownership as /api/simulation-logs (legacy nested + maintained top-level).
    const simulationFilter = buildTenantFilter(req.user);
    // Get latest registered users.
    //
    // Deliberately NOT selecting `email`. This is an activity ticker — "who joined" —
    // and a username answers it. Returning addresses here handed every member of the
    // company a roster of all 50 colleagues' emails, and because the demo account is
    // an ordinary member reachable by anyone from the sign-in page, it handed that
    // roster to the public too. It was invisible for a different reason: the chips
    // rendered dark-on-dark and nobody could read them.
    const users = await db.collection('users')
      .find(userFilter, { projection: { username: 1, companyId: 1, companyName: 1, role: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    // Get latest opened projects
    const projects = await db.collection('projects')
      .find(projectFilter, { projection: { name: 1, userid: 1, companyId: 1, companyName: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    // Get latest executed simulations
    // Include top-level `username` as well as nested `user` — maintained writers
    // dual-write both, but older maintained rows may only have the top-level field.
    const simulations = await db.collection('simulation_logs')
      .find(simulationFilter, { projection: { pdbid: 1, smiles: 1, username: 1, user: 1, companyId: 1, companyName: 1, timestamp: 1, simulationKey: 1 } })
      .sort({ timestamp: -1 })
      .limit(50)
      .toArray();
    res.json({ users, projects, simulations });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/molecules:
 *   get:
 *     summary: Get all molecules from mol_price collection
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 50
 *         description: Maximum number of molecules to return
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           default: 0
 *         description: Number of molecules to skip (for pagination)
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search in ASINEX_ID, IUPAC_NAME, or SMILES_STRING
 *       - in: query
 *         name: maxPrice
 *         schema:
 *           type: number
 *         description: Maximum price for 1mg
 *       - in: query
 *         name: minWeight
 *         schema:
 *           type: number
 *         description: Minimum molecular weight
 *       - in: query
 *         name: maxWeight
 *         schema:
 *           type: number
 *         description: Maximum molecular weight
 *     responses:
 *       200:
 *         description: List of molecules
 */
app.get('/api/molecules', ensureMongoConnected, async (req, res) => {
  try {
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    // Parse query parameters
    const limit = boundedInt(req.query.limit, 50, 1, 500);
    const offset = boundedInt(req.query.offset, 0, 0, 10_000_000);
    const search = req.query.search;
    const maxPrice = req.query.maxPrice ? parseFloat(req.query.maxPrice) : null;
    const minWeight = req.query.minWeight ? parseFloat(req.query.minWeight) : null;
    const maxWeight = req.query.maxWeight ? parseFloat(req.query.maxWeight) : null;
    
    // Build query filter
    const filter = {};
    
    if (search) {
      const safe = escapeRegExp(String(search));
      filter.$or = [
        { ASINEX_ID: { $regex: safe, $options: 'i' } },
        { IUPAC_NAME: { $regex: safe, $options: 'i' } },
        { SMILES_STRING: { $regex: safe, $options: 'i' } },
        { BRUTTO_FORMULA: { $regex: safe, $options: 'i' } }
      ];
    }
    
    if (maxPrice) {
      filter.PRICE_1MG = { $lte: maxPrice };
    }
    
    if (minWeight || maxWeight) {
      filter.MW_STRUCTURE = {};
      if (minWeight) filter.MW_STRUCTURE.$gte = minWeight;
      if (maxWeight) filter.MW_STRUCTURE.$lte = maxWeight;
    }
    
    // Get total count for pagination
    const totalCount = await molPriceCollection.countDocuments(filter);
    
    // Get molecules with pagination
    const molecules = await molPriceCollection
      .find(filter)
      .skip(offset)
      .limit(limit)
      .sort({ ASINEX_ID: 1 })
      .toArray();
    
    res.json({
      molecules,
      pagination: {
        total: totalCount,
        limit,
        offset,
        hasMore: offset + limit < totalCount
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/molecules/{asinexId}:
 *   get:
 *     summary: Get a specific molecule by ASINEX_ID
 *     parameters:
 *       - in: path
 *         name: asinexId
 *         required: true
 *         schema:
 *           type: string
 *         description: The ASINEX_ID of the molecule
 *     responses:
 *       200:
 *         description: Molecule details
 *       404:
 *         description: Molecule not found
 */
app.get('/api/molecules/:asinexId', ensureMongoConnected, async (req, res) => {
  try {
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    const molecule = await molPriceCollection.findOne({ 
      ASINEX_ID: req.params.asinexId 
    });
    
    if (!molecule) {
      return res.status(404).json({ error: 'Molecule not found' });
    }
    
    res.json(molecule);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/molecules/stats:
 *   get:
 *     summary: Get statistics about the molecule collection
 *     responses:
 *       200:
 *         description: Collection statistics
 */
app.get('/api/molecules/stats', ensureMongoConnected, async (_req, res) => {
  try {
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    const stats = await molPriceCollection.aggregate([
      {
        $group: {
          _id: null,
          totalMolecules: { $sum: 1 },
          avgMolecularWeight: { $avg: '$MW_STRUCTURE' },
          minMolecularWeight: { $min: '$MW_STRUCTURE' },
          maxMolecularWeight: { $max: '$MW_STRUCTURE' },
          avgPrice1mg: { $avg: '$PRICE_1MG' },
          minPrice1mg: { $min: '$PRICE_1MG' },
          maxPrice1mg: { $max: '$PRICE_1MG' },
          totalAvailableMg: { $sum: '$AVAILABLE_MG' }
        }
      }
    ]).toArray();
    
    const result = stats[0] || {};
    delete result._id;
    
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/molecules/search/smiles:
 *   get:
 *     summary: Search molecules by SMILES pattern
 *     parameters:
 *       - in: query
 *         name: pattern
 *         required: true
 *         schema:
 *           type: string
 *         description: SMILES pattern to search for
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *     responses:
 *       200:
 *         description: Matching molecules
 */
app.get('/api/molecules/search/smiles', ensureMongoConnected, async (req, res) => {
  try {
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    const pattern = req.query.pattern;
    const limit = parseInt(req.query.limit, 10) || 20;
    
    if (!pattern) {
      return res.status(400).json({ error: 'Pattern parameter is required' });
    }
    
    const molecules = await molPriceCollection
      .find({
        SMILES_STRING: { $regex: escapeRegExp(String(pattern)), $options: 'i' }
      })
      .limit(limit)
      .toArray();
    
    res.json({
      pattern,
      matches: molecules.length,
      molecules
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/molecules/price-range:
 *   get:
 *     summary: Get molecules within a specific price range
 *     parameters:
 *       - in: query
 *         name: minPrice
 *         required: true
 *         schema:
 *           type: number
 *         description: Minimum price for 1mg
 *       - in: query
 *         name: maxPrice
 *         required: true
 *         schema:
 *           type: number
 *         description: Maximum price for 1mg
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 50
 *     responses:
 *       200:
 *         description: Molecules in price range
 */
app.get('/api/molecules/price-range', ensureMongoConnected, async (req, res) => {
  try {
    const db = client.db();
    const molPriceCollection = db.collection('mol_price');
    
    const minPrice = parseFloat(req.query.minPrice);
    const maxPrice = parseFloat(req.query.maxPrice);
    const limit = parseInt(req.query.limit, 10) || 50;
    
    if (!minPrice || !maxPrice) {
      return res.status(400).json({ error: 'Both minPrice and maxPrice are required' });
    }
    
    const molecules = await molPriceCollection
      .find({ 
        PRICE_1MG: { $gte: minPrice, $lte: maxPrice } 
      })
      .limit(limit)
      .sort({ PRICE_1MG: 1 })
      .toArray();
    
    res.json({
      priceRange: { minPrice, maxPrice },
      count: molecules.length,
      molecules
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * @swagger
 * /api/simulation/{simulationKey}/admet:
 *   put:
 *     summary: Update simulation with ADMET data
 *     tags: [Simulations]
 *     parameters:
 *       - in: path
 *         name: simulationKey
 *         required: true
 *         schema:
 *           type: string
 *         description: Simulation key to update
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               admet:
 *                 type: object
 *                 description: ADMET data object to add to the simulation
 *                 example:
 *                   predictions:
 *                     - property: "logP"
 *                       value: 2.3
 *                     - property: "solubility"
 *                       value: "moderate"
 *                   figure_1: "<div>...</div>"
 *                   timestamp: "2025-09-12T10:30:00Z"
 *             required:
 *               - admet
 *     responses:
 *       200:
 *         description: Simulation updated successfully with ADMET data
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Simulation updated with ADMET data successfully"
 *                 simulationKey:
 *                   type: string
 *                 admet:
 *                   type: object
 *                 updatedAt:
 *                   type: string
 *       400:
 *         description: Missing ADMET data or invalid request
 *       404:
 *         description: Simulation not found
 *       500:
 *         description: Server error
 */
async function saveAdmetResult(req, res) {
  try {
    const { simulationKey } = req.params;
    const { admet } = req.body;
    
    if (!simulationKey) {
      return res.status(400).json({ 
        error: 'Simulation key is required' 
      });
    }
    
    if (!admet || typeof admet !== 'object') {
      return res.status(400).json({ 
        error: 'ADMET data is required and must be a valid JSON object',
        example: {
          admet: {
            predictions: [
              { property: "logP", value: 2.3 },
              { property: "solubility", value: "moderate" }
            ],
            figure_1: "<div>...</div>",
            timestamp: new Date().toISOString()
          }
        }
      });
    }
    
    const simulationLogs = client.db().collection('simulation_logs');
    
    // Check if simulation exists
    const existingSimulation = await simulationLogs.findOne({ simulationKey });
    
    if (!existingSimulation) {
      return res.status(404).json({ 
        error: 'Simulation not found',
        simulationKey 
      });
    }
    
    // Add timestamp to ADMET data if not present
    const admetWithTimestamp = {
      ...admet,
      addedAt: new Date().toISOString()
    };
    
    // Update the simulation with ADMET data
    const updateResult = await simulationLogs.updateOne(
      { simulationKey },
      { 
        $set: { 
          admet: admetWithTimestamp,
          lastUpdated: new Date().toISOString()
        }
      }
    );
    
    if (updateResult.matchedCount === 0) {
      return res.status(404).json({ 
        error: 'Simulation not found',
        simulationKey 
      });
    }
    
    res.json({
      message: 'Simulation updated with ADMET data successfully',
      simulationKey,
      admet: admetWithTimestamp,
      updatedAt: new Date().toISOString(),
      modifiedCount: updateResult.modifiedCount
    });
    
  } catch (error) {
    console.error('Error updating simulation with ADMET data:', error);
    res.status(500).json({ 
      error: 'Failed to update simulation with ADMET data', 
      details: error.message,
      simulationKey: req.params.simulationKey
    });
  }
}

/**
 * @swagger
 * /api/simulation/{simulationKey}/admet:
 *   get:
 *     summary: Get ADMET data for a specific simulation
 *     tags: [Simulations]
 *     parameters:
 *       - in: path
 *         name: simulationKey
 *         required: true
 *         schema:
 *           type: string
 *         description: Simulation key to retrieve ADMET data for
 *     responses:
 *       200:
 *         description: ADMET data for the simulation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 simulationKey:
 *                   type: string
 *                 admet:
 *                   type: object
 *                 hasAdmet:
 *                   type: boolean
 *       404:
 *         description: Simulation not found or no ADMET data available
 *       500:
 *         description: Server error
 */
app.get('/api/simulation/:simulationKey/admet', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const { simulationKey } = req.params;
    
    if (!simulationKey) {
      return res.status(400).json({ 
        error: 'Simulation key is required' 
      });
    }
    
    const simulationLogs = client.db().collection('simulation_logs');
    
    const tenantFilter = buildTenantFilter(req.user);

    // Find the simulation and project only ADMET-related fields
    const simulation = await simulationLogs.findOne(
      { simulationKey, ...tenantFilter },
      { 
        projection: { 
          simulationKey: 1, 
          admet: 1, 
          pdbid: 1, 
          smiles: 1,
          lastUpdated: 1 
        } 
      }
    );
    
    if (!simulation) {
      return res.status(404).json({ 
        error: 'Simulation not found',
        simulationKey 
      });
    }

    // Refreshing an open History dialog must never submit a second task.
    if (!simulation.admet && req.query?.readOnly === '1') {
      if (!requireAdmetQueue(res)) return;
      const job = await client.db().collection(admetJobsCollectionName()).findOne(
        { simulationKey }, { projection: { status: 1, _id: 0 } }
      );
      // The callback may have saved a result between these two reads.
      if (job?.status === 'done') {
        const saved = await simulationLogs.findOne({ simulationKey, ...tenantFilter }, { projection: { admet: 1 } });
        if (saved?.admet) return res.json({ simulationKey, admet: saved.admet, hasAdmet: true });
      }
      return res.json({ simulationKey, admet: null, hasAdmet: false, processing: admetProgress(job) });
    }

    // If ADMET data is not present, enqueue a prediction.
    if (!simulation.admet) {
      if (!requireAdmetQueue(res)) return;
      try {
        const taskResult = await createAdmetTask(client.db(), {
          simulationKey: simulation.simulationKey,
          smiles: simulation.smiles || [],
          pdbid: simulation.pdbid,
          userId: req.user.username || 'system',
          priority: 'normal'
        });

        return res.json({
          simulationKey: simulation.simulationKey,
          pdbid: simulation.pdbid,
          smiles: simulation.smiles,
          admet: null,
          hasAdmet: false,
          lastUpdated: simulation.lastUpdated,
          processing: {
            ...admetProgress(taskResult),
            taskId: taskResult.taskId,
            estimatedTime: taskResult.estimatedProcessingTime
          }
        });
        
      } catch (rabbitmqError) {
        console.error('Failed to create ADMET task:', rabbitmqError);
        
        // Still return the simulation data even if RabbitMQ task creation fails
        return res.json({
          simulationKey: simulation.simulationKey,
          pdbid: simulation.pdbid,
          smiles: simulation.smiles,
          admet: null,
          hasAdmet: false,
          lastUpdated: simulation.lastUpdated,
          processing: {
            status: 'error',
            message: 'Failed to queue ADMET prediction task'
          }
        });
      }
    }

    res.json({
      simulationKey: simulation.simulationKey,
      pdbid: simulation.pdbid,
      smiles: simulation.smiles,
      admet: simulation.admet || null,
      hasAdmet: !!simulation.admet,
      lastUpdated: simulation.lastUpdated
    });
    
  } catch (error) {
    console.error('Error retrieving ADMET data for simulation:', error);
    res.status(500).json({ 
      error: 'Failed to retrieve ADMET data for simulation', 
      details: error.message,
      simulationKey: req.params.simulationKey
    });
  }
});

/**
 * @swagger
 * /api/simulation/{simulationKey}/admet:
 *   delete:
 *     summary: Remove ADMET data from a simulation
 *     tags: [Simulations]
 *     parameters:
 *       - in: path
 *         name: simulationKey
 *         required: true
 *         schema:
 *           type: string
 *         description: Simulation key to remove ADMET data from
 *     responses:
 *       200:
 *         description: ADMET data removed successfully
 *       404:
 *         description: Simulation not found
 *       500:
 *         description: Server error
 */
app.delete('/api/simulation/:simulationKey/admet', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const { simulationKey } = req.params;
    
    if (!simulationKey) {
      return res.status(400).json({ 
        error: 'Simulation key is required' 
      });
    }
    
    const simulationLogs = client.db().collection('simulation_logs');
    
    const tenantFilter = buildTenantFilter(req.user);

    // Remove ADMET data from the simulation
    const updateResult = await simulationLogs.updateOne(
      { simulationKey, ...tenantFilter },
      { 
        $unset: { admet: "" },
        $set: { lastUpdated: new Date().toISOString() }
      }
    );
    
    if (updateResult.matchedCount === 0) {
      return res.status(404).json({ 
        error: 'Simulation not found',
        simulationKey 
      });
    }
    
    res.json({
      message: 'ADMET data removed from simulation successfully',
      simulationKey,
      removedAt: new Date().toISOString(),
      modifiedCount: updateResult.modifiedCount
    });
    
  } catch (error) {
    console.error('Error removing ADMET data from simulation:', error);
    res.status(500).json({ 
      error: 'Failed to remove ADMET data from simulation', 
      details: error.message,
      simulationKey: req.params.simulationKey
    });
  }
});

/**
 * @swagger
 * /api/rabbitmq/health:
 *   get:
 *     summary: Check RabbitMQ connection health
 *     tags: [Email]
 *     responses:
 *       200:
 *         description: RabbitMQ health status
 *       500:
 *         description: RabbitMQ connection error
 */
app.get('/api/rabbitmq/health', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (_req, res) => {
  try {
    const healthStatus = await admetQueueHealthCheck(client.db());
    
    if (healthStatus.status === 'healthy') {
      res.json(healthStatus);
    } else {
      res.status(503).json(healthStatus);
    }
  } catch (error) {
    res.status(500).json({
      status: 'error',
      connected: false,
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * @swagger
 * /api/rabbitmq/queue-status:
 *   get:
 *     summary: Get ADMET processing queue status
 *     tags: [Email]
 *     responses:
 *       200:
 *         description: Queue status information
 *       500:
 *         description: Error getting queue status
 */
app.get('/api/rabbitmq/queue-status', ensureMongoConnected, authenticateToken, requireCompanyAdmin, async (_req, res) => {
  try {
    const queueStatus = await getQueueStatus(client.db());
    res.json(queueStatus);
  } catch (error) {
    res.status(500).json({
      error: 'Failed to get queue status',
      details: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * @swagger
 * /api/admet/create-task:
 *   post:
 *     summary: Manually create ADMET processing task
 *     tags: [Simulations]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               simulationKey:
 *                 type: string
 *               smiles:
 *                 type: string
 *               pdbid:
 *                 type: string
 *               priority:
 *                 type: string
 *                 enum: [low, normal, high]
 *             required:
 *               - simulationKey
 *               - smiles
 *     responses:
 *       200:
 *         description: ADMET task created successfully
 *       400:
 *         description: Missing required parameters
 *       500:
 *         description: Failed to create task
 */
app.post('/api/admet/create-task', ensureMongoConnected, authenticateToken, requireActiveUser, async (req, res) => {
  try {
    const { simulationKey, smiles, priority = 'normal' } = req.body;
    
    if (!simulationKey || !smiles) {
      return res.status(400).json({
        error: 'simulationKey and smiles are required'
      });
    }
    
    if (typeof simulationKey !== 'string') return res.status(400).json({ error: 'Invalid simulation key' });
    const owned = await client.db().collection('simulation_logs').findOne(
      { simulationKey, ...buildTenantFilter(req.user) },
      { projection: { smiles: 1, pdbid: 1, admet: 1 } }
    );
    if (!owned) return res.status(404).json({ error: 'Simulation not found' });
    if (owned.admet) return res.json({ status: 'done', message: 'ADMET results already saved.' });
    if (!requireAdmetQueue(res)) return;
    const taskResult = await createAdmetTask(client.db(), {
      simulationKey,
      smiles: owned.smiles,
      pdbid: owned.pdbid,
      userId: req.user.username,
      companyId: req.user.companyId,
      priority
    });
    res.json({ ...admetProgress(taskResult), taskId: taskResult.taskId, simulationKey, timestamp: new Date().toISOString() });
  } catch (error) {
    console.error('Error creating manual ADMET task:', error);
    res.status(500).json({
      error: 'Failed to create ADMET task',
      details: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Append-only DiffDock log. Payloads stay out of it; size checks are async so a
// 200 KB protein never blocks the request path. Truncate keeps the inode so an
// in-flight append cannot land on a deleted file.
const MAX_LOG_SIZE = 20 * 1024 * 1024; // 20 MB
const LOG_PATH = 'diffdock_api.log';
let logRotating = false;

function logToFile(logStr) {
  const timestamp = new Date().toISOString();
  const entry = `[${timestamp}] ${logStr}\n`;
  fs.appendFile(LOG_PATH, entry, (err) => {
    if (err) {
      console.error('Failed to write log:', err);
      return;
    }
    if (logRotating) return;
    logRotating = true;
    fs.stat(LOG_PATH, (statErr, stats) => {
      if (statErr || !stats || stats.size <= MAX_LOG_SIZE) {
        logRotating = false;
        return;
      }
      fs.truncate(LOG_PATH, 0, () => {
        logRotating = false;
      });
    });
  });
}

// Serve built frontend files before the SPA route fallback.
app.use(precompressedAssets(FRONTEND_DIST_PATH));
app.use(express.static(FRONTEND_DIST_PATH, staticAssetOptions(FRONTEND_DIST_PATH)));

// SPA fallback for non-API routes when frontend build is present
app.get(/^(?!\/(?:api|api-docs|health|tanimoto|blobs)(?:\/|$)).*/, (_req, res, next) => {
  if (!hasFrontendBuild()) {
    return next();
  }
  return res.sendFile(FRONTEND_INDEX_PATH);
});

// Start the server after all routes are registered
startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
