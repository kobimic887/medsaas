// Build the real Pyxis UI for a local demo: synthetic session, no proxy, env files or application database.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const root = join(import.meta.dirname, '..');
export const user = { username:'Stock Reviewer', companyId:'sample', companyName:'Pyxis Discovery', role:'user', simulationTokens:50 };

export async function buildHome() {
  const dir = mkdtempSync(join(tmpdir(), 'pyxis-home-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit());
  const bootstrap = `const user=${JSON.stringify(user)};
  localStorage.user_info=JSON.stringify(user);
  localStorage.access_token=localStorage.auth_token='sample.'+btoa(JSON.stringify({...user,exp:Math.floor(Date.now()/1000)+36000}))+'.sample';
  // Browsers hide randomUUID on plain http away from localhost; the basket needs it.
  crypto.randomUUID ??= () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (+c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> +c / 4).toString(16));`;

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
  return dir;
}
