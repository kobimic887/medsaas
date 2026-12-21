// Standalone local review only. Run from client with Node 24+.
// Build the real UI without a proxy, env files, or any application database.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync, createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { createInventory, catalog } from './inventory.mjs';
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

const inventory = createInventory(join(dir, 'inventory.sqlite'),
  process.env.DEMO_VIALS ? JSON.parse(process.env.DEMO_VIALS) : undefined);
setInterval(() => inventory.tick(), 250);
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
  const selected = url.searchParams.get('code') ?? catalog[0].code;
  if (!catalog.some(c => c.code === selected)) return json(res,{error:'Unknown compound'},400);
  if (req.method==='POST' && req.headers.origin==='http://127.0.0.1:4220' && req.headers['content-type']==='application/json') {
    if (url.pathname==='/save') {
      let body='';
      for await (const chunk of req) {
        body+=chunk;
        if (body.length>256) return res.writeHead(413).end();
      }
      const error = inventory.save({...JSON.parse(body), code:selected});
      if (error) return json(res,{error},400);
    } else if (url.pathname==='/sync' || url.pathname==='/incomplete') {
      inventory.sync(url.pathname==='/incomplete');
    } else return res.writeHead(404).end();
  } else if (req.method!=='GET' || url.pathname!=='/state') return res.writeHead(403).end();
  json(res,inventory.state(selected));
});

const types={'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.wasm':'application/wasm'};
listen(4219, async (req,res,url) => {
  const p=url.pathname;
  if (p==='/') return res.writeHead(302,{Location:'/dashboard/simulation'}).end();
  if (p==='/api/stock-search/status') return json(res,{available:true,dataset:{id:'sample',rowCount:catalog.length}});
  if (p==='/api/stock-search/similarity') {
    // Fixed literal queries only. No external catalog or fingerprint search.
    const index = catalog.findIndex(item => item.smiles === url.searchParams.get('smiles'));
    if (index < 0 || Number(url.searchParams.get('offset'))) return json(res,{results:[]});
    const {code, smiles} = catalog[index];
    const results = [{molecule_id:index+1,canonical_smiles:smiles,similarity:1,metadata:{MAIN_BAS:code}}];
    const snapshot = inventory.state(code);
    const stockAvailability = { lookup: async () => ({ active:true, mg:key => key === code ? snapshot.published : null }) };
    const payload = await withCompoundShopOffersChecked({results},'stock',{secret,stockAvailability});
    inventory.searched(snapshot);
    return json(res,payload);
  }
  if (p.startsWith('/api/')) {
    const body=p.endsWith('/validate-token')?{valid:true,user}:p.endsWith('/pyxis-admin/status')?{isPyxisAdmin:false}:p.endsWith('/branding')?{branding:null}:p.includes('notifications')?{notifications:[]}:null;
    return json(res,body || {error:'Offline sandbox. Only the four stock examples are connected.'},body?200:503);
  }
  const asset=/^\/(dashboard|auth|main)\//.test(p)?join(dir,'web/index.html'):
    p.startsWith('/assets/')?join(dir,'web',p):join(root,'public',p);
  if (!statSync(asset,{throwIfNoEntry:false})?.isFile()) return res.writeHead(404).end();
  res.setHeader('Content-Type',types[extname(asset)]||'application/octet-stream');
  createReadStream(asset).pipe(res);
});
