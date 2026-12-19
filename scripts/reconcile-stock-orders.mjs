#!/usr/bin/env bun
/**
 * Offline, report-only reconciliation of recorded web-shop orders against one
 * existing, validated stock availability snapshot.
 *
 * What it does:
 * - reads an explicit exported `compound_orders` JSON file and a dated snapshot
 *   directory (`manifest.json` + `availability.csv`);
 * - keeps only orders with `status: "paid"` and `fulfillmentStatus: "pending"`;
 * - keeps only `source: "stock"` lines and sums `amountMg * quantity` per
 *   normalized `MAIN_BAS` code across those orders;
 * - compares each code with the snapshot amount and reports covered,
 *   insufficient and missing codes.
 *
 * Safety:
 * - REPORT ONLY. No database, network, Stripe, live service, order change or
 *   snapshot write. The two input files are the only data read.
 * - A code absent from the snapshot is reported as missing, never as zero.
 * - stdout is aggregate only: no stock codes, order IDs, customer, address or
 *   payment data.
 * - --report-out is optional, must be a new file outside the repository, and is
 *   written with mode 0600. It holds per-code rows and redacted order refs.
 *
 * Usage:
 *   bun scripts/reconcile-stock-orders.mjs \
 *     --orders <exported compound_orders>.json \
 *     --snapshot <private data dir>/stock-availability/2026-10-26 \
 *     [--report-out <private new file>.json]
 *
 * Exit codes: 0 reconciled, every stock code covered · 1 report produced but
 * needs review · 2 refused (usage, invalid input, unsafe report path).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMPOUND_ORDER_ID } from '../server/utils/compoundShopOrders.js';
import { normalizeStockCode } from '../server/utils/stockAvailability.js';
import { loadSnapshot, StockSnapshotError } from '../services/owned-search/stockAvailability.mjs';

export const REPORT_FORMAT = 'pyxis-stock-order-reconciliation-v1';
export const KNOWN_SOURCES = Object.freeze(['stock', 'real', 'virtual', 'smallvirtual']);
const ORDER_STATUSES = new Set([
  'awaiting_payment', 'pending', 'checkout_pending', 'paid', 'payment_authorized',
  'canceled', 'expired', 'payment_failed', 'refunded',
]);
const FULFILLMENT_STATUSES = new Set([
  'pending', 'processing', 'fulfilled', 'shipped', 'delivered', 'on_hold', 'canceled', 'refunded',
]);
const MAX_ORDERS_BYTES = 64 * 1024 * 1024;
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export class ReconciliationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReconciliationError';
  }
}
const refuse = (message) => { throw new ReconciliationError(message); };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const roundMg = (value) => Math.round(value * 1e6) / 1e6;

/** Stable JSON for comparing duplicate exports regardless of key order. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Parse the three practical exports of `compound_orders`: a JSON array,
 * `{ "orders": [...] }`, a single order object, or JSON Lines (mongoexport).
 */
export function parseOrdersText(text) {
  const trimmed = text.trim();
  if (!trimmed) refuse('The orders file is empty.');
  let payload;
  try { payload = JSON.parse(trimmed); }
  catch {
    const lines = trimmed.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length < 2) refuse('The orders file is not valid JSON.');
    const orders = [];
    for (const line of lines) {
      try { orders.push(JSON.parse(line)); }
      catch { refuse('The orders file is not valid JSON or JSON Lines.'); }
    }
    return orders;
  }
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.orders)) return payload.orders;
    if (Object.hasOwn(payload, '_id')) return [payload];
  }
  refuse('Expected a JSON array of orders, {"orders": [...]}, one order object, or JSON Lines.');
}

/** Load a dated snapshot through the same full validation the service uses. */
export async function loadSnapshotDirectory(directory) {
  const dir = path.resolve(directory);
  let manifest;
  try { manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') refuse('The snapshot directory has no manifest.json.');
    if (error instanceof SyntaxError) refuse('The snapshot manifest.json is not valid JSON.');
    throw error;
  }
  if (!manifest || typeof manifest.snapshotSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(manifest.snapshotSha256)) {
    refuse('The snapshot manifest.json has no valid snapshotSha256.');
  }
  return loadSnapshot(path.dirname(dir), { date: path.basename(dir), snapshotSha256: manifest.snapshotSha256 });
}

const orderRef = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
const statusBucket = (value) => (ORDER_STATUSES.has(value) ? value : 'other');
const fulfillmentBucket = (value) => (FULFILLMENT_STATUSES.has(value) ? value : 'other');

/**
 * Reconcile already-parsed orders with a loaded snapshot. Exported for the
 * synthetic test; the CLI passes file-derived values only.
 */
export function reconcileOrders(rawOrders, snapshot) {
  const orders = {
    total: rawOrders.length,
    unique: 0,
    eligible: 0,
    skippedByStatus: {},
    skippedByFulfillment: {},
    invalid: { total: 0, byReason: {} },
    duplicates: { identicalCopies: 0, conflicting: 0 },
  };
  const lines = {
    total: 0,
    stock: 0,
    stockExcluded: 0,
    skippedSource: {},
    invalid: 0,
  };
  const demand = new Map();
  const issues = { invalidOrders: [], identicalDuplicates: [], conflictingDuplicates: [] };

  const invalidOrder = (ref, reason) => {
    orders.invalid.total += 1;
    orders.invalid.byReason[reason] = (orders.invalid.byReason[reason] || 0) + 1;
    issues.invalidOrders.push({ ref, reason });
  };
  const skipStatus = (status) => {
    const key = statusBucket(status);
    orders.skippedByStatus[key] = (orders.skippedByStatus[key] || 0) + 1;
  };
  const skipFulfillment = (status) => {
    const key = status === undefined ? 'missing' : fulfillmentBucket(status);
    orders.skippedByFulfillment[key] = (orders.skippedByFulfillment[key] || 0) + 1;
  };

  // Group by _id first so duplicate exports are never counted twice. Identical
  // copies are collapsed; conflicting copies are excluded and reported.
  const groups = new Map();
  const noId = [];
  for (const order of rawOrders) {
    if (!order || typeof order !== 'object' || Array.isArray(order)) { noId.push({ order, reason: 'not_an_object' }); continue; }
    const id = order._id;
    if (typeof id !== 'string' || id === '') { noId.push({ order, reason: 'missing_id' }); continue; }
    if (!COMPOUND_ORDER_ID.test(id)) { noId.push({ order, reason: 'invalid_id', ref: orderRef(id) }); continue; }
    const group = groups.get(id) || [];
    group.push(order);
    groups.set(id, group);
  }
  for (const entry of noId) invalidOrder(entry.ref ?? null, entry.reason);

  orders.unique = groups.size + noId.length;

  for (const [id, group] of groups) {
    if (group.length > 1) {
      const first = stable(group[0]);
      const identical = group.every((order) => stable(order) === first);
      if (identical) {
        orders.duplicates.identicalCopies += group.length - 1;
        issues.identicalDuplicates.push({ ref: orderRef(id), copies: group.length });
      } else {
        orders.duplicates.conflicting += 1;
        issues.conflictingDuplicates.push({ ref: orderRef(id) });
        invalidOrder(orderRef(id), 'conflicting_duplicate');
        continue;
      }
    }
    const order = group[0];

    if (typeof order.status !== 'string' || order.status === '') {
      invalidOrder(orderRef(id), 'missing_status');
      continue;
    }
    if (order.status !== 'paid') {
      skipStatus(order.status);
      continue;
    }
    if (order.fulfillmentStatus === undefined || order.fulfillmentStatus === null) {
      skipFulfillment(undefined);
      continue;
    }
    if (order.fulfillmentStatus !== 'pending') {
      skipFulfillment(String(order.fulfillmentStatus));
      continue;
    }

    if (!Array.isArray(order.items) || order.items.length === 0) {
      invalidOrder(orderRef(id), 'invalid_items');
      continue;
    }

    let reason = null;
    let orderStock = 0;
    const orderDemand = [];
    const seenCodes = new Set();
    for (const item of order.items) {
      lines.total += 1;
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        lines.invalid += 1;
        reason ||= 'invalid_line';
        continue;
      }
      if (typeof item.source !== 'string' || !KNOWN_SOURCES.includes(item.source)) {
        lines.invalid += 1;
        reason ||= 'unknown_source';
        continue;
      }
      if (item.source !== 'stock') {
        lines.skippedSource[item.source] = (lines.skippedSource[item.source] || 0) + 1;
        continue;
      }
      const code = normalizeStockCode(item.code);
      const amountMg = item.amountMg;
      const quantity = item.quantity;
      if (code === null) { lines.invalid += 1; reason ||= 'invalid_stock_code'; continue; }
      // Same upper bound as compoundShopOffers.positiveDecimal.
      if (typeof amountMg !== 'number' || !Number.isFinite(amountMg) || amountMg <= 0 || amountMg > 1e9) {
        lines.invalid += 1;
        reason ||= 'invalid_amount';
        continue;
      }
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        lines.invalid += 1;
        reason ||= 'invalid_quantity';
        continue;
      }
      orderStock += 1;
      const firstForCode = !seenCodes.has(code);
      if (firstForCode) seenCodes.add(code);
      orderDemand.push({ code, mg: amountMg * quantity, firstForCode });
    }

    if (reason) {
      lines.stockExcluded += orderStock;
      invalidOrder(orderRef(id), reason);
      continue;
    }

    orders.eligible += 1;
    lines.stock += orderStock;
    for (const { code, mg, firstForCode } of orderDemand) {
      const entry = demand.get(code) || { code, requestedMg: 0, orders: 0, lines: 0 };
      entry.requestedMg += mg;
      entry.lines += 1;
      if (firstForCode) entry.orders += 1;
      demand.set(code, entry);
    }
  }

  const codes = [];
  const stock = {
    codes: 0,
    requestedMg: 0,
    availableMgForRequestedCodes: 0,
    covered: 0,
    insufficient: 0,
    missing: 0,
  };
  for (const [code, entry] of demand) {
    const available = snapshot.items.get(code);
    const requestedMg = roundMg(entry.requestedMg);
    const availableMg = available === undefined ? null : roundMg(available);
    const status = availableMg === null ? 'missing' : requestedMg > availableMg ? 'insufficient' : 'covered';
    stock.codes += 1;
    stock.requestedMg += requestedMg;
    if (availableMg !== null) stock.availableMgForRequestedCodes += availableMg;
    stock[status] += 1;
    codes.push({ code, requestedMg, availableMg, status, orders: entry.orders, lines: entry.lines });
  }
  stock.requestedMg = roundMg(stock.requestedMg);
  stock.availableMgForRequestedCodes = roundMg(stock.availableMgForRequestedCodes);
  codes.sort((a, b) => a.code.localeCompare(b.code));

  const needsReview = [];
  if (orders.total === 0) needsReview.push('The export contains no orders.');
  if (stock.missing) needsReview.push(`${stock.missing} stock code(s) are missing from the snapshot; missing is not zero.`);
  if (stock.insufficient) needsReview.push(`${stock.insufficient} stock code(s) request more than the snapshot amount.`);
  if (orders.invalid.total) needsReview.push(`${orders.invalid.total} order(s) were invalid and excluded.`);
  if (orders.duplicates.conflicting) needsReview.push(`${orders.duplicates.conflicting} conflicting duplicate order(s) were excluded.`);
  if (orders.skippedByFulfillment.missing) needsReview.push(`${orders.skippedByFulfillment.missing} paid order(s) had no fulfillment status and were skipped.`);

  return {
    orders,
    lines,
    stock,
    codes,
    issues,
    needsReview,
    limitations: [
      `Availability is the dated snapshot (${snapshot.asOf}); it is not live inventory and physical stock may differ.`,
      'Nothing in this report reserves, decrements or changes stock.',
      'A code missing from the snapshot is unknown, never zero.',
      'Only orders with status "paid" and fulfillmentStatus "pending" are included; other orders are skipped.',
      'Refunds made in Stripe are not synchronized to application order status, so a refunded order can still appear paid and pending here.',
      'Export completeness and fulfillment accuracy are not proved by this tool.',
      'This tool reads only the two input files; it does not use a database, network, Stripe, or any live service.',
    ],
  };
}

function aggregateReport(reconciliation, inputs, generatedAt) {
  return {
    reportOnly: true,
    generatedAt,
    inputs,
    orders: reconciliation.orders,
    lines: reconciliation.lines,
    stock: reconciliation.stock,
    needsReview: reconciliation.needsReview,
    limitations: reconciliation.limitations,
  };
}

function detailReport(aggregate, reconciliation) {
  return {
    format: REPORT_FORMAT,
    ...aggregate,
    codes: reconciliation.codes,
    issues: reconciliation.issues,
  };
}

async function assertPrivateReportPath(file) {
  const resolved = path.resolve(file);
  let parent;
  try { parent = await fs.realpath(path.dirname(resolved)); }
  catch { refuse('The report directory does not exist.'); }
  const repo = await fs.realpath(REPO);
  const inside = path.relative(repo, parent);
  if (inside !== '..' && !inside.startsWith(`..${path.sep}`)) {
    refuse('--report-out must be outside the repository.');
  }
  return resolved;
}

async function readOrdersFile(file) {
  let stat;
  try { stat = await fs.stat(file); }
  catch { refuse('The orders file could not be read.'); }
  if (!stat.isFile()) refuse('The orders file is not a regular file.');
  if (stat.size > MAX_ORDERS_BYTES) refuse('The orders file is too large (over 64 MiB).');
  const bytes = await fs.readFile(file);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { refuse('The orders file is not valid UTF-8.'); }
  return { bytes, text, sha256: sha256(bytes) };
}

async function main(argv) {
  const names = { '--orders': 'orders', '--snapshot': 'snapshot', '--report-out': 'reportOut' };
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!names[argv[i]] || !argv[i + 1]) {
      console.error(`Unknown or incomplete argument: ${argv[i] ?? ''}`);
      return 2;
    }
    options[names[argv[i]]] = argv[i + 1];
  }
  if (!options.orders || !options.snapshot) {
    console.error('--orders <exported compound_orders JSON> and --snapshot <dated snapshot directory> are required.');
    return 2;
  }

  try {
    const reportPath = options.reportOut ? await assertPrivateReportPath(options.reportOut) : null;
    const { text, sha256: ordersSha256, bytes } = await readOrdersFile(options.orders);
    const rawOrders = parseOrdersText(text);
    const snapshot = await loadSnapshotDirectory(options.snapshot);
    const reconciliation = reconcileOrders(rawOrders, snapshot);
    const inputs = {
      orders: { sha256: ordersSha256, bytes: bytes.length },
      snapshot: {
        date: snapshot.date,
        asOf: snapshot.asOf,
        snapshotSha256: snapshot.snapshotSha256,
        compounds: snapshot.compounds,
      },
    };
    const aggregate = aggregateReport(reconciliation, inputs, new Date().toISOString());
    if (reportPath) {
      try {
        await fs.writeFile(reportPath, `${JSON.stringify(detailReport(aggregate, reconciliation), null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code === 'EEXIST') refuse('The report file already exists; choose a new path.');
        if (error.code === 'ENOENT') refuse('The report directory does not exist.');
        throw error;
      }
    }
    console.log(JSON.stringify(aggregate, null, 2));
    return aggregate.needsReview.length ? 1 : 0;
  } catch (error) {
    if (error instanceof ReconciliationError || error instanceof StockSnapshotError) {
      console.error(`Refused: ${error.message}`);
      return 2;
    }
    console.error('Refused: the reconciliation could not run (I/O error).');
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = await main(process.argv.slice(2));
