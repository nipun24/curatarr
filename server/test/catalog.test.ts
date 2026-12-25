import fs from 'node:fs';
import path from 'node:path';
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
  expect(titles.findByName('movie', 'Dune', 1984)!.imdb_id).toBe('tt0087182');
  expect(titles.findByName('show', 'The Office (2001)')!.imdb_id).toBe('tt0290978');
  expect(titles.findByName('movie', 'Dune')).toBeUndefined();
  expect(titles.findByName('movie', 'Dune', 1950)).toBeUndefined();
  const add = (title: string, votes: number) => Number(t.run("INSERT INTO titles (kind, type, title, norm, year, votes) VALUES ('show', 'tvSeries', ?, ?, 2020, ?)", title, titles.norm(title), votes).lastInsertRowid);
  const ids = [add('What If...?', 900), add('What/If', 100)];
  expect(titles.matchTitle({ kind: 'show', ids: {}, title: 'WHAT / IF', guess: true })).toMatchObject({ how: 'guess', row: { title: 'What/If' } });
  expect(titles.findByName('show', 'what if')!.title).toBe('What If...?');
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
