// Staging-build verifier: proves the isolated /staging/ build stays scoped.
//
// Builds the client in staging mode into client/dist-staging (the normal
// client/dist is NOT touched — the production default stays intact) and checks:
//   - index.html carries <meta name="robots" content="noindex,nofollow">
//   - asset URLs are rooted at /staging/assets/...
//   - the runtime base-path module compiled to "/staging"
//   - the folding chunk still references its viewer/sample assets through the
//     base-aware helper (literal root paths would escape staging)
//
// Run: bun scripts/check-staging-build.mjs

import { execFileSync } from 'node:child_process';
import { installStorageNamespace } from '../client/src/utils/storageNamespace.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'client', 'dist-staging');
const distAssets = path.join(OUT_DIR, 'assets');

let passed = 0;
let failed = 0;
function check(label, cond, extra = '') {
  if (cond) {
    console.log(`  ✓ ${label}`);
    passed += 1;
  } else {
    console.log(`  ✗ ${label} ${extra}`);
    failed += 1;
  }
}

console.log('[staging-build] Building client in staging mode (--mode staging)…');
execFileSync('bun', ['run', 'build:staging', '--', '--outDir', 'dist-staging'], {
  cwd: path.join(ROOT, 'client'),
  stdio: 'inherit',
  env: { ...process.env },
});

const indexHtml = fs.readFileSync(path.join(OUT_DIR, 'index.html'), 'utf8');
check('index.html has noindex meta', /<meta name="robots" content="noindex,nofollow"/.test(indexHtml));

const assetRefs = [...indexHtml.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
const entryRefs = assetRefs.filter((r) => r.includes('/assets/'));
check('bundled assets are rooted at /staging/assets/', entryRefs.length > 0 && entryRefs.every((r) => r.startsWith('/staging/assets/')), entryRefs.join(','));

// A catch-all vendor bundle previously made sign-in fetch dashboard UI code.
// Measure the entry and all its preloads, independent of chunk names.
const initialJs = [...new Set(entryRefs.filter((href) => href.endsWith('.js')))];
const initialBytes = initialJs.reduce((sum, href) => sum + fs.statSync(path.join(distAssets, path.basename(href))).size, 0);
check('shared startup JavaScript stays below 250 KiB', initialBytes > 0 && initialBytes < 250 * 1024, String(initialBytes));

const styles = [...indexHtml.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)]
  .map(([tag]) => tag.match(/href="([^"]+)"/)?.[1]);
check('first paint uses only bundled stylesheets', styles.length > 0 && styles.every((href) => href?.startsWith('/staging/assets/')));
const css = styles.filter((href) => href?.startsWith('/staging/assets/'))
  .map((href) => fs.readFileSync(path.join(distAssets, path.basename(href)), 'utf8')).join('\n');
check('Bootstrap precedes app overrides and Roboto uses staged font files',
  css.includes('--bs-blue:') && css.indexOf('--bs-blue:') < css.indexOf('.skip-link') &&
  /url\(["']?\/staging\/assets\/roboto-latin-wght-normal-[^)]*\.woff2/.test(css));

// client/postcss.config.cjs drops Bootstrap selectors whose class appears nowhere in the app.
check('startup stylesheet stays below 260 KiB', css.length < 260 * 1024, String(css.length));
check('Bootstrap keeps element rules and used utilities, not unused components',
  /\bh1\{/.test(css.replace(/\s/g, '')) && css.includes('var(--bs-border-width)') && !css.includes('.offcanvas') && !css.includes('.btn-outline-'));

const appEnvFiles = fs.readdirSync(distAssets).filter((f) => f.startsWith('appEnv-'));
const appEnv = appEnvFiles.map((f) => fs.readFileSync(path.join(distAssets, f), 'utf8')).join('\n');
check('runtime base path compiled to /staging/', appEnv.includes('`/staging/`'));

const allJs = fs.readdirSync(distAssets)
  .filter((f) => f.endsWith('.js'))
  .map((f) => fs.readFileSync(path.join(distAssets, f), 'utf8'))
  .join('\n');
// Follow static imports only. Lazy pages should not force the component
// library or chemistry runtime onto the dashboard's common entry routes.
const assets = fs.readdirSync(distAssets);
function dashboardBudget(route, label, limitKiB) {
  const files = new Set();
  function collectStatic(file) {
    if (files.has(file)) return;
    files.add(file);
    const source = fs.readFileSync(path.join(distAssets, file), 'utf8');
    for (const match of source.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) collectStatic(match[1]);
  }
  for (const href of initialJs) collectStatic(path.basename(href));
  for (const file of assets) {
    if (file.endsWith('.js') && ['dashboard-', 'routes-', route + '-'].some(prefix => file.startsWith(prefix))) collectStatic(file);
  }
  const bytes = [...files].reduce((sum, name) => sum + fs.statSync(path.join(distAssets, name)).size, 0);
  check(`${label} and shell static imports stay under ${limitKiB} KiB`,
    [...files].some(name => name.startsWith(route + '-')) && bytes < limitKiB * 1024, String(bytes));
  return files;
}
const homeFiles = dashboardBudget('simulation', 'Home', 480);
const historyFiles = dashboardBudget('controlpanel', 'History', 400);
// These pages render plain elements; Material Tailwind alone is about 650 KiB.
for (const route of ['paidplans', 'literature', 'deep-similarity', 'sar-explorer']) dashboardBudget(route, route, 400);
for (const ext of ['js', 'wasm']) {
  const file = assets.find((name) => name.startsWith('RDKit_minimal-') && name.endsWith('.' + ext));
  check('RDKit ' + ext + ' is local, compressed and lazy', file && assets.includes(file + '.br')
    && assets.includes(file + '.gz') && allJs.includes('/staging/assets/' + file) && !homeFiles.has(file) && !historyFiles.has(file));
}
for (const file of ['molstar.js', 'molstar.css']) {
  const viewerFile = path.join(OUT_DIR, 'molstar/5.11.0', file);
  check('viewer ' + file + ' ships precompressed', ['', '.br', '.gz'].every((ext) => fs.existsSync(viewerFile + ext)));
}
check('staging namespace prefix present', allJs.includes('pxstg__'));
check('folding history client present', allJs.includes('folding-history'));

// Browser Storage ignores method overrides on individual instances. Freeze the
// test stores so only the shared prototype can intercept both kinds of storage.
class BrowserStorage {
  #values = new Map();
  get length() { return this.#values.size; }
  key(i) { return [...this.#values.keys()][i] ?? null; }
  getItem(k) { return this.#values.get(k) ?? null; }
  setItem(k, value) { this.#values.set(k, String(value)); }
  removeItem(k) { this.#values.delete(k); }
  clear() { this.#values.clear(); }
}

const stores = [Object.freeze(new BrowserStorage()), Object.freeze(new BrowserStorage())];
const rawGet = BrowserStorage.prototype.getItem;
for (const store of stores) store.setItem('access_token', 'root');
installStorageNamespace(BrowserStorage);
installStorageNamespace(BrowserStorage);
for (const [i, store] of stores.entries()) {
  const label = i ? 'sessionStorage' : 'localStorage';
  check(label + ' ignores an existing root session', store.getItem('access_token') === null);
  store.setItem('access_token', 'stage');
  store.setItem('cart', 'item');
  store.setItem('viewer', 'result');
  check(label + ' prefixes once', store.getItem('access_token') === 'stage' && rawGet.call(store, 'pxstg__access_token') === 'stage');
  store.removeItem('access_token');
  check(label + ' logout preserves root', rawGet.call(store, 'access_token') === 'root' && store.getItem('access_token') === null);
  store.clear();
  check(label + ' clears only staging keys', store.length === 1 && rawGet.call(store, 'access_token') === 'root');
}

// Source-level guard: any app-authored literal for the in-app iframes/samples
// must be routed through withAppBase() so it cannot escape the staging scope.
const SRC = path.join(ROOT, 'client', 'src');
const targets = ['/molstar/', '/ketcher/index.html', '/folding-samples/'];
const offenders = [];
const assembledClasses = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.[jt]sx?$/.test(entry.name)) {
      const lines = fs.readFileSync(full, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/className=\{[^}`]*`[^`]*\w-\$\{/.test(line)) assembledClasses.push(`${path.relative(ROOT, full)}:${i + 1}`);
        const trimmed = line.trim();
        // Comments/URLs in prose are not app-authored resource references.
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
        if (targets.some((t) => line.includes(t)) && !line.includes('withAppBase')) {
          offenders.push(`${path.relative(ROOT, full)}:${i + 1}`);
        }
      });
    }
  }
}
walk(SRC);
check('in-app iframe/sample literals are base-aware in source', offenders.length === 0, offenders.join(','));

// Neither Tailwind nor the Bootstrap pruning can see a class name built from parts.
check('no class name is assembled from parts', assembledClasses.length === 0, assembledClasses.join(','));

console.log(`\n[staging-build] ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
