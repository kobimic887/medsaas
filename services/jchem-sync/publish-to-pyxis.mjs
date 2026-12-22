#!/usr/bin/env bun
// Publish the Instant JChem mirror to the live Pyxis shop. Runs on the scientific host.
//
// jchem.stock_totals -> availability snapshot -> ACTIVE.json. The running search service notices the
// new pointer within a second, so the app needs no change or restart. Does nothing when no
// sync finished since the last publication, or when an operator deactivated the snapshot.
// Previous revisions stay on disk. If the service does not confirm, the old snapshot is restored.
//
//   PGHOST PGPORT PGDATABASE PGUSER=jchem_viewer PGPASSWORD (or PGPASSWORD_FILE)
//   bun services/jchem-sync/publish-to-pyxis.mjs --dir <stock-availability dir>
//       [--status-url http://127.0.0.1:8276/stock-availability/status] [--dry-run] [--allow-large-change]
import { SQL } from 'bun';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { activateSnapshot, loadSnapshot, POINTER_FILE, readPointer } from '../owned-search/stockAvailability.mjs';
import { MIN_OFFER_MG, SNAPSHOT_FORMAT, diffSnapshots, snapshotCsv, stockPriceCategory } from '../../scripts/stock-availability-snapshot.mjs';

const { values: options } = parseArgs({ options: {
  dir: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'allow-large-change': { type: 'boolean' },
  'status-url': { type: 'string', default: 'http://127.0.0.1:8276/stock-availability/status' },
} });
const refuse = (message) => { console.error(`Refused: ${message} The live stock is unchanged.`); process.exit(1); };
const { dir } = options;
if (!dir) refuse('--dir is required.');

const pointer = await readPointer(dir);
if (!pointer) { console.log('No snapshot is active: an operator switched it off. Nothing published.'); process.exit(0); }
const password = process.env.PGPASSWORD_FILE ? (await Bun.file(process.env.PGPASSWORD_FILE).text()).trim() : process.env.PGPASSWORD;
const db = new SQL({ hostname: process.env.PGHOST, port: Number(process.env.PGPORT || 5432), database: process.env.PGDATABASE,
  username: process.env.PGUSER, password, max: 1, connectionTimeout: 10 });
const { sync, rows } = await db.begin('isolation level repeatable read read only', async (tx) => {
  const [latest] = await tx`SELECT id::int, synced_at, to_char(synced_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, vials, rejected, compounds
    FROM jchem.sync_log ORDER BY id DESC LIMIT 1`;
  return { sync: latest, rows: latest ? await tx`SELECT main_bas AS code, round(total_mg, 4)::float8 AS mg, round(total_um, 4)::float8 AS um, vials::int
    FROM jchem.stock_totals ORDER BY main_bas COLLATE "C"` : [] };
});
await db.close();
if (!sync || !rows.length) refuse('Instant JChem has not been synced yet.');
if (rows.length !== sync.compounds) refuse(`The mirror holds ${rows.length} compounds but the last sync reported ${sync.compounds}.`);

const csv = snapshotCsv(rows);
const snapshotSha256 = createHash('sha256').update(csv).digest('hex');
if (snapshotSha256 === pointer.snapshotSha256) { console.log(`Pyxis already has sync ${sync.id}.`); process.exit(0); }
if (sync.date < pointer.date) refuse(`The last sync (${sync.date}) is older than the active snapshot (${pointer.date}).`);
const active = await loadSnapshot(dir, pointer);
const diff = diffSnapshots(rows, active.items);
if (diff.removedRate > 0.05 && !options['allow-large-change']) refuse(`${diff.removed} of ${diff.previousCompounds} compounds would disappear from the shop.`);
const change = `${rows.length} compounds: ${diff.added} added, ${diff.removed} removed, ${diff.increased} up, ${diff.decreased} down.`;
if (options['dry-run']) { console.log(`Dry run. ${change}`); process.exit(0); }

const offerable = rows.filter((row) => row.mg >= MIN_OFFER_MG);
// The price family is the code prefix; looking it up for every compound takes minutes.
const priced = new Map();
const hasPrice = (code) => {
  const family = code.slice(0, 3);
  if (!priced.has(family)) priced.set(family, Boolean(stockPriceCategory(code)));
  return priced.get(family);
};
const manifest = {
  format: SNAPSHOT_FORMAT, asOf: sync.date, source: { name: `instant-jchem-sync-${sync.id}`, sha256: snapshotSha256 }, snapshotSha256,
  minOfferMg: MIN_OFFER_MG, records: sync.vials + sync.rejected, acceptedVials: sync.vials, compounds: rows.length,
  offerableCompounds: offerable.filter((row) => hasPrice(row.code)).length, belowOfferMinimum: rows.length - offerable.length,
  rejects: { total: sync.rejected }, diff,
};
const root = await fs.realpath(dir);
const entry = path.join(root, sync.date);
const previousTarget = await fs.readlink(entry).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
const pointerText = await fs.readFile(path.join(root, POINTER_FILE), 'utf8');
if (JSON.parse(pointerText).snapshotSha256 !== pointer.snapshotSha256) refuse('Another snapshot was activated meanwhile.');
const lock = path.join(root, `.${sync.date}.lock`);
await fs.mkdir(lock).catch((error) => { if (error.code === 'EEXIST') refuse(`Another run holds ${lock}.`); throw error; });
const replaceEntry = async (target) => { const link = path.join(lock, 'publish'); await fs.symlink(target, link); await fs.rename(link, entry); };
try {
  const revision = await fs.mkdtemp(path.join(root, `.${sync.date}.revision-`));
  await fs.writeFile(path.join(revision, 'availability.csv'), csv);
  await fs.writeFile(path.join(revision, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await replaceEntry(path.basename(revision));
  let confirmed = false;
  try {
    await activateSnapshot(root, sync.date);
    for (const end = Date.now() + 20_000; !confirmed && Date.now() < end;) {
      const status = await fetch(options['status-url'], { signal: AbortSignal.timeout(3000) }).then((res) => res.json()).catch(() => null);
      confirmed = status?.state === 'active' && status.snapshotSha256 === snapshotSha256;
      if (!confirmed) await Bun.sleep(500);
    }
  } finally {
    if (!confirmed) {
      if (previousTarget) await replaceEntry(previousTarget);
      const temporary = path.join(lock, 'pointer');
      await fs.writeFile(temporary, pointerText, { mode: 0o640 });
      await fs.rename(temporary, path.join(root, POINTER_FILE));
    }
  }
  if (!confirmed) { console.error('Refused: the search service did not confirm the new stock. The previous stock was restored.'); process.exitCode = 1; }
  else console.log(`Published sync ${sync.id} to Pyxis. ${change}`);
} finally { await fs.rm(lock, { recursive: true, force: true }); }
