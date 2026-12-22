// Loaded into the real server with `bun --preload`. Every outgoing connection
// must stay on this machine: hosts the server has hard-coded are answered by the
// stub, anything else is refused and written to E2E_BLOCKED_LOG, which fails the
// run. Bun gives `node-fetch` its own fetch and follows redirects natively, so the
// harness also sets HTTP(S)_PROXY to the stub, which reports whatever reaches it.
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

const STUB = new URL(process.env.E2E_STUB_URL);
const STUBBED_HOSTS = { 'api.stripe.com': '/stripe', 'eutils.ncbi.nlm.nih.gov': '/pubmed' };
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function refuse(target) {
  fs.appendFileSync(process.env.E2E_BLOCKED_LOG, `${target}\n`);
  throw new Error(`Browser tests blocked an outside connection to ${target}`);
}

const realFetch = globalThis.fetch;
const localFetch = (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const prefix = STUBBED_HOSTS[url.hostname];
  if (prefix) {
    const target = new URL(prefix + url.pathname + url.search, STUB);
    return realFetch(input instanceof Request ? new Request(target, input) : target, init);
  }
  if (/^https?:$/.test(url.protocol) && !LOCAL.has(url.hostname)) {
    return new Promise((resolve) => { resolve(refuse(url.origin)); });
  }
  return realFetch(input, init);
};
globalThis.fetch = Object.assign(localFetch, realFetch);

const HTTP = { request: http.request, get: http.get };
for (const [module, port] of [[http, 80], [https, 443]]) {
  for (const method of ['request', 'get']) {
    const real = module[method];
    module[method] = function guarded(...args) {
      const first = args[0];
      const url = typeof first === 'string' ? new URL(first) : first instanceof URL ? first : null;
      const options = (url ? args[1] : first) || {};
      const host = (options.hostname || options.host || url?.hostname || 'localhost').replace(/:\d+$/, '');
      const prefix = STUBBED_HOSTS[host];
      if (prefix) {
        const callback = args.find((arg) => typeof arg === 'function');
        const { agent: _agent, agents: _agents, protocol: _protocol, host: _host, ...rest } = typeof options === 'object' ? options : {};
        return HTTP[method]({
          ...rest, hostname: STUB.hostname, port: STUB.port,
          path: prefix + (options.path || (url ? url.pathname + url.search : '/')),
        }, callback);
      }
      if (!options.socketPath && !LOCAL.has(host)) refuse(`${host}:${options.port || url?.port || port}`);
      return real.apply(this, args);
    };
  }
}

for (const [module, methods] of [[net, ['connect', 'createConnection']], [tls, ['connect']]]) {
  for (const method of methods) {
    const real = module[method];
    module[method] = function guarded(...args) {
      const options = typeof args[0] === 'object' ? args[0] : { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined };
      const host = options.host || 'localhost';
      if (!options.socket && !options.path && !LOCAL.has(host)) refuse(`${host}:${options.port}`);
      return real.apply(this, args);
    };
  }
}
// Mail resolves its host before it connects, so refuse the lookup as well.
for (const method of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
  for (const module of [dns, dns.promises]) {
    const real = module[method];
    module[method] = function guarded(host, ...rest) {
      if (!LOCAL.has(host) && !net.isIP(host)) refuse(`${host} (name lookup)`);
      return real.call(this, host, ...rest);
    };
  }
}
// server/index.js loads .env files by path. A developer's real one must not be read.
const realReadFileSync = fs.readFileSync;
fs.readFileSync = function guarded(file, ...rest) {
  if (/(^|\/)\.env(\.|$)/.test(String(file))) throw Object.assign(new Error('ENOENT: .env is hidden from browser tests'), { code: 'ENOENT' });
  return realReadFileSync.call(this, file, ...rest);
};
syncBuiltinESMExports();
