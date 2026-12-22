import fs from 'node:fs';
import vm from 'node:vm';
import { beforeEach, expect, test } from 'vitest';

// Runs the real service worker against a pretend browser and server.
const ORIGIN = 'http://app.test', at = (u: string | Request) => new URL(typeof u === 'string' ? u : u.url, ORIGIN).pathname;
const page = (v: number) => `<html><script src="/theme.js"></script><script src="/assets/app-${v}.js"></script><link href="/assets/app-${v}.css"><div id="root"></div></html>`;
let server: (p: string) => Response, store: Map<string, Response>, asked: string[], told: string[], on: Record<string, (e: any) => void>;

beforeEach(() => {
  store = new Map(); asked = []; told = []; on = {};
  const cache = {
    match: async (r: any) => store.get(at(r))?.clone(), put: async (r: any, res: Response) => { store.set(at(r), res); }, delete: async (r: any) => store.delete(at(r)),
    keys: async () => [...store.keys()].map((p) => ({ url: ORIGIN + p })),
    addAll: async (ps: string[]) => { const got = await Promise.all(ps.map(async (p) => [p, await fetch(p)] as const)); if (got.some(([, r]) => !r.ok)) throw new TypeError('failed'); for (const [p, r] of got) store.set(p, r); },
  };
  const fetch = async (r: any) => { asked.push(at(r)); return server(at(r)); };
  const self = { addEventListener: (n: string, f: any) => { on[n] = f; }, skipWaiting: async () => {}, location: { origin: ORIGIN }, clients: { claim: async () => {}, matchAll: async () => [{ postMessage: (m: string) => told.push(m) }] } };
  vm.runInNewContext(fs.readFileSync('web/public/sw.js', 'utf8'), { self, caches: { open: async () => cache }, fetch, URL });
});
const run = async (name: string, e: object = {}) => { const waits: any[] = []; on[name]!({ ...e, waitUntil: (p: any) => waits.push(p) }); await Promise.all(waits); };
/** What the page gets, or undefined when the browser is left to fetch it itself. */
async function open(path: string, mode = 'navigate', method = 'GET') {
  let answer: Promise<Response> | undefined; const waits: any[] = [];
  on.fetch!({ request: { url: ORIGIN + path, mode, method }, respondWith: (p: any) => { answer = p; }, waitUntil: (p: any) => waits.push(p) });
  const res = answer && await answer; await Promise.all(waits);
  return res?.text();
}
const release = (v: number) => (p: string) => (p === '/' ? new Response(page(v)) : [`/assets/app-${v}.js`, `/assets/app-${v}.css`, '/theme.js', '/icon.svg'].includes(p) ? new Response(`${p} ${v}`) : new Response('', { status: 404 }));
const offline = () => { throw new TypeError('offline'); };

test('the app opens from its copy, on any page, also without a connection', async () => {
  server = release(1); await run('install');
  server = offline;
  expect(await open('/library/history')).toBe(page(1));
  expect(await open('/assets/app-1.js', 'cors')).toBe('/assets/app-1.js 1');
  expect(told).toEqual([]);
});

test('nothing under /api is answered or stored', async () => {
  server = release(1); await run('install');
  for (const p of ['/api/v1/home', '/api/v1/titles/1/poster', '/feeds/x/radarr.json', '/healthz']) expect(await open(p, 'cors')).toBeUndefined();
  expect(await open('/api/v1/auth/oidc/login')).toBeUndefined(); // signing in with another service leaves the app
  expect(await open('/', 'navigate', 'POST')).toBeUndefined();
  expect([...store.keys()].sort()).toEqual(['/', '/assets/app-1.css', '/assets/app-1.js', '/icon.svg', '/theme.js']);
});

test('an update is fetched whole, then used, and says so once', async () => {
  server = release(1); await run('install');
  server = release(2);
  expect(await open('/')).toBe(page(1)); // this time still the old one
  expect(told).toEqual(['updated']);
  expect(await open('/')).toBe(page(2));
  expect(told).toEqual(['updated']);
  expect([...store.keys()].some((p) => p.includes('app-1'))).toBe(false);
});

test('half an update changes nothing', async () => {
  server = release(1); await run('install');
  server = (p) => (p.endsWith('.css') ? new Response('', { status: 404 }) : release(2)(p));
  await open('/');
  server = offline;
  expect(await open('/')).toBe(page(1));
  expect(await open('/assets/app-1.css', 'cors')).toBe('/assets/app-1.css 1');
});

test('a sign-in page in front of the server gets through, and a restart does not throw the copy away', async () => {
  server = release(1); await run('install');
  server = () => new Response('Bad gateway', { status: 502 });
  await open('/');
  expect(await open('/')).toBe(page(1));
  server = () => Object.defineProperty(new Response(null), 'status', { value: 0 }) && Object.defineProperties(new Response(null), { status: { value: 0 }, ok: { value: false }, type: { value: 'opaqueredirect' } });
  await open('/');
  expect(told).toEqual(['blocked']);
  server = () => new Response('<h1>Company sign-in</h1>');
  expect(await open('/')).toBe('<h1>Company sign-in</h1>'); // straight from the server
  expect(store.has('/')).toBe(false); // and never kept as if it were the app
});
