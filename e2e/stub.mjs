// Local stand-in for every outside service the browser flows reach: the catalog
// search engines, Stripe and PubMed. It is also the server's HTTP proxy, so a
// request that slipped past server-guard.mjs arrives here and is reported.
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';

export const COMPOUND = {
  code: 'BAS 00123456', rowId: 7, smiles: 'CC(=O)Nc1ccc(O)cc1', mg: '25',
};
const DATASETS = [
  { id: 4, name: 'Stock compounds (Anna export)', row_count: 3 },
  { id: 1, name: 'Macrocycles real stock — 2026-09-23', row_count: 1, metrics: ['tanimoto'] },
  { id: 2, name: 'Macrocycles virtual — 2026-09-23', row_count: 1, metrics: ['tanimoto'] },
  { id: 3, name: 'Small molecules virtual — 2026-10-15', row_count: 1, metrics: ['tanimoto'] },
];
const stockRow = (similarity) => ({
  molecule_id: COMPOUND.rowId, canonical_smiles: COMPOUND.smiles, similarity,
  metadata: { MAIN_BAS: COMPOUND.code, CURRENT_TOT_NETTO_MG: COMPOUND.mg },
});

export async function startStub({ webhookSecret }) {
  const problems = [];
  const checkouts = [];

  const routes = {
    'GET /v1/datasets': () => ({ datasets: DATASETS }),
    'GET /health': () => ({ available: true, sources: ['stock', 'real', 'virtual', 'smallvirtual'] }),
    'GET /status': () => ({
      available: true, capabilities: {}, records: 1, pairs: 1, rejected: 0, method: 'stub', limitations: [],
      jobs: {}, refinement: { available: false },
    }),
    'GET /jobs': () => ({ jobs: [] }),
    'GET /v1/search/similarity': (url) => ({
      results: url.searchParams.get('dataset_id') === '4' ? [stockRow(0.97)] : [],
    }),
    'POST /search': (_url, body) => {
      const { source, query } = JSON.parse(body);
      const known = source === 'stock' && query.replace(/\s/g, '') === COMPOUND.code.replace(/\s/g, '');
      return { results: known ? [stockRow(undefined)] : [], truncated: false };
    },
    'POST /stripe/v1/checkout/sessions': (_url, body) => {
      const params = new URLSearchParams(body);
      const metadata = Object.fromEntries([...params].flatMap(([key, value]) => {
        const name = /^metadata\[(\w+)\]$/.exec(key)?.[1];
        return name ? [[name, value]] : [];
      }));
      const session = {
        id: `cs_test_e2e${String(checkouts.length + 1).padStart(10, '0')}`, object: 'checkout.session',
        mode: params.get('mode'), status: 'open', payment_status: 'unpaid', currency: 'usd',
        amount_total: Number(params.get('line_items[0][price_data][unit_amount]')), metadata,
        success_url: params.get('success_url'),
      };
      session.url = `${origin}/pay/${session.id}`;
      checkouts.push(session);
      return session;
    },
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (!req.url.startsWith('/')) {
        problems.push(`the server tried to reach ${req.url}`);
        res.writeHead(502).end();
        return;
      }
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname.startsWith('/pay/')) {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><link rel="icon" href="data:,"><title>Stub payment</title><h1>Stub payment page</h1>');
        return;
      }
      const route = routes[`${req.method} ${url.pathname}`];
      res.setHeader('Content-Type', 'application/json');
      if (!route) {
        problems.push(`the stub has no answer for ${req.method} ${url.pathname}`);
        res.writeHead(404).end('{}');
        return;
      }
      res.end(JSON.stringify(route(url, body)));
    });
  });
  server.on('connect', (req, socket) => {
    problems.push(`the server tried to reach ${req.url}`);
    socket.on('error', () => {});
    socket.end('HTTP/1.1 502 Blocked\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  return {
    origin, problems, checkouts,
    /** What Stripe sends once a card was charged, signed like the real event. */
    paidEvent(session) {
      const payload = JSON.stringify({
        id: 'evt_e2e', object: 'event', type: 'checkout.session.completed',
        data: { object: { ...session, status: 'complete', payment_status: 'paid' } },
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', webhookSecret).update(`${timestamp}.${payload}`).digest('hex');
      return { payload, headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${timestamp},v1=${signature}` } };
    },
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}
