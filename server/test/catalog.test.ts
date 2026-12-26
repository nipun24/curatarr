import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { expect, test } from 'vitest';
import { boot, datasets, mock, seedCatalog, TITLES } from './helpers.ts';

const t = await boot();
const titles = { ...await import('../src/titles.ts'), ...await import('../src/search.ts') };
const { refreshCatalog, offlineEpisodes } = await import('../src/catalog/refresh.ts');
const row = (imdb: string) => t.get<any>('SELECT * FROM titles WHERE imdb_id = ?', imdb);

test('builds the catalogue from cached files when every source is unreachable', async () => {
  const r = await seedCatalog(t);
  expect(r.warnings.length).toBe(3);
  expect(r.titles).toBe(8); // too few votes, adult and episode rows are left out
  expect(row('tt0903747')).toMatchObject({ kind: 'show', tmdb_id: 1396, tvdb_id: 81189, end_year: 2013 });
  expect(row('tt0211915').countries).toBe('|DE|FR|');
  expect(row('tt9000001')).toMatchObject({ rating: 10, votes: 50 });
});

test('fails clearly, and keeps the data, when a download is cut short with no earlier copy', async () => {
  const s = await mock(() => ({ body: 'oops' }));
  const dir = path.join(t.dir, 'empty'); fs.mkdirSync(dir);
  await expect(refreshCatalog(t.db, { cacheDir: dir, datasetUrl: s.url, minVotes: 10 })).rejects.toThrow(/no earlier copy/);
  expect(t.get<any>('SELECT count(*) n FROM titles').n).toBe(8);
});

test('downloads new data, and turns gained votes into a trend', async () => {
  const files = datasets(TITLES.map((x) => (x.id === 'tt1160419' ? { ...x, votes: x.votes! + 5000 } : x)));
  const s = await mock((r) => { const f = files[r.url.slice(1)]; return f && { body: f }; });
  await refreshCatalog(t.db, { cacheDir: path.join(t.dir, 'cache'), datasetUrl: s.url, minVotes: 10 });
  expect(row('tt1160419').trend).toBe(5000);
  expect(row('tt0111161').trend).toBe(0);
  expect(row('tt1160419').tmdb_id).toBe(438631); // a refresh without the starting map does not clear known IDs
});

test('search ignores accents, finds original titles, and respects a year', () => {
  expect(titles.search('amelie', undefined, 5)[0]!.imdb_id).toBe('tt0211915');
  expect(titles.search('fabuleux destin', 'movie', 5)[0]!.imdb_id).toBe('tt0211915');
  expect(titles.search('dune 1984', undefined, 5)[0]!.imdb_id).toBe('tt0087182');
  expect(titles.search('https://www.imdb.com/title/tt0903747/', undefined, 5)[0]!.title).toBe('Breaking Bad');
  expect(titles.search('"; DROP TABLE titles; --', undefined, 5)).toEqual([]);
  expect(titles.search('shaw" OR', undefined, 5)).toEqual([]);
});

test('name matching needs a year when several titles share the name', () => {
  const named = (kind: 'movie' | 'show', title: string, year?: number) => titles.matchTitle({ kind, ids: {}, title, year }).row;
  expect(named('movie', 'Dune', 1984)!.imdb_id).toBe('tt0087182');
  expect(named('show', 'The Office (2001)')!.imdb_id).toBe('tt0290978');
  expect(named('movie', 'Dune')).toBeUndefined();
  expect(named('movie', 'Dune', 1950)).toBeUndefined();
  const add = (title: string, votes: number) => Number(t.run("INSERT INTO titles (kind, type, title, norm, year, votes) VALUES ('show', 'tvSeries', ?, ?, 2020, ?)", title, titles.norm(title), votes).lastInsertRowid);
  const ids = [add('What If...?', 900), add('What/If', 100)];
  expect(titles.matchTitle({ kind: 'show', ids: {}, title: 'WHAT / IF', guess: true })).toMatchObject({ how: 'guess', row: { title: 'What/If' } });
  expect(named('show', 'what if')!.title).toBe('What If...?');
  for (const x of ids) t.run('DELETE FROM titles WHERE id = ?', x);
});

test('a conflicting ID is never overridden by a name match', () => {
  const x = titles.resolveTitle({ kind: 'movie', ids: { tmdb: 999 }, title: 'Dune', year: 2021 })!;
  expect(x.imdb_id).toBeNull();
  t.run('DELETE FROM titles WHERE id = ?', x.id);
});

test('a title imported before the catalogue knew it is merged with its history', async () => {
  t.run("INSERT INTO users (username, display_name, role, created_at) VALUES ('u', 'u', 'admin', '2024')");
  const uid = t.get<any>('SELECT id FROM users').id;
  const target = row('tt0386676').id;
  t.run('UPDATE titles SET tvdb_id = NULL WHERE id = ?', target);
  const stub = titles.resolveTitle({ kind: 'show', ids: { tvdb: 73244 }, title: 'Office, The' })!;
  expect(stub.id).not.toBe(target);
  const track = await import('../src/tracking.ts');
  track.addPlay({ userId: uid, titleId: stub.id, episodeId: titles.ensureEpisode(stub.id, 1, 1), at: '2020-01-01T00:00:00Z', source: 'x' });
  track.addPlay({ userId: uid, titleId: stub.id, episodeId: titles.ensureEpisode(stub.id, 1, 2), at: '2020-01-02T00:00:00Z', source: 'plex' });
  track.removePlays(uid, 'episode_id', titles.ensureEpisode(stub.id, 1, 2));
  track.setState(uid, stub.id, { watchlist: true, rating: 8 });
  expect((await seedCatalog(t)).merged).toBe(1);
  expect(t.get('SELECT 1 FROM titles WHERE id = ?', stub.id)).toBeUndefined();
  expect(t.get<any>('SELECT * FROM plays').title_id).toBe(target);
  expect(track.addPlay({ userId: uid, titleId: target, episodeId: titles.ensureEpisode(target, 1, 2), at: '2020-01-02T00:00:00Z', source: 'plex' })).toBe(false); // still remembered as deleted
  expect(track.userState(uid, target)).toMatchObject({ watchlist: true, rating: 8, plays: 1 });
  expect(t.db.pragma('foreign_key_check')).toEqual([]);
});

test('episode numbers are available with no network', async () => {
  const eps = await offlineEpisodes(path.join(t.dir, 'cache'), 'tt0903747');
  expect(eps.length).toBe(6);
  expect(eps[0]).toEqual({ imdb: 'tt8010001', season: 1, number: 1 });
  const { refreshShow } = await import('../src/metadata.ts');
  expect(await refreshShow(row('tt0903747'))).toBe('IMDb dataset');
  expect(t.get<any>('SELECT count(*) n FROM episodes WHERE title_id = ?', row('tt0903747').id).n).toBe(6);
});

test('a transaction that reads first waits for another writer instead of failing', async () => {
  // Another thread holds the write lock when the transaction starts, and has changed the data by the time it gets it.
  const w = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const d = new (require('better-sqlite3'))(workerData);
    d.exec("BEGIN IMMEDIATE; INSERT INTO settings VALUES ('other', '1')");
    parentPort.postMessage('locked');
    setTimeout(() => { d.exec('COMMIT'); d.close(); }, 300);
  `, { eval: true, workerData: path.join(t.dir, 'curatarr.db') });
  const ended = new Promise((r) => w.once('exit', r));
  await new Promise((r) => w.once('message', r));
  const seen = t.tx(() => {
    const n = t.get<any>("SELECT count(*) n FROM settings WHERE key = 'other'").n;
    t.run("INSERT INTO settings VALUES ('mine', '1')");
    return n;
  });
  expect(seen).toBe(1);
  await ended;
  t.run("DELETE FROM settings WHERE key IN ('other', 'mine')");
});

test('an interrupted download goes on from where it stopped', async () => {
  const files = datasets(), basics = files['title.basics.tsv.gz']!, half = Math.floor(basics.length / 2);
  const asked: (string | undefined)[] = [];
  const s = http.createServer((req, res) => {
    const body = files[req.url!.slice(1)]!;
    if (body !== basics) { res.writeHead(200, { 'content-length': body.length }).end(body); return; }
    asked.push(req.headers.range);
    if (req.headers.range && req.headers['if-range'] === '"v1"') {
      const from = Number(/\d+/.exec(req.headers.range)![0]);
      res.writeHead(206, { 'content-length': body.length - from, etag: '"v1"' }).end(body.subarray(from));
      return;
    }
    res.writeHead(200, { 'content-length': body.length, etag: '"v1"' });
    res.write(body.subarray(0, half), () => setTimeout(() => res.destroy(), 50));
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  try {
    const dir = path.join(t.dir, 'resume'); fs.mkdirSync(dir);
    const r = await refreshCatalog(t.db, { cacheDir: dir, datasetUrl: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, minVotes: 10 });
    expect(r.warnings).toEqual([]);
    expect(asked).toEqual([undefined, `bytes=${half}-`]);
    expect(fs.readFileSync(path.join(dir, 'title.basics.tsv.gz')).equals(basics)).toBe(true);
    expect(fs.readdirSync(dir).sort()).toEqual(['title.basics.tsv.gz', 'title.episode.tsv.gz', 'title.ratings.tsv.gz']);
  } finally { s.closeAllConnections(); s.close(); }
});
