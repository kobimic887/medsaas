// Standalone local review only. Run from client with Node 24+.
// Build the real UI without a proxy, env files, or any application database.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync, createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { inspect } from './connector.mjs';
import { withCompoundShopOffersChecked } from '../../server/utils/compoundShopSearch.js';

const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'pyxis-home-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit());
const secret = randomBytes(32).toString('hex');
const user = { username:'Stock Reviewer', companyId:'sample', companyName:'Pyxis Discovery', role:'user', simulationTokens:50 };
const bootstrap = `const user=${JSON.stringify(user)};
localStorage.user_info=JSON.stringify(user);
localStorage.access_token=localStorage.auth_token='sample.'+btoa(JSON.stringify({...user,exp:Math.floor(Date.now()/1000)+36000}))+'.sample';`;

await build({
  root, configFile:false, publicDir:false, envDir:false, logLevel:'error',
  resolve:{alias:{'@':join(root,'src')}},
  plugins:[{
    name:'home-stock-preview',
    transformIndexHtml(html) {
      return html.replace('%VITE_PLATFORM_NAME%', 'Pyxis Discovery · Stock sandbox')
        .replace('<body>', `<body><script>${bootstrap}</script>`);
    },
  }, react()],
  build:{outDir:join(dir,'web'), minify:false},
});

// The fixture owner writes only to this temporary database. The sync opens a
// separate read-only connection. The shop only reads the last accepted result.
const file = join(dir,'inventory.sqlite');
const owner = new DatabaseSync(file);
owner.exec(`CREATE TABLE inventory (code TEXT, id TEXT PRIMARY KEY, mg REAL);
  INSERT INTO inventory VALUES ('TST 000001','101',3),('TST 000001','102',2),
    ('TST 000002','103',10),('TST 000003','104',0),('TST 000004','105',0.5);
  CREATE VIEW pyxis_stock_vials AS SELECT code AS MAIN_BAS, id AS VIAL,
    mg AS CURRENT_NETTO_MG, 0.0 AS CURRENT_AMOUNT_UM FROM inventory;`);
// Only mass is demonstrated. The placeholder micromole field is never displayed or used.
let active = inspect(file);
let revision = 1;
let pending = null;
function sync() {
  const candidate = inspect(file);
  if (candidate.error) throw Error(candidate.error);
  active = candidate;
  revision++;
  pending = null;
}
setInterval(() => { if (pending && Date.now() >= pending) sync(); }, 250);
const editor = readFileSync(new URL('./inventory.html',import.meta.url));
function json(res,value,status=200) {
  res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(value));
}
function listen(port,handler) {
  const host = '127.0.0.1:' + port;
  createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'");
    if (req.headers.host !== host) return res.writeHead(403).end();
    try { await handler(req,res,new URL(req.url,'http://' + host)); }
    catch { if (!res.headersSent) json(res,{error:'Sample request failed.'},400); }
  }).listen(port,'127.0.0.1',()=>console.log('http://' + host));
}

listen(4220, async (req,res,url) => {
  if (req.method==='GET' && url.pathname==='/') return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(editor);
  if (req.method==='POST' && req.headers.origin==='http://127.0.0.1:4220' && req.headers['content-type']==='application/json') {
    if (url.pathname==='/save') {
      let body='';
      for await (const chunk of req) {
        body+=chunk;
        if (body.length>256) return res.writeHead(413).end();
      }
      const values=JSON.parse(body);
      if (!Array.isArray(values) || values.length!==2 ||
          !values.every(n=>typeof n==='number' && Number.isFinite(n) && n>=0 && n<=100 && Number(n.toFixed(2))===n))
        return json(res,{error:'Use 0–100 mg with at most two decimal places.'},400);
      owner.prepare("UPDATE inventory SET mg=CASE id WHEN '101' THEN ? ELSE ? END WHERE id IN ('101','102')").run(...values);
      pending=Date.now()+15000;
    } else if (url.pathname==='/sync') {
      if (pending) sync();
    } else return res.writeHead(404).end();
  } else if (req.method!=='GET' || url.pathname!=='/state') return res.writeHead(403).end();
  json(res,{values:owner.prepare("SELECT mg FROM inventory WHERE code='TST 000001' ORDER BY id").all().map(v=>v.mg),
    published:Number(active.rows[0].mg.toFixed(2)),revision,seconds:pending ? Math.ceil((pending-Date.now())/1000) : null});
});

const types={'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.wasm':'application/wasm'};
listen(4219, async (req,res,url) => {
  const p=url.pathname;
  if (p==='/') return res.writeHead(302,{Location:'/dashboard/simulation'}).end();
  if (p==='/api/stock-search/status') return json(res,{available:true,dataset:{id:'sample',rowCount:1}});
  if (p==='/api/stock-search/similarity') {
    // A fixed exact match for the example query, never an external catalog call.
    const results = url.searchParams.get('smiles')==='CCO' && !Number(url.searchParams.get('offset'))
      ? [{molecule_id:1,canonical_smiles:'CCO',similarity:1,metadata:{MAIN_BAS:'TST 000001'}}] : [];
    const stockAvailability={lookup:async()=>({active:true,mg:code=>code==='TST 000001'?Number(active.rows[0].mg.toFixed(2)):null})};
    return json(res,await withCompoundShopOffersChecked({results},'stock',{secret,stockAvailability}));
  }
  if (p.startsWith('/api/')) {
    const body=p.endsWith('/validate-token')?{valid:true,user}:p.endsWith('/pyxis-admin/status')?{isPyxisAdmin:false}:p.endsWith('/branding')?{branding:null}:p.includes('notifications')?{notifications:[]}:null;
    return json(res,body || {error:'Offline sandbox. Only the CCO stock example is connected.'},body?200:503);
  }
  const asset=/^\/(dashboard|auth|main)\//.test(p)?join(dir,'web/index.html'):
    p.startsWith('/assets/')?join(dir,'web',p):join(root,'public',p);
  if (!statSync(asset,{throwIfNoEntry:false})?.isFile()) return res.writeHead(404).end();
  res.setHeader('Content-Type',types[extname(asset)]||'application/octet-stream');
  createReadStream(asset).pipe(res);
});
