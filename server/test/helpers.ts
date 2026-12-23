import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll } from 'vitest';

export interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }
type Reply = { status?: number; body: unknown; headers?: Record<string, string> } | undefined;

/** A real HTTP server on a random port that answers from a function and records what it was asked. */
export async function mock(handler: (r: Seen, base: string) => Reply | Promise<Reply>) {
  const seen: Seen[] = [];
  let base = '';
  const s = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const r: Seen = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(r);
      const a = await handler(r, base);
      if (!a) { res.writeHead(404).end('{}'); return; }
      const raw = Buffer.isBuffer(a.body) || typeof a.body === 'string';
      res.writeHead(a.status ?? 200, { 'content-type': raw ? 'application/octet-stream' : 'application/json', ...a.headers });
      res.end(raw ? a.body : JSON.stringify(a.body));
    });
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  afterAll(() => { s.closeAllConnections(); s.close(); });
  return { url: base, seen };
}

/** Starts the app on an empty data directory. Call once per test file, since configuration is read on import. */
export async function boot(env: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curatarr-test-'));
  Object.assign(process.env, { DATA_DIR: dir, LOG_LEVEL: 'silent', SECRET_KEY: 'test', TVMAZE_URL: 'http://127.0.0.1:9', TRAKT_URL: 'http://127.0.0.1:9', WIKIDATA_URL: 'http://127.0.0.1:9', MDBLIST_URL: 'http://127.0.0.1:9', STEVENLU_URL: 'http://127.0.0.1:9', TMDB_URL: 'http://127.0.0.1:9', TVDB_URL: 'http://127.0.0.1:9', BACKGROUND_JOBS: 'false', ...env });
  const { ensureDirs } = await import('../src/config.ts');
  const { loadKey } = await import('../src/crypto.ts');
  const dbm = await import('../src/db.ts');
  ensureDirs(); loadKey(); dbm.initDb();
  const { registerJobs } = await import('../src/tasks.ts');
  registerJobs();
  const app = await (await import('../src/app.ts')).buildApp();
  await app.ready();
  afterAll(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const client = () => {
    const jar = new Map<string, string>();
    const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
      const r = await app.inject({
        method: method as any, url: url.startsWith('/') ? url : `/api/v1/${url}`, headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
        ...(body === undefined ? {} : { payload: body as any }),
      });
      for (const c of r.cookies) if (c.value) jar.set(c.name, c.value); else jar.delete(c.name);
      let json: any;
      try { json = r.json(); } catch { json = undefined; }
      return { status: r.statusCode, json, text: r.body, headers: r.headers };
    };
    return { call, get: (u: string) => call('GET', u), post: (u: string, b: unknown = {}) => call('POST', u, b), put: (u: string, b: unknown) => call('PUT', u, b), del: (u: string) => call('DELETE', u) };
  };
  const upload = (c: ReturnType<typeof client>, name: string, data: Buffer | string, query = '') => {
    const b = 'x-boundary';
    const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), Buffer.from(data as any), Buffer.from(`\r\n--${b}--\r\n`)]);
    return c.call('POST', `imports${query}`, body, { 'content-type': `multipart/form-data; boundary=${b}` });
  };
  /** Waits for every queued job, including those that finishing jobs start. */
  const idle = async () => {
    const until = Date.now() + 15_000;
    for (;;) {
      await new Promise((r) => setTimeout(r, 15));
      const open = dbm.all<any>("SELECT type FROM jobs WHERE status IN ('queued','running')");
      if (!open.length) return;
      if (Date.now() > until) throw new Error(`Jobs never finished: ${open.map((j) => j.type)}`);
    }
  };
  const job = (id: number) => { const j = dbm.get<any>('SELECT * FROM jobs WHERE id = ?', id); return { ...j, result: j.result && JSON.parse(j.result) }; };
  return { app, dir, client, upload, idle, job, ...dbm, db: dbm.db };
}

export async function admin(t: Awaited<ReturnType<typeof boot>>) {
  const c = t.client();
  const r = await c.post('auth/setup', { username: 'alice', password: 'correct horse' });
  if (r.status !== 200) throw new Error(r.text);
  return c;
}

type T = { id: string; type?: string; title: string; year?: number; end?: number; runtime?: number; genres?: string; rating?: number; votes?: number; adult?: boolean; orig?: string };
export const TITLES: T[] = [
  { id: 'tt0111161', title: 'The Shawshank Redemption', year: 1994, runtime: 142, genres: 'Drama', rating: 9.3, votes: 3000000 },
  { id: 'tt0211915', title: 'Amélie', orig: "Le fabuleux destin d'Amélie Poulain", year: 2001, runtime: 122, genres: 'Comedy,Romance', rating: 8.3, votes: 800000 },
  { id: 'tt1160419', title: 'Dune', year: 2021, runtime: 155, genres: 'Action,Adventure,Drama', rating: 8.0, votes: 900000 },
  { id: 'tt0087182', title: 'Dune', year: 1984, runtime: 137, genres: 'Action,Adventure,Sci-Fi', rating: 6.3, votes: 190000 },
  { id: 'tt9000001', title: 'Perfect Ten', year: 2020, runtime: 90, genres: 'Horror', rating: 10, votes: 50 },
  { id: 'tt9000002', title: 'Nobody Saw This', year: 2005, rating: 5, votes: 2 },
  { id: 'tt9000003', title: 'Adult Film', year: 2005, rating: 5, votes: 5000, adult: true },
  { id: 'tt0903747', type: 'tvSeries', title: 'Breaking Bad', year: 2008, end: 2013, runtime: 45, genres: 'Crime,Drama,Thriller', rating: 9.5, votes: 2300000 },
  { id: 'tt0386676', type: 'tvSeries', title: 'The Office', year: 2005, end: 2013, runtime: 22, genres: 'Comedy', rating: 9.0, votes: 800000 },
  { id: 'tt0290978', type: 'tvSeries', title: 'The Office', year: 2001, end: 2003, runtime: 30, genres: 'Comedy', rating: 8.5, votes: 130000 },
  { id: 'tt0959621', type: 'tvEpisode', title: 'Pilot', year: 2008, rating: 9, votes: 50000 },
];
const N = '\\N';
export function datasets(titles = TITLES) {
  const basics = ['tconst\ttitleType\tprimaryTitle\toriginalTitle\tisAdult\tstartYear\tendYear\truntimeMinutes\tgenres', ...titles.map((t) => [t.id, t.type ?? 'movie', t.title, t.orig ?? t.title, t.adult ? 1 : 0, t.year ?? N, t.end ?? N, t.runtime ?? N, t.genres ?? N].join('\t'))];
  const ratings = ['tconst\taverageRating\tnumVotes', ...titles.filter((t) => t.votes).map((t) => `${t.id}\t${t.rating!.toFixed(1)}\t${t.votes}`)];
  const eps = ['tconst\tparentTconst\tseasonNumber\tepisodeNumber'];
  for (let s = 1; s <= 2; s++) for (let e = 1; e <= 3; e++) eps.push(`tt80${s}000${e}\ttt0903747\t${s}\t${e}`);
  // Padding keeps the files above the size below which a download counts as broken.
  for (let i = 0; i < 400; i++) { eps.push(`tt${7000000 + i * 37}\ttt${6000000 + i * 91}\t1\t${i}`); ratings.push(`tt${5000000 + i * 37}\t5.5\t${i}`); basics.push(`tt${4000000 + i * 53}\tvideoGame\tGame ${i * 7919}\tGame\t0\t2000\t${N}\t${N}\t${N}`); }
  return { 'title.basics.tsv.gz': gzipSync(basics.join('\n') + '\n'), 'title.ratings.tsv.gz': gzipSync(ratings.join('\n') + '\n'), 'title.episode.tsv.gz': gzipSync(eps.join('\n') + '\n') } as Record<string, Buffer>;
}
export const SEED = ['?imdb\t?m\t?t\t?v\t?l\t?c', '"tt0111161"\t"278"\t\t\t"en"\t"US"', '"tt0211915"\t"194"\t\t\t"fr"\t"FR"', '"tt0211915"\t"194"\t\t\t"fr"\t"DE"', '"tt1160419"\t"438631"\t\t\t"en"\t"US"', '"tt0903747"\t\t"1396"\t"81189"\t"en"\t"US"', '"tt0386676"\t\t"2316"\t"73244"\t"en"\t"US"'].join('\n');

/** Fills the catalogue by running the real refresh over small files. */
export async function seedCatalog(t: Awaited<ReturnType<typeof boot>>, titles = TITLES) {
  const { refreshCatalog } = await import('../src/catalog/refresh.ts');
  const cacheDir = path.join(t.dir, 'cache');
  for (const [n, b] of Object.entries(datasets(titles))) fs.writeFileSync(path.join(cacheDir, n), b);
  const seedFile = path.join(t.dir, 'seed.tsv.gz');
  fs.writeFileSync(seedFile, gzipSync(SEED));
  return refreshCatalog(t.db, { cacheDir, seedFile, datasetUrl: 'http://127.0.0.1:9', minVotes: 10 });
}
