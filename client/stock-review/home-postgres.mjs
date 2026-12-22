// Demo only: the real Pyxis Home searching the Instant JChem mirror in Postgres.
// See services/jchem-sync/README.md. Run from client with Bun (its SQL client is built in).
// Every search reads Postgres again, so a sync shows on the next search.
import { SQL } from 'bun';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { join, normalize } from 'node:path';
import { buildHome, root, user } from './home-build.mjs';
import { withCompoundShopOffersChecked } from '../../server/utils/compoundShopSearch.js';

const { DEMO_HOST: hostname = '127.0.0.1', DEMO_PORT: port = '4219' } = process.env;
const db = new SQL({
  hostname: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  username: process.env.PGUSER, password: (await Bun.file(process.env.PGPASSFILE_RAW).text()).trim(),
  max: 2, connectionTimeout: 5,
});
await db`SELECT 1 FROM jchem.stock_totals LIMIT 1`;

const dist = join(root, 'node_modules/@rdkit/rdkit/dist');
const rdkit = await createRequire(import.meta.url)(join(dist, 'RDKit_minimal.js'))({ locateFile: file => join(dist, file) });
const cache = new Map();
/** Morgan radius 2, 2048 bits; null when RDKit cannot read the structure. */
function fingerprint(smiles) {
  if (cache.has(smiles)) return cache.get(smiles);
  const mol = smiles && rdkit.get_mol(smiles);
  const bits = mol ? mol.get_morgan_fp_as_uint8array(JSON.stringify({ radius: 2, nBits: 2048 })) : null;
  mol?.delete?.();
  if (cache.size > 5000) cache.clear();
  cache.set(smiles, bits);
  return bits;
}
const ones = Array.from({ length: 256 }, (_, n) => n.toString(2).replaceAll('0', '').length);
function similarity(a, b, metric) {
  let both = 0; let total = 0;
  for (let i = 0; i < a.length; i++) { both += ones[a[i] & b[i]]; total += ones[a[i]] + ones[b[i]]; }
  return metric === 'dice' ? 2 * both / total : both / (total - both);
}

const secret = randomBytes(32).toString('hex');
async function search(params) {
  const metric = (params.get('similarity_metric') || 'tanimoto').toLowerCase();
  if (!/^morgan/i.test(params.get('fingerprint_type') || 'morgan') || !['tanimoto', 'dice'].includes(metric))
    return Response.json({ error: 'This demo supports the Morgan fingerprint with Tanimoto or Dice.' }, { status: 400 });
  const query = fingerprint(params.get('smiles') || '');
  if (!query) return Response.json({ error: 'That structure could not be read.' }, { status: 400 });
  const rows = await db`SELECT main_bas, smiles, total_mg::float8 AS mg FROM jchem.stock_totals ORDER BY main_bas`;
  const mg = new Map(rows.map(row => [row.main_bas, row.mg]));
  const offset = Number(params.get('offset')) || 0;
  const limit = Math.min(Number(params.get('limit')) || 25, 100);
  const results = rows
    .map(row => ({ row, bits: fingerprint(row.smiles) })).filter(({ bits }) => bits)
    .map(({ row, bits }) => ({ molecule_id: Number(row.main_bas.slice(4)), canonical_smiles: row.smiles,
      similarity: similarity(query, bits, metric), metadata: { MAIN_BAS: row.main_bas } }))
    .filter(row => row.similarity >= (Number(params.get('threshold')) || 0))
    .sort((a, b) => b.similarity - a.similarity || a.molecule_id - b.molecule_id)
    .slice(offset, offset + limit);
  const stockAvailability = { lookup: async () => ({ active: true, mg: code => mg.get(code) ?? null }) };
  return Response.json(await withCompoundShopOffersChecked({ results }, 'stock', { secret, stockAvailability }));
}

const web = join(await buildHome(), 'web');
const security = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'";
async function respond(url) {
  const path = normalize(decodeURIComponent(url.pathname));
  if (path === '/') return new Response(null, { status: 302, headers: { Location: '/dashboard/simulation' } });
  if (path === '/api/stock-search/similarity') return search(url.searchParams);
  if (path === '/api/stock-search/status') {
    const [{ count }] = await db`SELECT count(*)::int AS count FROM jchem.stock_totals`;
    return Response.json({ available: true, dataset: { id: 'instant-jchem-demo', rowCount: count } });
  }
  if (path.startsWith('/api/')) {
    if (path.endsWith('/validate-token')) return Response.json({ valid: true, user });
    if (path.endsWith('/pyxis-admin/status')) return Response.json({ isPyxisAdmin: false });
    if (path.endsWith('/branding')) return Response.json({ branding: null });
    if (path.includes('notifications')) return Response.json({ notifications: [] });
    return Response.json({ error: 'Demo: only stock similarity search is connected.' }, { status: 503 });
  }
  if (/^\/(dashboard|auth|main)\//.test(path)) return new Response(Bun.file(join(web, 'index.html')));
  const file = Bun.file(path.startsWith('/assets/') ? join(web, path) : join(root, 'public', path));
  return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
}
const server = Bun.serve({
  hostname, port: Number(port),
  async fetch(req) {
    const url = new URL(req.url);
    // The demo has no login, so refuse other host names (DNS rebinding).
    if (req.headers.get('host') !== `${hostname}:${port}`) return new Response(null, { status: 403 });
    let res;
    try { res = await respond(url); } catch (error) {
      console.error(url.pathname, error.message);
      res = Response.json({ error: 'Stock is unavailable right now. Try again.' }, { status: 503 });
    }
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('Content-Security-Policy', security);
    return res;
  },
});
console.log(`http://${hostname}:${server.port}/dashboard/simulation`);
